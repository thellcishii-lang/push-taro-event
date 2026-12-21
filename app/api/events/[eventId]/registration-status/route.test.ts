// app/api/events/[eventId]/registration-status/route.test.ts
// 登録状態の確認 API: 端末認証トークンから本人を特定し、
// 現在のリセット範囲で登録済みかどうかと本人キー（memberId）を
// 返すことを検証する。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  getVisitorRegistrationStatus: vi.fn(),
}));

vi.mock('@/lib/firebase-admin', () => ({
  authAdmin: { verifyIdToken: mocks.verifyIdToken },
}));

vi.mock('@/lib/event-register', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/event-register')>();
  return {
    ...actual,
    getVisitorRegistrationStatus: mocks.getVisitorRegistrationStatus,
  };
});

const { GET } = await import('./route');
const { memberIdForDevice } = await import('@/lib/event-coupon');

const DEVICE_UID = 'device-uid-1';

function request(withAuth = true) {
  return new Request('http://localhost/api/events/event-1/registration-status', {
    headers: withAuth ? { Authorization: 'Bearer test-token' } : {},
  });
}

function params() {
  return { params: Promise.resolve({ eventId: 'event-1' }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.verifyIdToken.mockResolvedValue({ uid: DEVICE_UID });
  mocks.getVisitorRegistrationStatus.mockResolvedValue({
    ok: true,
    registered: true,
    pushEnabled: true,
  });
});

describe('GET /api/events/[eventId]/registration-status', () => {
  it('登録済みなら registered=true と memberId を返し、端末 uid から導いた memberId で引く', async () => {
    const res = await GET(request(), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      registered: true,
      pushEnabled: true,
      memberId: memberIdForDevice(DEVICE_UID),
    });
    expect(mocks.getVisitorRegistrationStatus).toHaveBeenCalledWith(
      'event-1',
      memberIdForDevice(DEVICE_UID),
    );
  });

  it('未登録なら registered=false を返す', async () => {
    mocks.getVisitorRegistrationStatus.mockResolvedValue({
      ok: true,
      registered: false,
      pushEnabled: false,
    });
    const res = await GET(request(), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      registered: false,
      pushEnabled: false,
      memberId: memberIdForDevice(DEVICE_UID),
    });
  });

  it('通知オフの間は registered=true でも pushEnabled=false を返す', async () => {
    mocks.getVisitorRegistrationStatus.mockResolvedValue({
      ok: true,
      registered: true,
      pushEnabled: false,
    });
    const res = await GET(request(), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      registered: true,
      pushEnabled: false,
      memberId: memberIdForDevice(DEVICE_UID),
    });
  });

  it('イベントが無ければ 404', async () => {
    mocks.getVisitorRegistrationStatus.mockResolvedValue({
      ok: false,
      status: 404,
      error: 'イベントが見つかりません',
    });
    const res = await GET(request(), params());
    expect(res.status).toBe(404);
  });

  it('Authorization ヘッダーが無ければ 401 で、状態確認は呼ばない', async () => {
    const res = await GET(request(false), params());
    expect(res.status).toBe(401);
    expect(mocks.getVisitorRegistrationStatus).not.toHaveBeenCalled();
  });

  it('uid を含まないトークンは 401', async () => {
    mocks.verifyIdToken.mockResolvedValue({});
    const res = await GET(request(), params());
    expect(res.status).toBe(401);
    expect(mocks.getVisitorRegistrationStatus).not.toHaveBeenCalled();
  });

  it('電話番号だけの旧トークン（uid なし）も 401', async () => {
    mocks.verifyIdToken.mockResolvedValue({ phone_number: '+819012345678' });
    const res = await GET(request(), params());
    expect(res.status).toBe(401);
    expect(mocks.getVisitorRegistrationStatus).not.toHaveBeenCalled();
  });

  it('トークン検証に失敗したら 401', async () => {
    mocks.verifyIdToken.mockRejectedValue(new Error('expired'));
    const res = await GET(request(), params());
    expect(res.status).toBe(401);
    expect(mocks.getVisitorRegistrationStatus).not.toHaveBeenCalled();
  });
});
