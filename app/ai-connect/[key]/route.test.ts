// app/ai-connect/[key]/route.test.ts
// AI連携URL（/ai-connect/{token}、1回限り・24時間）:
// - 有効な主催者トークンの最初の開封では、説明・実イベントID入りの
//   ベースURL・キーが入ったページが返る（{eventId} は実IDに置換済み）
// - 有効な出店者トークンでは、自分専用の接続ページが返る
// - 開封済み・期限切れ・失効済み（消費で引けない）は理由を区別しない
//   404 で、提示された値やイベント情報を本文に漏らさない
// - HTMLを求める取得にはガイド全文なしの軽いHTMLを返す（消費は1回だけ）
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
  it('有効な主催者トークンの開封では接続ページ全文が返る', async () => {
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
    expect(body).toContain(
      '- APIのベースURL: https://example.com/api/ai/v1/events/event-1',
    );
    expect(body).toContain(`X-AI-Key: ${ORGANIZER_KEY}`);
    expect(body).toContain(
      'ベースURLには私のイベントIDが入っています。ガイド中の {eventId} はこのベースURLのイベントID部分です（下のガイドでは既に実IDに置き換え済みです）。イベントIDやURLを推測したり組み立て直したりせず、このベースURLをそのまま使ってください。',
    );
    expect(body).toContain(
      'https://example.com/api/ai/v1/events/event-1/setup-status',
    );
    expect(body).toContain('はじめの進め方（ガイド付きセットアップ）');
    // ガイド中の {eventId} は実IDに置き換え済み（冒頭の説明文を除く）
    expect(body).not.toContain('/api/ai/v1/events/{eventId}');
    expect(mocks.consumeAiConnectLink).toHaveBeenCalledWith(TOKEN);
  });

  it('有効な出店者トークンの開封では自分専用の接続ページが返る', async () => {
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
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(body).toContain('https://example.com/api/ai/v1/me');
    expect(body).toContain(`X-AI-Key: ${EXHIBITOR_KEY}`);
    expect(body).toContain('出店者の自分専用キーで接続した AI へ');
    // 主催者用ベースURL（イベントID入り）は出さない
    expect(body).not.toContain('/api/ai/v1/events/event-1');
  });

  it('HTMLを求める取得には軽いHTML（接続情報のみ）を返す', async () => {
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
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(body).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(body).toContain('- イベントID: event-1');
    expect(body).toContain(
      '- APIのベースURL: https://example.com/api/ai/v1/events/event-1',
    );
    expect(body).toContain(
      'https://example.com/api/ai/v1/events/event-1/setup-status',
    );
    expect(body).toContain(`X-AI-Key: ${ORGANIZER_KEY}`);
    expect(body).toContain('https://example.com/ai-edit-guide');
    // ガイド全文は載せない（軽くする）
    expect(body).not.toContain('できること（エンドポイント）');
    expect(mocks.consumeAiConnectLink).toHaveBeenCalledTimes(1);
  });

  it('出店者トークンでもHTML取得には軽いHTMLを返す', async () => {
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
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(body).toContain('- イベントID: event-1');
    expect(body).toContain('https://example.com/api/ai/v1/me');
    expect(body).toContain(`X-AI-Key: ${EXHIBITOR_KEY}`);
    expect(body).not.toContain('LP風ページのスロット');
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
