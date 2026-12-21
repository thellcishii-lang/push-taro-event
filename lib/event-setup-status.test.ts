// lib/event-setup-status.test.ts
// ガイド付きセットアップの状況導出:
// - 実データから完了／未完了が導かれる
// - next は必須の未完了を優先する
// - 画像項目は via: 'image' で、チャットで受け取る案内が入る
// - プッシュは下書きが無いため「予約」として導く（scheduledAt 必須）
import { describe, expect, it } from 'vitest';
import type { EventConfig } from './event';
import { emptyEventChatSettings } from './event-chat-settings';
import { deriveSetupStatus, type SetupCounts } from './event-setup-status';

const ZERO_COUNTS: SetupCounts = {
  exhibitors: 0,
  coupons: 0,
  activeCoupons: 0,
  infoPdfs: 0,
  pushScheduled: 0,
  billingOptionEnabled: false,
};

function fakeEvent(overrides: Partial<EventConfig> = {}): EventConfig {
  return {
    id: 'evt-1',
    name: '見本市',
    ownerUid: 'owner-1',
    startDate: '2026-12-31',
    endDate: '2027-01-10',
    resetMode: 'full-daily',
    resetTime: '00:00',
    subscriberCap: 50000,
    defaultLocale: 'ja',
    admissionQrEnabled: false,
    links: [],
    appIconUrl: null,
    bandDisplayName: null,
    couponCap: 100,
    chat: emptyEventChatSettings(),
    backupRetentionDays: 0,
    status: 'draft',
    lastResetDate: null,
    finalizedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  } as EventConfig;
}

function itemByKey(
  status: ReturnType<typeof deriveSetupStatus>,
  key: string,
) {
  const item = status.items.find((entry) => entry.key === key);
  if (!item) throw new Error(`item not found: ${key}`);
  return item;
}

describe('deriveSetupStatus', () => {
  it('空のイベントでは必須項目が未完了になり、next は最初の必須未完了', () => {
    const status = deriveSetupStatus(fakeEvent(), ZERO_COUNTS, 'https://example.com');
    expect(itemByKey(status, 'name').status).toBe('done');
    expect(itemByKey(status, 'period').status).toBe('done');
    expect(itemByKey(status, 'exhibitors').status).toBe('missing');
    expect(itemByKey(status, 'appIcon').status).toBe('missing');
    expect(status.next?.key).toBe('exhibitors');
    expect(status.progress.requiredDone).toBe(2); // name + period
    expect(status.progress.requiredTotal).toBe(5);
    expect(status.links.visitor).toBe('https://example.com/e/evt-1');
    expect(status.links.console).toBe('https://example.com/event-admin?edit=evt-1');
  });

  it('実データがそろうと完了になる（表示名・アイコン・クーポン・公開）', () => {
    const status = deriveSetupStatus(
      fakeEvent({
        bandDisplayName: '見本市 2027',
        appIconUrl: 'https://example.com/icon.png',
        links: [{ title: '公式サイト', url: 'https://example.com' }],
        admissionQrEnabled: true,
        status: 'live',
      }),
      { ...ZERO_COUNTS, exhibitors: 2, coupons: 1, activeCoupons: 1, infoPdfs: 1 },
      'https://example.com/',
    );
    expect(itemByKey(status, 'displayName').status).toBe('done');
    expect(itemByKey(status, 'appIcon').status).toBe('done');
    expect(itemByKey(status, 'links').status).toBe('done');
    expect(itemByKey(status, 'coupons').status).toBe('done');
    expect(itemByKey(status, 'publish').status).toBe('done');
    expect(status.next?.key).toBe('chat'); // 必須は完了、任意の未完了へ進む
  });

  it('画像項目は via=image で、チャットで画像を受け取る案内が入る', () => {
    const status = deriveSetupStatus(fakeEvent(), ZERO_COUNTS, 'https://example.com');
    const appIcon = itemByKey(status, 'appIcon');
    expect(appIcon.via).toBe('image');
    expect(appIcon.hint).toContain('チャットに送ってください');
    expect(appIcon.hint).toContain('アップロード');
  });

  it('プッシュは下書きではなく予約として導く（scheduledAt 必須）', () => {
    const status = deriveSetupStatus(fakeEvent(), ZERO_COUNTS, 'https://example.com');
    const push = itemByKey(status, 'pushReservation');
    expect(push.label).toBe('プッシュ予約');
    expect(push.status).toBe('missing');
    expect(push.hint).toContain('scheduledAt');
    const done = deriveSetupStatus(
      fakeEvent(),
      { ...ZERO_COUNTS, pushScheduled: 1 },
      'https://example.com',
    );
    expect(itemByKey(done, 'pushReservation').status).toBe('done');
  });

  it('案内PDFと出店者課金は管理画面操作（via=console）として導く', () => {
    const status = deriveSetupStatus(fakeEvent(), ZERO_COUNTS, 'https://example.com');
    expect(itemByKey(status, 'infoPdfs').via).toBe('console');
    expect(itemByKey(status, 'shopBilling').via).toBe('console');
    const done = deriveSetupStatus(
      fakeEvent(),
      { ...ZERO_COUNTS, infoPdfs: 2, billingOptionEnabled: true },
      'https://example.com',
    );
    expect(itemByKey(done, 'infoPdfs').status).toBe('done');
    expect(itemByKey(done, 'shopBilling').status).toBe('done');
  });

  it('全項目完了なら next は null', () => {
    const chat = emptyEventChatSettings();
    chat.enabled = true;
    const status = deriveSetupStatus(
      fakeEvent({
        bandDisplayName: '見本市 2027',
        appIconUrl: 'https://example.com/icon.png',
        links: [{ title: '公式サイト', url: 'https://example.com' }],
        admissionQrEnabled: true,
        chat,
        status: 'live',
      }),
      {
        exhibitors: 1,
        coupons: 1,
        activeCoupons: 1,
        infoPdfs: 1,
        pushScheduled: 1,
        billingOptionEnabled: true,
      },
      'https://example.com',
    );
    expect(status.next).toBeNull();
    expect(status.progress.done).toBe(status.progress.total);
  });
});
