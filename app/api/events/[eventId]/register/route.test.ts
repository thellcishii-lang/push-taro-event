// app/api/events/[eventId]/register/route.test.ts
// 来場者登録 API: 登録のきっかけ（source）の受け渡しと pushEnabled の
// 応答を検証する。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  registerEventVisitor: vi.fn(),
}));

vi.mock('@/lib/firebase-admin', () => ({
  authAdmin: { verifyIdToken: mocks.verifyIdToken },
}));
vi.mock('@/lib/rate-limit', () => ({
  enforceRateLimit: vi.fn(async () => null),
}));
vi.mock('@/lib/event-register', () => ({
  registerEventVisitor: mocks.registerEventVisitor,
}));

import { POST } from './route';

const EVENT_ID = 'evt-1';

function postRequest(body: Record<string, unknown>) {
  return new Request(`http://localhost/api/events/${EVENT_ID}/register`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer token',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

const params = () => ({ params: Promise.resolve({ eventId: EVENT_ID }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.verifyIdToken.mockResolvedValue({ uid: 'device-uid-1' });
  mocks.registerEventVisitor.mockResolvedValue({
    ok: true,
    memberId: 'member-1',
    pushEnabled: true,
  });
});

describe('POST /api/events/[eventId]/register', () => {
  it('source: heal をそのまま渡し、pushEnabled を返す', async () => {
    mocks.registerEventVisitor.mockResolvedValue({
      ok: true,
      memberId: 'member-1',
      pushEnabled: false,
    });
    const res = await POST(
      postRequest({ fcmToken: 'tok-1', lang: 'ja', source: 'heal' }),
      params(),
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      ok: true,
      memberId: 'member-1',
      pushEnabled: false,
    });
    expect(mocks.registerEventVisitor).toHaveBeenCalledWith(EVENT_ID, {
      deviceUid: 'device-uid-1',
      fcmToken: 'tok-1',
      lang: 'ja',
      source: 'heal',
    });
  });

  it('source 未指定は explicit（明示的な有効化）として扱う', async () => {
    const res = await POST(postRequest({ fcmToken: 'tok-1' }), params());
    expect(res.status).toBe(201);
    expect(mocks.registerEventVisitor).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ source: 'explicit' }),
    );
  });
});
