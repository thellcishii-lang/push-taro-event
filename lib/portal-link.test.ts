import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  PORTAL_LINK_API_URL,
  badgeCountsChanged,
  buildPortalRemoveBody,
  buildPortalUpsertBody,
  isPortalLinkConfigured,
  portalLinkSecret,
  postPortalLink,
} from './portal-link';

// 本人キー（memberId）は端末 uid の SHA-256 ハッシュ。生の uid ではない。
const DEVICE_UID = 'device-uid-1';
const MEMBER_ID = createHash('sha256').update(`device:${DEVICE_UID}`).digest('hex');

describe('portalLinkSecret / isPortalLinkConfigured', () => {
  it('returns the trimmed secret when set', () => {
    expect(portalLinkSecret({ PORTAL_LINK_SECRET: '  abc  ' })).toBe('abc');
    expect(isPortalLinkConfigured({ PORTAL_LINK_SECRET: 'abc' })).toBe(true);
  });

  it('returns null when unset or blank', () => {
    expect(portalLinkSecret({})).toBeNull();
    expect(portalLinkSecret({ PORTAL_LINK_SECRET: '   ' })).toBeNull();
    expect(isPortalLinkConfigured({})).toBe(false);
  });
});

describe('buildPortalUpsertBody', () => {
  it('builds the honke contract shape for product event', () => {
    const body = buildPortalUpsertBody(MEMBER_ID, {
      eventId: 'ev-1',
      eventName: '見本市',
      url: 'https://example.com/e/ev-1',
      counts: {
        unreadCount: 2,
        couponCount: 3,
        iconUrl: 'https://example.com/icon.png',
      },
    });
    expect(body).toEqual({
      action: 'upsert',
      product: 'event',
      identityKey: MEMBER_ID,
      destination: {
        destinationId: 'ev-1',
        name: '見本市',
        iconUrl: 'https://example.com/icon.png',
        themeColor: null,
        url: 'https://example.com/e/ev-1',
        unreadCount: 2,
        couponCount: 3,
      },
    });
  });

  it('never contains the raw device uid anywhere in the payload', () => {
    const body = buildPortalUpsertBody(MEMBER_ID, {
      eventId: 'ev-1',
      eventName: '見本市',
      url: 'https://example.com/e/ev-1',
      counts: { unreadCount: 0, couponCount: 0 },
    });
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(DEVICE_UID);
    expect(serialized).toContain(MEMBER_ID);
  });
});

describe('buildPortalRemoveBody', () => {
  it('builds the honke contract shape and carries no raw device uid', () => {
    const body = buildPortalRemoveBody(MEMBER_ID, 'ev-1');
    expect(body).toEqual({
      action: 'remove',
      product: 'event',
      identityKey: MEMBER_ID,
      destinationId: 'ev-1',
    });
    expect(JSON.stringify(body)).not.toContain(DEVICE_UID);
  });
});

describe('badgeCountsChanged', () => {
  const counts = { unreadCount: 1, couponCount: 2 };

  it('is true when there is no snapshot yet', () => {
    expect(badgeCountsChanged(null, counts)).toBe(true);
    expect(badgeCountsChanged(undefined, counts)).toBe(true);
    expect(badgeCountsChanged({}, counts)).toBe(true);
  });

  it('is false when both counts match the snapshot', () => {
    expect(
      badgeCountsChanged({ unreadCount: 1, couponCount: 2 }, counts),
    ).toBe(false);
  });

  it('is true when either count differs', () => {
    expect(
      badgeCountsChanged({ unreadCount: 0, couponCount: 2 }, counts),
    ).toBe(true);
    expect(
      badgeCountsChanged({ unreadCount: 1, couponCount: 5 }, counts),
    ).toBe(true);
  });

  it('is true when counts match but the last sync was not today (JST)', () => {
    expect(
      badgeCountsChanged(
        { unreadCount: 1, couponCount: 2, syncedDate: '2026-12-20' },
        counts,
        '2026-12-21',
      ),
    ).toBe(true);
    expect(
      badgeCountsChanged(
        { unreadCount: 1, couponCount: 2, syncedDate: '2026-12-21' },
        counts,
        '2026-12-21',
      ),
    ).toBe(false);
    // 旧控え（syncedDate なし）は送り直しになる
    expect(
      badgeCountsChanged({ unreadCount: 1, couponCount: 2 }, counts, '2026-12-21'),
    ).toBe(true);
  });

  it('is true when counts match but the icon changed', () => {
    const withIcon = {
      unreadCount: 1,
      couponCount: 2,
      iconUrl: 'https://example.com/new.png',
    };
    expect(
      badgeCountsChanged(
        {
          unreadCount: 1,
          couponCount: 2,
          syncedDate: '2026-12-21',
          iconUrl: 'https://example.com/old.png',
        },
        withIcon,
        '2026-12-21',
      ),
    ).toBe(true);
    expect(
      badgeCountsChanged(
        {
          unreadCount: 1,
          couponCount: 2,
          syncedDate: '2026-12-21',
          iconUrl: 'https://example.com/new.png',
        },
        withIcon,
        '2026-12-21',
      ),
    ).toBe(false);
  });
});

describe('postPortalLink', () => {
  const body = buildPortalRemoveBody(MEMBER_ID, 'ev-1');

  it('does not send anything when the secret is unset', async () => {
    const fetchFn = vi.fn();
    const sent = await postPortalLink(body, {
      secret: null,
      fetchFn: fetchFn as never,
    });
    expect(sent).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('posts to the honke link API with the secret header', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue({ ok: true, status: 200 } as Response);
    const sent = await postPortalLink(body, {
      secret: 'shared-secret',
      fetchFn: fetchFn as never,
    });
    expect(sent).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as [
      string,
      { method: string; headers: Record<string, string>; body: string },
    ];
    expect(url).toBe(PORTAL_LINK_API_URL);
    expect(url).toBe('https://push-taro.com/api/portal/link');
    expect(init.method).toBe('POST');
    expect(init.headers['x-portal-secret']).toBe('shared-secret');
    const parsed = JSON.parse(init.body) as Record<string, unknown>;
    expect(parsed).toEqual(body);
    expect(init.body).not.toContain(DEVICE_UID);
  });

  it('returns false (without throwing) on HTTP errors and network failures', async () => {
    const httpError = vi
      .fn()
      .mockResolvedValue({ ok: false, status: 500 } as Response);
    await expect(
      postPortalLink(body, { secret: 's', fetchFn: httpError as never }),
    ).resolves.toBe(false);

    const networkError = vi.fn().mockRejectedValue(new Error('offline'));
    await expect(
      postPortalLink(body, { secret: 's', fetchFn: networkError as never }),
    ).resolves.toBe(false);
  });
});
