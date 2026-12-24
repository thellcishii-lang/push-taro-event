// lib/event-ai-edit-guide.test.ts
// 主催者のAI編集ガイドと接続メッセージ:
// - 全エンドポイントと確認カードの規則が入る
// - 人間専用（契約・支払い・Stripe設定）を明記する
// - 出店者の自分専用キーへの案内章を含む
// - 接続メッセージにはガイドURL・イベントID・キーが差し込まれる
import { describe, expect, it } from 'vitest';
import {
  aiEditEndpoints,
  buildAiConnectUrl,
  buildAiEditConnectionMessage,
  buildAiEditGuide,
  wrapAiConnectPageHtml,
} from './event-ai-edit-guide';

describe('aiEditEndpoints', () => {
  it('origin の末尾スラッシュを落とし、実イベントIDはURLエンコードする', () => {
    const ep = aiEditEndpoints('https://example.com/', 'event 1');
    expect(ep.summary).toBe(
      'https://example.com/api/ai/v1/events/event%201',
    );
    expect(ep.eventSettings).toBe(
      'https://example.com/api/ai/v1/events/event%201/event-settings',
    );
    expect(ep.shopBillingCancel).toBe(
      'https://example.com/api/ai/v1/events/event%201/shop-billings/{exhibitorId}/cancel',
    );
  });

  it('ガイド用の {eventId} プレースホルダはそのまま残す', () => {
    const ep = aiEditEndpoints('https://example.com', '{eventId}');
    expect(ep.summary).toBe(
      'https://example.com/api/ai/v1/events/{eventId}',
    );
  });
});

describe('buildAiEditGuide', () => {
  const guide = buildAiEditGuide('https://example.com/');

  it('全エンドポイントを含む', () => {
    const base = 'https://example.com/api/ai/v1/events/{eventId}';
    for (const path of [
      `GET ${base}`,
      `GET / PUT ${base}/event-settings`,
      `GET / PUT ${base}/visitor-settings`,
      `GET / PUT ${base}/chat-settings`,
      `POST ${base}/images`,
      `GET / POST ${base}/push`,
      `POST ${base}/push/send`,
      `DELETE ${base}/push/{campaignId}`,
      `GET / POST ${base}/exhibitors`,
      `GET / PATCH / DELETE ${base}/exhibitors/{exhibitorId}`,
      `GET / POST ${base}/coupons`,
      `PUT / DELETE ${base}/coupons/{couponId}`,
      `GET ${base}/shop-billings`,
      `POST ${base}/shop-billings/{exhibitorId}`,
      `POST ${base}/shop-billings/{exhibitorId}/cancel`,
      `GET ${base}/chat/threads`,
      `GET ${base}/chat/threads/{threadId}`,
      `POST ${base}/chat/threads/{threadId}/reply`,
    ]) {
      expect(guide).toContain(path);
    }
  });

  it('ガイド付きセットアップの章があり、画像の受け渡しまで書かれている', () => {
    const endpoints = aiEditEndpoints('https://example.com/', 'evt-1');
    expect(endpoints.setupStatus).toBe(
      'https://example.com/api/ai/v1/events/evt-1/setup-status',
    );
    expect(guide).toContain('はじめの進め方（ガイド付きセットアップ）');
    expect(guide).toContain('/setup-status');
    expect(guide).toContain('質問に答えること');
    expect(guide).toContain('画像を渡すこと');
    expect(guide).toContain('このチャットに送ってください');
    expect(guide).toContain('残りは');
    expect(guide).toContain('コンシェルジュ');
    expect(guide).toContain('この案でどうですか');
    expect(guide).toContain('来場者画面づくりも同じ進め方');
    const message = buildAiEditConnectionMessage({
      origin: 'https://example.com',
      eventId: 'evt-1',
      key: 'k',
    });
    expect(message).toContain('/setup-status');
    expect(message).toContain('ガイド付きセットアップ');
  });

  it('キー分離と確認カードの規則を含む', () => {
    expect(guide).toContain('X-AI-Key');
    expect(guide).toContain('pta_');
    expect(guide).toContain('ptc_');
    expect(guide).toContain('pte_');
    expect(guide).toContain('confirmed: true');
    expect(guide).toContain('confirmationRequired: true');
    expect(guide).toContain('409');
    expect(guide).toContain('429');
  });

  it('人間専用の操作とEVENT固有の制約を明記する', () => {
    expect(guide).toContain('契約・オプションの申込・変更・解約・支払い');
    expect(guide).toContain('Stripe のキー登録・接続は');
    expect(guide).toContain('購読者上限とクーポン上限は契約枠');
    expect(guide).toContain('終了（ended）への変更はできません');
    expect(guide).toContain('EVENT のクーポンは作成したその場で来場者に公開されます');
    expect(guide).toContain('billing_option_required');
  });

  it('表示名の提案作法と出店者の自分専用キー案内を含む', () => {
    expect(guide).toContain('表示名を変更しますか');
    expect(guide).toContain('同意なしに勝手に変えないでください');
    expect(guide).toContain('出店者の自分専用キーについて');
    expect(guide).toContain('https://example.com/api/ai/guide');
  });
});

