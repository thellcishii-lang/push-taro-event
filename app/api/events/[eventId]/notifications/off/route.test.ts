// app/api/events/[eventId]/notifications/off/route.test.ts
// 通知オフ API: 本人確認のうえで disableEventPush を呼ぶ。
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  memberIdFromRequest: vi.fn(),
  disableEventPush: vi.fn(),
}));

vi.mock('@/lib/event-member-auth', () => ({
  memberIdFromRequest: mocks.memberIdFromRequest,
}));
vi.mock('@/lib/event-register', () => ({
  disableEventPush: mocks.disableEventPush,
}));

import { POST } from './route';

const EVENT_ID = 'evt-1';
const MEMBER_ID = 'member-1';

function postRequest() {
  return new Request(
    `http://localhost/api/events/${EVENT_ID}/notifications/off`,
    { method: 'POST', headers: { Authorization: 'Bearer token' } },
  );
}

const params = () => ({ params: Promise.resolve({ eventId: EVENT_ID }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.memberIdFromRequest.mockResolvedValue({ memberId: MEMBER_ID });
  mocks.disableEventPush.mockResolvedValue({ ok: true });
});

describe('POST /api/events/[eventId]/notifications/off', () => {
  it('本人の通知をオフにする', async () => {
    const res = await POST(postRequest(), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mocks.disableEventPush).toHaveBeenCalledWith(EVENT_ID, MEMBER_ID);
  });

  it('認証で弾かれたらオフ処理をしない', async () => {
    mocks.memberIdFromRequest.mockResolvedValue({
      error: NextResponse.json({ error: '認証が必要です' }, { status: 401 }),
    });
    const res = await POST(postRequest(), params());
    expect(res.status).toBe(401);
    expect(mocks.disableEventPush).not.toHaveBeenCalled();
  });

  it('イベントが無ければ 404 を返す', async () => {
    mocks.disableEventPush.mockResolvedValue({
      ok: false,
      status: 404,
      error: 'イベントが見つかりません',
    });
    const res = await POST(postRequest(), params());
    expect(res.status).toBe(404);
  });

  it('オフ状態を記録できなければ 500 を返す', async () => {
    mocks.disableEventPush.mockResolvedValue({
      ok: false,
      status: 500,
      error: '通知をオフにできませんでした',
    });
    const res = await POST(postRequest(), params());
    expect(res.status).toBe(500);
  });
});
