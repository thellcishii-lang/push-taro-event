// app/api/events/[eventId]/exhibitors/[exhibitorId]/route.test.ts
// 主催者向けの出店者 編集（PATCH）・削除（DELETE）のルートテスト。
// - 編集: lib の検証結果（特にメール競合の 409）がそのまま返ること。
// - 削除: 履歴ありの 409 理由がそのまま返ること。
// - 非 owner はガードのエラーをそのまま返し、lib を呼ばないこと。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';

const mocks = vi.hoisted(() => ({
  requireEventOwner: vi.fn(),
  listExhibitors: vi.fn(),
  updateExhibitorProfile: vi.fn(),
  deleteExhibitorRecord: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireEventOwner: mocks.requireEventOwner,
}));
vi.mock('@/lib/event-coupon', () => ({
  listExhibitors: mocks.listExhibitors,
}));
vi.mock('@/lib/exhibitor-access', () => ({
  ExhibitorAccessError: class ExhibitorAccessError extends Error {
    status: number;
    constructor(message: string, status = 400) {
      super(message);
      this.status = status;
    }
  },
  updateExhibitorProfile: mocks.updateExhibitorProfile,
  deleteExhibitorRecord: mocks.deleteExhibitorRecord,
}));

import { ExhibitorAccessError } from '@/lib/exhibitor-access';
import { DELETE, PATCH } from './route';

const EVENT_ID = 'event-1';
const EXHIBITOR_ID = 'exh-1';
const EMAIL = 'exhibitor@example.com';

function patchRequest(body: Record<string, unknown>) {
  return new Request(
    `http://localhost/api/events/${EVENT_ID}/exhibitors/${EXHIBITOR_ID}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
}

function deleteRequest() {
  return new Request(
    `http://localhost/api/events/${EVENT_ID}/exhibitors/${EXHIBITOR_ID}`,
    { method: 'DELETE' },
  );
}

const params = Promise.resolve({ eventId: EVENT_ID, exhibitorId: EXHIBITOR_ID });

function mockOwner() {
  mocks.requireEventOwner.mockResolvedValue({
    uid: 'owner-1',
    event: { name: 'テストイベント', defaultLocale: 'ja' },
  });
}

function mockNonOwner() {
  mocks.requireEventOwner.mockResolvedValue({
    error: NextResponse.json({ error: '権限がありません' }, { status: 403 }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockOwner();
  mocks.listExhibitors.mockResolvedValue([
    {
      id: EXHIBITOR_ID,
      name: '新しい名前',
      email: 'new@example.com',
      hasAccessCode: true,
      lang: 'ja',
    },
  ]);
});

describe('PATCH /api/events/[eventId]/exhibitors/[exhibitorId]', () => {
  it('編集でき、更新後の出店者を返す（コードは含めない）', async () => {
    mocks.updateExhibitorProfile.mockResolvedValue({
      exhibitorId: EXHIBITOR_ID,
      name: '新しい名前',
      email: 'new@example.com',
    });
    const response = await PATCH(
      patchRequest({ name: '新しい名前', email: 'new@example.com' }),
      { params },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.exhibitor).toMatchObject({
      id: EXHIBITOR_ID,
      name: '新しい名前',
      email: 'new@example.com',
    });
    expect(body.exhibitor).not.toHaveProperty('accessCode');
    expect(mocks.updateExhibitorProfile).toHaveBeenCalledWith({
      eventId: EVENT_ID,
      exhibitorId: EXHIBITOR_ID,
      name: '新しい名前',
      email: 'new@example.com',
    });
  });

  it('メール競合は lib の 409 をそのまま返す', async () => {
    mocks.updateExhibitorProfile.mockRejectedValue(
      new ExhibitorAccessError(
        'そのメールアドレスはこのイベントで既に登録されています',
        409,
      ),
    );
    const response = await PATCH(
      patchRequest({ name: '名前', email: 'other@example.com' }),
      { params },
    );
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error).toContain('既に登録されています');
  });

  it('非 owner はガードのエラーを返し、lib を呼ばない', async () => {
    mockNonOwner();
    const response = await PATCH(patchRequest({ name: '名前', email: EMAIL }), {
      params,
    });
    expect(response.status).toBe(403);
    expect(mocks.updateExhibitorProfile).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/events/[eventId]/exhibitors/[exhibitorId]', () => {
  it('履歴のない出店者は削除できる', async () => {
    mocks.deleteExhibitorRecord.mockResolvedValue(undefined);
    const response = await DELETE(deleteRequest(), { params });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ ok: true });
    expect(mocks.deleteExhibitorRecord).toHaveBeenCalledWith({
      eventId: EVENT_ID,
      exhibitorId: EXHIBITOR_ID,
    });
  });

  it('履歴があると lib の 409 理由をそのまま返す', async () => {
    mocks.deleteExhibitorRecord.mockRejectedValue(
      new ExhibitorAccessError('クーポンが登録されているため削除できません', 409),
    );
    const response = await DELETE(deleteRequest(), { params });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error).toContain('クーポンが登録されているため削除できません');
  });

  it('非 owner はガードのエラーを返し、lib を呼ばない', async () => {
    mockNonOwner();
    const response = await DELETE(deleteRequest(), { params });
    expect(response.status).toBe(403);
    expect(mocks.deleteExhibitorRecord).not.toHaveBeenCalled();
  });
});
