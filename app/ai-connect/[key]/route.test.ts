// app/ai-connect/[key]/route.test.ts
// AI連携URL（/ai-connect/{token}、DX-taro と同じ入口）:
// - 本文の頭に「接続できています」＋現在の状態、続いてガイドURL、
//   APIベースURL＝連携URL自体、ヘッダー形式の代替が入る
// - 本文表示猶予（30分）を過ぎたらキー入り本文は出さないが、
//   ベースURLと最初の一手・ガイドURLは伝える
// - 内部ホスト（0.0.0.0:8080）で開かれても本文URLは公開 origin になる
// - 無効・期限切れ・失効済みは理由を区別しない404
// - HEAD とプリフェッチでは404にせず、開いた時刻も記録しない
// - HTMLを求める取得には同じ本文を <pre> で包んで返す
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const TOKEN = Buffer.from(
  JSON.stringify(['token12345', 'secret-secret-secret-secret']),
  'utf8',
).toString('base64url');
const ORGANIZER_KEY = 'pta_key12345.secret-secret-secret';
const EXHIBITOR_KEY = 'pte_event-1.key12345.secret-secret-secret';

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

import { GET, HEAD } from './route';
import { APP_ORIGIN } from '@/lib/app-origin';

function requestFor(
  token: string,
  headers?: Record<string, string>,
  origin = 'https://example.com',
) {
  return new Request(`${origin}/ai-connect/${token}`, { headers });
}

function paramsFor(token: string) {
  return { params: Promise.resolve({ key: token }) };
}

