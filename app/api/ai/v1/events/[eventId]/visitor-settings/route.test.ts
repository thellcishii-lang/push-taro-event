// app/api/ai/v1/events/[eventId]/visitor-settings/route.test.ts
// 主催者AI向け来場者画面設定 API:
// - チャット用AIキーの認証が前提（ガードの結果をそのまま返す）
// - GET は表示名の設定値と帯に出る解決値（未設定はイベント名）を返す
// - PUT は省略で現在値維持、null で未設定に戻す、長すぎる名前は 400
// - 終了処理済みイベントは 409
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiChatKey: vi.fn(),
  updateEvent: vi.fn(),
}));

vi.mock('@/lib/chat-ai-key', () => ({
  requireAiChatKey: mocks.requireAiChatKey,
}));
vi.mock('@/lib/event-store', () => ({
  updateEvent: mocks.updateEvent,
}));

import { GET, PUT } from './route';

const EVENT_ID = 'event-1';
const params = { params: Promise.resolve({ eventId: EVENT_ID }) };

function guardOk(partial: Record<string, unknown> = {}) {
  mocks.requireAiChatKey.mockResolvedValue({
    keyId: 'key-1',
    keyLabel: 'テストキー',
    event: {
      id: EVENT_ID,
      name: 'テスト展示会',
      bandDisplayName: null,
      appIconUrl: null,
      finalizedAt: null,
      ...partial,
    },
  });
}

function putRequest(body: unknown) {
  return new Request(
    `http://localhost/api/ai/v1/events/${EVENT_ID}/visitor-settings`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-AI-Key': 'dummy' },
      body: JSON.stringify(body),
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.updateEvent.mockResolvedValue(undefined);
});

describe('GET visitor-settings', () => {
  it('ガードで弾かれたらそのまま返す', async () => {
    mocks.requireAiChatKey.mockResolvedValue({
      error: NextResponse.json({ error: 'AIキーが正しくありません' }, { status: 401 }),
    });
    const res = await GET(new Request('http://localhost/x'), params);
    expect(res.status).toBe(401);
  });

  it('表示名未設定: 解決値はイベント名', async () => {
    guardOk();
    const res = await GET(new Request('http://localhost/x'), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.eventName).toBe('テスト展示会');
    expect(body.bandDisplayName).toBeNull();
    expect(body.bandDisplayNameResolved).toBe('テスト展示会');
    expect(body.appIconUrl).toBeNull();
  });

  it('表示名設定済み: 解決値は表示名', async () => {
    guardOk({ bandDisplayName: '春の展示会' });
    const res = await GET(new Request('http://localhost/x'), params);
    const body = await res.json();
    expect(body.bandDisplayNameResolved).toBe('春の展示会');
  });
});

describe('PUT visitor-settings', () => {
  it('表示名を変更して変更内容を返す', async () => {
    guardOk();
    const res = await PUT(putRequest({ bandDisplayName: '春の展示会' }), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.bandDisplayName).toBe('春の展示会');
    expect(body.bandDisplayNameResolved).toBe('春の展示会');
    expect(body.changes).toEqual([
      '来場者トップの表示名を「春の展示会」に変更しました',
    ]);
    expect(mocks.updateEvent).toHaveBeenCalledWith(EVENT_ID, {
      bandDisplayName: '春の展示会',
    });
  });

  it('省略は現在値維持（書き込まない）', async () => {
    guardOk({ bandDisplayName: '春の展示会' });
    const res = await PUT(putRequest({}), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.bandDisplayName).toBe('春の展示会');
    expect(body.changes).toEqual([]);
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });

  it('null は未設定（イベント名表示）に戻す', async () => {
    guardOk({ bandDisplayName: '春の展示会' });
    const res = await PUT(putRequest({ bandDisplayName: null }), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.bandDisplayName).toBeNull();
    expect(body.bandDisplayNameResolved).toBe('テスト展示会');
    expect(mocks.updateEvent).toHaveBeenCalledWith(EVENT_ID, {
      bandDisplayName: null,
    });
  });

  it('長すぎる表示名は 400', async () => {
    guardOk();
    const res = await PUT(
      putRequest({ bandDisplayName: 'あ'.repeat(61) }),
      params,
    );
    expect(res.status).toBe(400);
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });

  it('終了処理済みイベントは 409', async () => {
    guardOk({ finalizedAt: '2026-12-31T00:00:00.000Z' });
    const res = await PUT(putRequest({ bandDisplayName: 'x' }), params);
    expect(res.status).toBe(409);
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });
});
