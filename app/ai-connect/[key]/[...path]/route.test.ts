// app/ai-connect/[key]/[...path]/route.test.ts
// AI連携URLの中継（/ai-connect/{token}/...、DX-taro と同じ入口）:
// - 続きにパスを付けると、サーバー側でキー復号して内部APIへ
//   X-AI-Key 付きで中継する（AI側にヘッダー不要）
// - 本文表示猶予（30分）を過ぎても中継は使える
// - 内部ホストでは http://127.0.0.1:{port} へ中継する
// - 無効・失効は理由を区別しない404、HEAD・プリフェッチは404にしない
// - パス遡行は受け付けない
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const TOKEN = Buffer.from(
  JSON.stringify(['token12345', 'secret-secret-secret-secret']),
  'utf8',
).toString('base64url');
const ORGANIZER_KEY = 'pta_key12345.secret-secret-secret';

const mocks = vi.hoisted(() => ({
  openAiConnectLink: vi.fn(),
}));

vi.mock('@/lib/ai-connect-link', () => ({
  openAiConnectLink: mocks.openAiConnectLink,
  parseAiConnectToken: (value: unknown) =>
    typeof value === 'string' && value.length > 20 && !value.includes('.')
      ? { tokenId: 'token12345', secret: 'secret' }
      : null,
}));

import { GET, HEAD, POST, aiConnectInternalPath } from './route';

function opened(bodyVisible = true) {
  return {
    kind: 'organizer',
    eventId: 'event-1',
    keyId: 'key12345',
    exhibitorId: null,
    key: ORGANIZER_KEY,
    openedAt: new Date(),
    bodyVisible,
  };
}

function paramsFor(path: string[], token = TOKEN) {
  return { params: Promise.resolve({ key: token, path }) };
}

const fetchMock = vi.fn();

beforeEach(() => {
  mocks.openAiConnectLink.mockReset();
  mocks.openAiConnectLink.mockResolvedValue(opened());
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('aiConnectInternalPath', () => {
  it('主催者は続きのパスを内部APIへ組み立てる', () => {
    expect(
      aiConnectInternalPath({
        kind: 'organizer',
        eventId: 'event-1',
        path: ['setup-status'],
      }),
    ).toBe('/api/ai/v1/events/event-1/setup-status');
    expect(
      aiConnectInternalPath({
        kind: 'organizer',
        eventId: 'event-1',
        path: ['summary'],
      }),
    ).toBe('/api/ai/v1/events/event-1');
    expect(
      aiConnectInternalPath({
        kind: 'organizer',
        eventId: 'event-1',
        path: ['coupons', 'c1'],
      }),
    ).toBe('/api/ai/v1/events/event-1/coupons/c1');
  });

  it('出店者は /me 配下へ組み立てる', () => {
    expect(
      aiConnectInternalPath({ kind: 'exhibitor', eventId: 'e', path: ['me'] }),
    ).toBe('/api/ai/v1/me');
    expect(
      aiConnectInternalPath({
        kind: 'exhibitor',
        eventId: 'e',
        path: ['me', 'profile'],
      }),
    ).toBe('/api/ai/v1/me/profile');
    expect(
      aiConnectInternalPath({
        kind: 'exhibitor',
        eventId: 'e',
        path: ['profile'],
      }),
    ).toBe('/api/ai/v1/me/profile');
    // 主催者側と同じ最初の一手・まとめの名前でも叩ける
    expect(
      aiConnectInternalPath({
        kind: 'exhibitor',
        eventId: 'e',
        path: ['setup-status'],
      }),
    ).toBe('/api/ai/v1/me/setup-status');
    expect(
      aiConnectInternalPath({
        kind: 'exhibitor',
        eventId: 'e',
        path: ['summary'],
      }),
    ).toBe('/api/ai/v1/me');
    expect(
      aiConnectInternalPath({
        kind: 'exhibitor',
        eventId: 'e',
        path: ['me', 'summary'],
      }),
    ).toBe('/api/ai/v1/me');
  });

  it('遡行・空セグメントは弾く', () => {
    expect(
      aiConnectInternalPath({
        kind: 'organizer',
        eventId: 'e',
        path: ['..', 'secret'],
      }),
    ).toBeNull();
    expect(
      aiConnectInternalPath({ kind: 'organizer', eventId: 'e', path: [''] }),
    ).toBeNull();
    expect(
      aiConnectInternalPath({ kind: 'organizer', eventId: 'e', path: [] }),
    ).toBeNull();
  });
});

describe('GET /ai-connect/[key]/[...path]', () => {
  it('setup-status をキー付きで内部APIへ中継する（ヘッダー不要）', async () => {
    const res = await GET(
      new Request(`https://example.com/ai-connect/${TOKEN}/setup-status`),
      paramsFor(['setup-status']),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://example.com/api/ai/v1/events/event-1/setup-status',
    );
    expect((init.headers as Headers).get('x-ai-key')).toBe(ORGANIZER_KEY);
  });

  it('本文表示猶予を過ぎても中継は使える', async () => {
    mocks.openAiConnectLink.mockResolvedValue(opened(false));
    const res = await GET(
      new Request(`https://example.com/ai-connect/${TOKEN}/summary`),
      paramsFor(['summary']),
    );
    expect(res.status).toBe(200);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://example.com/api/ai/v1/events/event-1',
    );
  });

  it('内部ホストではループバックへ中継する', async () => {
    const res = await GET(
      new Request(`https://0.0.0.0:8080/ai-connect/${TOKEN}/setup-status`),
      paramsFor(['setup-status']),
    );
    expect(res.status).toBe(200);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'http://127.0.0.1:8080/api/ai/v1/events/event-1/setup-status',
    );
  });

  it('POST の本文とクエリも中継する', async () => {
    const res = await POST(
      new Request(`https://example.com/ai-connect/${TOKEN}/push?x=1`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 't' }),
      }),
      paramsFor(['push']),
    );
    expect(res.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://example.com/api/ai/v1/events/event-1/push?x=1');
    expect(init.method).toBe('POST');
    expect(new TextDecoder().decode(init.body as ArrayBuffer)).toContain(
      '"title":"t"',
    );
  });

  it('無効・失効は404で中継しない', async () => {
    mocks.openAiConnectLink.mockResolvedValue(null);
    const res = await GET(
      new Request(`https://example.com/ai-connect/${TOKEN}/setup-status`),
      paramsFor(['setup-status']),
    );
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('HEAD・プリフェッチでは404にせず、開いた時刻も記録しない', async () => {
    const head = await HEAD(
      new Request(`https://example.com/ai-connect/${TOKEN}/setup-status`, {
        method: 'HEAD',
      }),
      paramsFor(['setup-status']),
    );
    expect(head.status).toBe(200);
    const prefetch = await GET(
      new Request(`https://example.com/ai-connect/${TOKEN}/setup-status`, {
        headers: { 'sec-purpose': 'prefetch' },
      }),
      paramsFor(['setup-status']),
    );
    expect(prefetch.status).toBe(200);
    expect(mocks.openAiConnectLink).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