function openedOrganizer(bodyVisible = true) {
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

beforeEach(() => {
  mocks.openAiConnectLink.mockReset();
  mocks.openAiConnectLink.mockResolvedValue(null);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (String(url).includes('/me/setup-status')) {
        return Response.json({
          event: { name: 'テストイベント' },
          exhibitor: { name: 'テスト商店' },
          summary: 'セットアップは必須3項目中1項目まで進んでいます。',
          next: { label: 'アイコン画像' },
        });
      }
      if (String(url).includes('/setup-status')) {
        return Response.json({
          event: { name: 'テストイベント', status: 'draft' },
          summary: 'セットアップは必須5項目中2項目まで進んでいます。',
          next: { label: '出店者の登録' },
        });
      }
      return Response.json({
        event: { name: 'テストイベント' },
        exhibitor: { name: 'テスト商店' },
      });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GET /ai-connect/[key]', () => {
  it('主催者: 本文頭に接続・現在の状態、ベースURLは連携URL自体', async () => {
    mocks.openAiConnectLink.mockResolvedValue(openedOrganizer());
    const res = await GET(requestFor(TOKEN), paramsFor(TOKEN));
    const body = await res.text();
    const connectUrl = `https://example.com/ai-connect/${TOKEN}`;
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(body.startsWith('接続できています。')).toBe(true);
    expect(body).toContain('現在の状態:');
    expect(body).toContain('イベント「テストイベント」');
    expect(body).toContain('次に進める項目: 出店者の登録');
    expect(body).toContain('https://example.com/ai-edit-guide');
    expect(body).toContain(`- APIベースURL: ${connectUrl}`);
    expect(body).toContain(`GET ${connectUrl}/setup-status`);
    expect(body).toContain(`${connectUrl}/summary`);
    // ヘッダー形式の代替
    expect(body).toContain(
      `APIベースURL https://example.com/api/ai/v1/events/event-1 に認証ヘッダー X-AI-Key: ${ORGANIZER_KEY}`,
    );
    expect(body).toContain('最初に開いてから30分以内なら何度でも開けます');
    expect(mocks.openAiConnectLink).toHaveBeenCalledWith(TOKEN);
  });

  it('出店者: 本文頭に所属とセットアップ状況、最初の一手は /setup-status、ガイドは自分専用', async () => {
    mocks.openAiConnectLink.mockResolvedValue({
      kind: 'exhibitor',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: 'shop-1',
      key: EXHIBITOR_KEY,
      openedAt: new Date(),
      bodyVisible: true,
    });
    const res = await GET(requestFor(TOKEN), paramsFor(TOKEN));
    const body = await res.text();
    const connectUrl = `https://example.com/ai-connect/${TOKEN}`;
    expect(res.status).toBe(200);
    expect(body.startsWith('接続できています。')).toBe(true);
    expect(body).toContain('出店者「テスト商店」として接続しています');
    expect(body).toContain('必須3項目中1項目');
    expect(body).toContain('次に進める項目: アイコン画像');
    expect(body).toContain('https://example.com/api/ai/guide');
    expect(body).toContain(`- APIベースURL: ${connectUrl}`);
    expect(body).toContain(`GET ${connectUrl}/setup-status`);
    expect(body).toContain(`${connectUrl}/summary`);
    expect(body).toContain(
      `https://example.com/api/ai/v1/me に認証ヘッダー X-AI-Key: ${EXHIBITOR_KEY}`,
    );
    expect(body).not.toContain('/api/ai/v1/events/event-1');
  });

  it('30分を過ぎたらキー入り本文は出さず、ベースURLと最初の一手だけ伝える', async () => {
    mocks.openAiConnectLink.mockResolvedValue(openedOrganizer(false));
    const res = await GET(requestFor(TOKEN), paramsFor(TOKEN));
    const body = await res.text();
    const connectUrl = `https://example.com/ai-connect/${TOKEN}`;
    expect(res.status).toBe(200);
    expect(body.startsWith('接続できています。')).toBe(true);
    expect(body).toContain('現在の状態:');
    expect(body).toContain('本文は表示されません');
    expect(body).toContain(`APIベースURLはこのURLそのものです: ${connectUrl}`);
    expect(body).toContain(`GET ${connectUrl}/setup-status`);
    expect(body).toContain('https://example.com/ai-edit-guide');
    expect(body).not.toContain(ORGANIZER_KEY);
  });

  it('内部ホストで開かれても本文URLは公開 origin、内部取得はループバック', async () => {
    mocks.openAiConnectLink.mockResolvedValue(openedOrganizer());
    const res = await GET(
      requestFor(TOKEN, undefined, 'https://0.0.0.0:8080'),
      paramsFor(TOKEN),
    );
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(body).not.toContain('0.0.0.0');
    expect(body).toContain(`- APIベースURL: ${APP_ORIGIN}/ai-connect/${TOKEN}`);
    const fetchMock = vi.mocked(fetch);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      'http://127.0.0.1:8080/api/ai/v1/events/event-1/setup-status',
    );
  });

  it('HTMLを求める取得には同じ本文を <pre> で包んで返す', async () => {
    mocks.openAiConnectLink.mockResolvedValue(openedOrganizer());
    const res = await GET(
      requestFor(TOKEN, { accept: 'text/html' }),
      paramsFor(TOKEN),
    );
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(body).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(body).toContain('接続できています。');
    expect(body).toContain(`- APIベースURL: https://example.com/ai-connect/${TOKEN}`);
  });

  it('無効・期限切れ・失効済みは同じ404で、値や情報を漏らさない', async () => {
    const res = await GET(requestFor(TOKEN), paramsFor(TOKEN));
    const body = await res.text();
    expect(res.status).toBe(404);
    expect(body).toContain('この連携URLは使えません');
    expect(body).not.toContain(TOKEN);
    expect(body).not.toContain('X-AI-Key');
  });

  it('HEAD では404にせず、開いた時刻も記録しない', async () => {
    const res = await HEAD(requestFor(TOKEN), paramsFor(TOKEN));
    expect(res.status).toBe(200);
    expect(mocks.openAiConnectLink).not.toHaveBeenCalled();
  });

  it('プリフェッチでは404にせず、開いた時刻も記録しない', async () => {
    const headerSets: Array<Record<string, string>> = [
      { 'sec-purpose': 'prefetch;prerender' },
      { purpose: 'prefetch' },
      { 'x-purpose': 'preview' },
      { 'x-moz': 'prefetch' },
    ];
    for (const headers of headerSets) {
      const res = await GET(requestFor(TOKEN, headers), paramsFor(TOKEN));
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('');
    }
    expect(mocks.openAiConnectLink).not.toHaveBeenCalled();
  });

  it('トークンの形から外れる値は照合せず404になる', async () => {
    for (const value of ['a b', ORGANIZER_KEY, EXHIBITOR_KEY, 'x']) {
      const res = await GET(
        requestFor(encodeURIComponent(value)),
        paramsFor(value),
      );
      expect(res.status).toBe(404);
    }
    expect(mocks.openAiConnectLink).not.toHaveBeenCalled();
  });

  it('障害が起きても詳細やトークンを漏らさない', async () => {
    mocks.openAiConnectLink.mockRejectedValue(new Error('firestore down'));
    const res = await GET(requestFor(TOKEN), paramsFor(TOKEN));
    const body = await res.text();
    expect(res.status).toBe(503);
    expect(body).not.toContain(TOKEN);
    expect(body).not.toContain('firestore down');
  });
});