describe('buildAiEditConnectionMessage', () => {
  it('ガイドURL・イベントID・ベースURL・setup-status・実キーを明示する', () => {
    const message = buildAiEditConnectionMessage({
      origin: 'https://example.com/',
      eventId: 'event-1',
      key: 'pta_key12345.secret-secret-secret',
    });
    expect(message).toContain('https://example.com/ai-edit-guide');
    expect(message).toContain('- イベントID: event-1');
    expect(message).toContain(
      '- APIのベースURL: https://example.com/api/ai/v1/events/event-1',
    );
    expect(message).toContain(
      '- セットアップ状況（最初に取得するURL）: https://example.com/api/ai/v1/events/event-1/setup-status',
    );
    expect(message).toContain('X-AI-Key: pta_key12345.secret-secret-secret');
    expect(message).toContain('ガイド付きセットアップ');
  });

  it('キー無しではプレースホルダになる', () => {
    const message = buildAiEditConnectionMessage({
      origin: 'https://example.com',
      eventId: 'event-1',
      key: null,
    });
    expect(message).toContain('＜管理画面で発行したキー＞');
  });
});

describe('buildAiConnectUrl / 連携URL本文（DX形）', () => {
  it('接続URLは {origin}/ai-connect/{token} 形', () => {
    expect(buildAiConnectUrl('https://example.com/', 'token123')).toBe(
      'https://example.com/ai-connect/token123',
    );
  });

  it('ガイドの接続方法は連携URL形式とヘッダー形式の2形式', () => {
    const guide = buildAiEditGuide('https://example.com');
    expect(guide).toContain('連携URL形式（基本）');
    expect(guide).toContain('認証ヘッダーは不要です（URL自体が鍵です）');
    expect(guide).toContain('ヘッダー形式');
    expect(guide).toContain('最初に開いてから30分以内なら何度でも開けます');
    expect(guide).toContain('連携URL + `/summary`');
  });

  it('連携URL本文は接続・現在の状態が頭で、ベースURLは連携URL自体', () => {
    const connectUrl = 'https://example.com/ai-connect/token123';
    const page = buildAiEditConnectionMessage({
      origin: 'https://example.com/',
      eventId: 'event-1',
      key: 'pta_key12345.secret-secret-secret',
      connectUrl,
      currentState: ['イベント「テスト」', '次に進める項目: 出店者の登録'],
    });
    expect(page.startsWith('接続できています。')).toBe(true);
    expect(page).toContain('現在の状態:');
    expect(page).toContain('- イベント「テスト」');
    expect(page).toContain('https://example.com/ai-edit-guide');
    expect(page).toContain(`- APIベースURL: ${connectUrl}`);
    expect(page).toContain(`GET ${connectUrl}/setup-status`);
    expect(page).toContain(`${connectUrl}/summary`);
    expect(page).toContain(
      'APIベースURL https://example.com/api/ai/v1/events/event-1 に認証ヘッダー X-AI-Key: pta_key12345.secret-secret-secret',
    );
    expect(page).toContain('最初に開いてから30分以内なら何度でも開けます');
  });

  it('HTML包みは本文をそのまま <pre> に入れる', () => {
    const html = wrapAiConnectPageHtml('a<b>&c');
    expect(html).toContain('<pre>a&lt;b&gt;&amp;c</pre>');
    expect(html).toContain('noindex, nofollow');
  });
});
