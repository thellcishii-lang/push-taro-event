// lib/portal-link-shared.test.ts
// 共通ポータル入口 URL の組み立て（クライアント共有）。
// link_key はタイル同期の identityKey（別名解決済み memberId）と
// 同じキーを渡す前提で、入口は必ずキー付きになることを検証する。
import { describe, expect, it } from 'vitest';
import {
  PORTAL_LINK_PRODUCT,
  PORTAL_SESSION_URL,
  isParticipationAddedToPortal,
  unifiedPortalSessionUrl,
} from './portal-link-shared';

describe('unifiedPortalSessionUrl', () => {
  it('session の入口に link_product と link_key を付ける', () => {
    expect(unifiedPortalSessionUrl('member-1')).toBe(
      'https://push-taro.com/api/portal/session?link_product=event&link_key=member-1',
    );
  });

  it('製品 ID は event で、入口はキー無しの素の /portal ではない', () => {
    expect(PORTAL_LINK_PRODUCT).toBe('event');
    expect(PORTAL_SESSION_URL).not.toBe('https://push-taro.com/portal');
    expect(unifiedPortalSessionUrl('member-1')).not.toBe(
      'https://push-taro.com/portal',
    );
  });

  it('1タップ追加の遷移では added_destination も付ける', () => {
    expect(
      unifiedPortalSessionUrl('member-1', { addedDestinationId: 'event-1' }),
    ).toBe(
      'https://push-taro.com/api/portal/session?link_product=event&link_key=member-1&added_destination=event-1',
    );
  });
});

describe('isParticipationAddedToPortal（追加済み判定）', () => {
  it('portalAddedAt があれば追加済み', () => {
    expect(
      isParticipationAddedToPortal({
        portalAddedAt: '2026-12-22T03:00:00.000Z',
      }),
    ).toBe(true);
  });
  it('自動同期時代のバッジ送信値の控えがあれば追加済み', () => {
    expect(
      isParticipationAddedToPortal({ portalBadgeSyncedDate: '2026-12-21' }),
    ).toBe(true);
    expect(
      isParticipationAddedToPortal({
        portalBadgeUnread: 0,
        portalBadgeCoupon: 0,
      }),
    ).toBe(true);
  });
  it('控えが無ければ未追加', () => {
    expect(isParticipationAddedToPortal({})).toBe(false);
    expect(isParticipationAddedToPortal(null)).toBe(false);
    expect(isParticipationAddedToPortal(undefined)).toBe(false);
    expect(isParticipationAddedToPortal({ portalAddedAt: '  ' })).toBe(false);
    expect(isParticipationAddedToPortal({ portalBadgeUnread: 0 })).toBe(false);
  });
});
