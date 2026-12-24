// app/ai-connect/[key]/route.test.ts
// AI連携URL（/ai-connect/{token}、1回限り・24時間）:
// - 有効な主催者トークンの最初の開封では、元の接続メッセージ
//   （buildAiEditConnectionMessage）そのものだけが返る（追加なし・
//   ガイド全文の貼り付けなし。2026-12-24 石井さん指定）
// - 有効な出店者トークンでは、出店者の接続メッセージそのものが返る
// - 取得形式（Accept: text/html 含む）によらず全員に同じ平文を返す
// - 開封済み・期限切れ・失効済み（消費で引けない）は理由を区別しない
//   404 で、提示された値やイベント情報を本文に漏らさない
// - HEAD とプリフェッチ・プレビューでは消費しない
// - キー入りURLの旧形（pta_ / pte_）は照合せず404
// - noindex / no-store / no-referrer 等のヘッダが付く
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  consumeAiConnectLink: vi.fn(),
}));

vi.mock('@/lib/ai-connect-link', () => ({
  consumeAiConnectLink: mocks.consumeAiConnectLink,
}));

import { GET, HEAD } from './route';
import { buildAiEditConnectionMessage } from '@/lib/event-ai-edit-guide';
import { buildExhibitorAiConnectionMessage } from '@/lib/exhibitor-ai-guide';

const TOKEN = 'ptl_token12345.secret-secret-secret';
const ORGANIZER_KEY = 'pta_key12345.secret-secret-secret';
const EXHIBITOR_KEY = 'pte_event-1.key12345.secret-secret-secret';

function requestFor(token: string, headers?: Record<string, string>) {
  return new Request(`https://example.com/ai-connect/${token}`, { headers });
}

function paramsFor(token: string) {
  return { params: Promise.resolve({ key: token }) };
}

beforeEach(() => {
  mocks.consumeAiConnectLink.mockReset();
  mocks.consumeAiConnectLink.mockResolvedValue(null);
});

