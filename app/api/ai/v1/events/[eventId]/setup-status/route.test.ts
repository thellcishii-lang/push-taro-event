// app/api/ai/v1/events/[eventId]/setup-status/route.test.ts
// ガイド付きセットアップ状況 API:
// - 認証で弾かれたら状況を返さない
// - 実データ（件数・設定）から items / next / summary が返る
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyEventChatSettings } from '@/lib/event-chat-settings';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  listExhibitors: vi.fn(),
  listCoupons: vi.fn(),
  listInfoPdfs: vi.fn(),
  listCampaigns: vi.fn(),
  findOrganizerByOwnerUid: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-coupon', () => ({
  listExhibitors: mocks.listExhibitors,
  listCoupons: mocks.listCoupons,
}));
vi.mock('@/lib/event-info', () => ({
  listInfoPdfs: mocks.listInfoPdfs,
}));
vi.mock('@/lib/event-push', () => ({
  listCampaigns: mocks.listCampaigns,
}));
vi.mock('@/lib/organizers', () => ({
  findOrganizerByOwnerUid: mocks.findOrganizerByOwnerUid,
}));

import { GET } from './route';

const EVENT_ID = 'evt-1';

function eventFixture() {
  return {
    id: EVENT_ID,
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
  };
}

function getRequest() {
  return new Request(
    `http://localhost/api/ai/v1/events/${EVENT_ID}/setup-status`,
    { headers: { 'X-AI-Key': 'secret' } },
  );
}

const params = () => ({ params: Promise.resolve({ eventId: EVENT_ID }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAiEditKey.mockResolvedValue({
    keyId: 'aikey_1',
    keyLabel: '自宅のClaude',
    event: eventFixture(),
  });
  mocks.listExhibitors.mockResolvedValue([]);
  mocks.listCoupons.mockResolvedValue([]);
  mocks.listInfoPdfs.mockResolvedValue([]);
  mocks.listCampaigns.mockResolvedValue([]);
  mocks.findOrganizerByOwnerUid.mockResolvedValue(null);
});

describe('GET /api/ai/v1/events/[eventId]/setup-status', () => {
  it('未完了項目と次にやることが返る', async () => {
    const response = await GET(getRequest(), params());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.event.id).toBe(EVENT_ID);
    expect(body.next.key).toBe('exhibitors');
    expect(body.summary).toContain('出店者の登録');
    const appIcon = body.items.find(
      (item: { key: string }) => item.key === 'appIcon',
    );
    expect(appIcon.via).toBe('image');
    const push = body.items.find(
      (item: { key: string }) => item.key === 'pushReservation',
    );
    expect(push.label).toBe('プッシュ予約');
    expect(body.links.visitor).toContain(`/e/${EVENT_ID}`);
  });

  it('認証で弾かれたらそのエラーをそのまま返し、件数取得をしない', async () => {
    mocks.requireAiEditKey.mockResolvedValue({
      error: NextResponse.json({ error: 'キーが違います' }, { status: 401 }),
    });
    const response = await GET(getRequest(), params());
    expect(response.status).toBe(401);
    expect(mocks.listCoupons).not.toHaveBeenCalled();
  });
});
