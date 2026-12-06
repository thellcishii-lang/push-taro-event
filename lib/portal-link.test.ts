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

// 本人キー（memberId）は電話番号の SHA-256 ハッシュ。生の電話番号ではない。
const PHONE = '+819012345678';
const MEMBER_ID = createHash('sha256').update(PHONE).digest('hex');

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
      counts: { unreadCount: 2, couponCount: 3 },
    });
    expect(body).toEqual({
      action: 'upsert',
      product: 'event',
      identityKey: MEMBER_ID,
      destination: {
        destinationId: 'ev-1',
        name: '見本市',
        iconUrl: '',
        themeColor: null,
        url: 'https://example.com/e/ev-1',
        unreadCount: 2,
        couponCount: 3,
      },
    });
  });

  it('never contains the raw phone number anywhere in the payload', () => {
    const body = buildPortalUpsertBody(MEMBER_ID, {
      eventId: 'ev-1',
      eventName: '見本市',
      url: 'https://example.com/e/ev-1',
      counts: { unreadCount: 0, couponCount: 0 },
    });
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(PHONE);
    expect(serialized).not.toContain('819012345678');
    expect(serialized).toContain(MEMBER_ID);
  });
});

describe('buildPortalRemoveBody', () => {
  it('builds the honke contract shape and carries no phone number', () => {
    const body = buildPortalRemoveBody(MEMBER_ID, 'ev-1');
    expect(body).toEqual({
      action: 'remove',
      product: 'event',
      identityKey: MEMBER_ID,
      destinationId: 'ev-1',
    });
    expect(JSON.stringify(body)).not.toContain(PHONE);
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
    expect(init.body).not.toContain(PHONE);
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
