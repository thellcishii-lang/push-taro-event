// lib/exhibitor-ai-guide.test.ts
// 自分専用AIキー向けガイドと接続メッセージの組み立て。
// ガイドには全エンドポイントと確認カードの規則が入り、接続
// メッセージにはガイドURLとキーが1回だけ差し込まれることを守る。
import { describe, expect, it } from 'vitest';
import {
  buildExhibitorAiConnectPage,
  buildExhibitorAiConnectSummary,
  buildExhibitorAiConnectionMessage,
  buildExhibitorAiGuide,
} from './exhibitor-ai-guide';

describe('buildExhibitorAiGuide', () => {
  it('全エンドポイントと確認カードの規則を含む', () => {
    const guide = buildExhibitorAiGuide('https://example.com/');
    expect(guide).toContain('GET https://example.com/api/ai/v1/me');
    expect(guide).toContain('POST https://example.com/api/ai/v1/me/images');
    expect(guide).toContain('PATCH https://example.com/api/ai/v1/me/profile');
    expect(guide).toContain('POST https://example.com/api/ai/v1/me/coupons');
    expect(guide).toContain(
      'DELETE https://example.com/api/ai/v1/me/coupons/{couponId}',
    );
    expect(guide).toContain('confirmed: true');
    expect(guide).toContain('409');
    expect(guide).toContain('X-AI-Key');
    // 主催者向けの案内（自分専用キーの章として）も含む
    expect(guide).toContain('主催者へ');
  });
});

describe('buildExhibitorAiConnectionMessage', () => {
  it('ガイドURL・イベントID・ベースURL・実キーを明示する', () => {
    const message = buildExhibitorAiConnectionMessage({
      origin: 'https://example.com/',
      eventId: 'event-1',
      key: 'pte_event-1.key12345.secret-secret-secret',
    });
    expect(message).toContain('https://example.com/api/ai/guide');
    expect(message).toContain('- イベントID: event-1');
    expect(message).toContain(
      '- APIのベースURL（最初のアクセス先）: https://example.com/api/ai/v1/me',
    );
    expect(message).toContain(
      'X-AI-Key: pte_event-1.key12345.secret-secret-secret',
    );
    expect(message).toContain('編集の進め方（基本形）');
  });

  it('キー無しではプレースホルダになる', () => {
    const message = buildExhibitorAiConnectionMessage({
      origin: 'https://example.com',
      key: null,
    });
    expect(message).toContain('＜自分の画面で発行したキー＞');
  });
});

describe('buildExhibitorAiConnectPage', () => {
  it('発見入口・キー・ガイド全文が入り、主催者用ベースURLは出ない', () => {
    const page = buildExhibitorAiConnectPage({
      origin: 'https://example.com/',
      key: 'pte_event-1.key12345.secret-secret-secret',
    });
    expect(page).toContain('https://example.com/api/ai/v1/me');
    expect(page).toContain(
      'X-AI-Key: pte_event-1.key12345.secret-secret-secret',
    );
    expect(page).toContain('https://example.com/api/ai/guide');
    expect(page).toContain('出店者の自分専用キーで接続した AI へ');
    expect(page).not.toContain('/api/ai/v1/events/');
  });

  it('軽い要約には接続情報とガイドURLだけ入り、ガイド全文は入らない', () => {
    const summary = buildExhibitorAiConnectSummary({
      origin: 'https://example.com/',
      eventId: 'event-1',
      key: 'pte_event-1.key12345.secret-secret-secret',
    });
    expect(summary).toContain('- イベントID: event-1');
    expect(summary).toContain('https://example.com/api/ai/v1/me');
    expect(summary).toContain(
      'X-AI-Key: pte_event-1.key12345.secret-secret-secret',
    );
    expect(summary).toContain('https://example.com/api/ai/guide');
    expect(summary).not.toContain('LP風ページのスロット');
    expect(summary).not.toContain('/api/ai/v1/events/');
    expect(summary.length).toBeLessThan(3000);
  });
});
