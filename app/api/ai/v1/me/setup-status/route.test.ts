// 出店者のセットアップ状況: 本人の項目だけを主催者側と同じ形
// （items / next / progress / summary）で返す。他社のクーポンは数えない。
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireExhibitorAiKey: vi.fn(),
  listCoupons: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireExhibitorAiKey: mocks.requireExhibitorAiKey,
}));
vi.mock('@/lib/event-coupon', () => ({
  listCoupons: mocks.listCoupons,
}));

import { GET } from './route';

const exhibitor = {
  id: 'exhibitor-1',
  name: '株式会社アルファ',
  email: 'a@example.com',
  hasAccessCode: true,
  lang: 'ja',
  billingSuspended: false,
  chatComment: '',
  chatIconUrl: null,
  chatActive: false,
  pageStyle: 'standard',
  lpPage: null,
};

function request() {
  return new Request('http://localhost/api/ai/v1/me/setup-status', {
    headers: { 'X-AI-Key': 'pte_event-1.key12345.secret-secret-secret' },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireExhibitorAiKey.mockResolvedValue({
    keyId: 'key12345',
    keyLabel: 'テスト',
    eventId: 'event-1',
    event: { id: 'event-1', name: 'テスト展示会' },
    exhibitor,
  });
  mocks.listCoupons.mockResolvedValue([
    { id: 'c1', exhibitorId: 'exhibitor-2' },
  ]);
});

describe('GET /api/ai/v1/me/setup-status', () => {
  it('ガードで弾かれたらそのまま返す（401）', async () => {
    mocks.requireExhibitorAiKey.mockResolvedValue({
      error: NextResponse.json(
        { error: 'キーが正しくありません' },
        { status: 401 },
      ),
    });
    const res = await GET(request());
    expect(res.status).toBe(401);
  });

  it('未完了項目と next / summary を返し、他社のクーポンは数えない', async () => {
    const res = await GET(request());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.event).toEqual({ id: 'event-1', name: 'テスト展示会' });
    expect(body.exhibitor).toEqual({
      id: 'exhibitor-1',
      name: '株式会社アルファ',
    });
    expect(body.couponCount).toBe(0);
    expect(body.progress).toEqual({
      done: 0,
      total: 4,
      requiredDone: 0,
      requiredTotal: 3,
    });
    expect(body.next.key).toBe('chatComment');
    expect(body.summary).toContain('必須3項目中0項目');
    expect(body.lpMissing.length).toBeGreaterThan(0);
    // メール等の管理項目は出さない
    expect(JSON.stringify(body)).not.toContain('a@example.com');
  });

  it('必須がそろえば next は任意項目、全てそろえば null', async () => {
    mocks.requireExhibitorAiKey.mockResolvedValue({
      keyId: 'key12345',
      keyLabel: 'テスト',
      eventId: 'event-1',
      event: { id: 'event-1', name: 'テスト展示会' },
      exhibitor: {
        ...exhibitor,
        chatComment: '焼きたてです',
        chatIconUrl: 'https://example.com/icon.png',
      },
    });
    mocks.listCoupons.mockResolvedValue([
      { id: 'c1', exhibitorId: 'exhibitor-1' },
    ]);
    const res = await GET(request());
    const body = await res.json();
    expect(body.progress.requiredDone).toBe(3);
    expect(body.next.key).toBe('lpPage');
  });
});