describe('GET /ai-connect/[key]', () => {
  it('有効な主催者トークンの開封では接続メッセージそのものだけが返る', async () => {
    mocks.consumeAiConnectLink.mockResolvedValue({
      kind: 'organizer',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: null,
      key: ORGANIZER_KEY,
    });

    const res = await GET(requestFor(TOKEN), paramsFor(TOKEN));
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    // 本文は元の接続メッセージと完全一致（見出し等の追加なし）
    expect(body).toBe(
      buildAiEditConnectionMessage({
        origin: 'https://example.com',
        eventId: 'event-1',
        key: ORGANIZER_KEY,
      }),
    );
    expect(body).toContain('https://example.com/ai-edit-guide');
    expect(body).toContain('- イベントID: event-1');
    expect(body).toContain(
      '- APIのベースURL: https://example.com/api/ai/v1/events/event-1',
    );
    expect(body).toContain(
      'https://example.com/api/ai/v1/events/event-1/setup-status',
    );
    expect(body).toContain(`X-AI-Key: ${ORGANIZER_KEY}`);
    expect(body).toContain('ガイド付きセットアップ');
    // ガイド全文は貼らない
    expect(body).not.toContain('できること（エンドポイント）');
    expect(body).not.toContain('# Push-taro EVENT AI接続ページ');
    expect(mocks.consumeAiConnectLink).toHaveBeenCalledWith(TOKEN);
  });

  it('有効な出店者トークンの開封では出店者の接続メッセージそのものが返る', async () => {
    mocks.consumeAiConnectLink.mockResolvedValue({
      kind: 'exhibitor',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: 'shop-1',
      key: EXHIBITOR_KEY,
    });

    const res = await GET(requestFor(TOKEN), paramsFor(TOKEN));
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(body).toBe(
      buildExhibitorAiConnectionMessage({
        origin: 'https://example.com',
        eventId: 'event-1',
        key: EXHIBITOR_KEY,
      }),
    );
    expect(body).toContain('- イベントID: event-1');
    expect(body).toContain('https://example.com/api/ai/v1/me');
    expect(body).toContain(`X-AI-Key: ${EXHIBITOR_KEY}`);
    // ガイド全文は貼らず、主催者用ベースURL（イベントID入り）も出さない
    expect(body).not.toContain('出店者の自分専用キーで接続した AI へ');
    expect(body).not.toContain('/api/ai/v1/events/event-1');
  });

  it('HTMLを求める取得でも同じ接続メッセージの平文を返す（主催者）', async () => {
    mocks.consumeAiConnectLink.mockResolvedValue({
      kind: 'organizer',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: null,
      key: ORGANIZER_KEY,
    });
    const res = await GET(
      requestFor(TOKEN, {
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      }),
      paramsFor(TOKEN),
    );
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(body).toBe(
      buildAiEditConnectionMessage({
        origin: 'https://example.com',
        eventId: 'event-1',
        key: ORGANIZER_KEY,
      }),
    );
    expect(body).not.toContain('<pre>');
    expect(body).not.toContain('できること（エンドポイント）');
    expect(mocks.consumeAiConnectLink).toHaveBeenCalledTimes(1);
  });

  it('HTMLを求める取得でも同じ接続メッセージの平文を返す（出店者）', async () => {
    mocks.consumeAiConnectLink.mockResolvedValue({
      kind: 'exhibitor',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: 'shop-1',
      key: EXHIBITOR_KEY,
    });
    const res = await GET(
      requestFor(TOKEN, { accept: 'text/html' }),
      paramsFor(TOKEN),
    );
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(body).toBe(
      buildExhibitorAiConnectionMessage({
        origin: 'https://example.com',
        eventId: 'event-1',
        key: EXHIBITOR_KEY,
      }),
    );
    expect(body).not.toContain('<pre>');
    expect(body).not.toContain('/api/ai/v1/events/event-1');
  });

  it('HTMLを求めても404は同じ平文（形式で区別しない）', async () => {
    const res = await GET(
      requestFor(TOKEN, { accept: 'text/html' }),
      paramsFor(TOKEN),
    );
    const body = await res.text();
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(body).toContain('この連携URLは使えません');
    expect(body).not.toContain(TOKEN);
  });

  it('開封済み・期限切れ・失効済みは同じ404で、値や情報を漏らさない', async () => {
    const res = await GET(requestFor(TOKEN), paramsFor(TOKEN));
    const body = await res.text();

    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(body).toContain('この連携URLは使えません');
    expect(body).not.toContain(TOKEN);
    expect(body).not.toContain('X-AI-Key');
    expect(body).not.toContain('/api/ai/v1/events/');
  });

  it('HEAD では消費しない', async () => {
    const res = await HEAD();
    expect(res.status).toBe(404);
    expect(mocks.consumeAiConnectLink).not.toHaveBeenCalled();
  });

  it('プリフェッチ・プレビューでは消費しない', async () => {
    const headerSets: Array<Record<string, string>> = [
      { 'sec-purpose': 'prefetch;prerender' },
      { purpose: 'prefetch' },
      { 'x-purpose': 'preview' },
      { 'x-moz': 'prefetch' },
    ];
    for (const headers of headerSets) {
      const res = await GET(requestFor(TOKEN, headers), paramsFor(TOKEN));
      expect(res.status).toBe(404);
    }
    expect(mocks.consumeAiConnectLink).not.toHaveBeenCalled();
  });

  it('トークンの形から外れる値・キー入り旧形は照合せず404になる', async () => {
    for (const value of [
      'a b',
      ORGANIZER_KEY,
      EXHIBITOR_KEY,
      'ptc_key12345.secret-secret-secret',
      'x'.repeat(201),
    ]) {
      const res = await GET(
        requestFor(encodeURIComponent(value)),
        paramsFor(value),
      );
      expect(res.status).toBe(404);
    }
    expect(mocks.consumeAiConnectLink).not.toHaveBeenCalled();
  });

  it('開封で障害が起きても詳細やトークンを漏らさない', async () => {
    mocks.consumeAiConnectLink.mockRejectedValue(new Error('firestore down'));
    const res = await GET(requestFor(TOKEN), paramsFor(TOKEN));
    const body = await res.text();
    expect(res.status).toBe(503);
    expect(body).not.toContain(TOKEN);
    expect(body).not.toContain('firestore down');
  });
});
