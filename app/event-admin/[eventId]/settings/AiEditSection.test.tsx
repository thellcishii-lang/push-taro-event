// @vitest-environment jsdom
// app/event-admin/[eventId]/settings/AiEditSection.test.tsx
// AI連携URLは発行前には出さず（プレースホルダをコピーさせない）、
// 発行直後に1回限りトークン入りで出ること、注意書きが指定文の
// とおり出ること、コピーしたら表示が消えることの確認。
// あわせて、URLを開けないAIへ貼る実キー入りの接続メッセージも出て、
// URLをコピーしてもメッセージは予備として残ること。
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AiEditSection } from './AiEditSection';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.restoreAllMocks();
});

describe('AiEditSection（AI連携URL）', () => {
  it('発行前は出さず、発行後に連携URLと接続メッセージが出て、各コピーで消える', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const callApi = vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return {
          connectToken: 'ptl_token12345.secret-secret-secret',
          key: 'pta_key12345.secret-secret-secret',
        };
      }
      if (path.endsWith('/ai-edit-keys')) return { keys: [] };
      return { logs: [] };
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        <AiEditSection eventId="event-1" locale="ja" callApi={callApi} />,
      );
    });

    // 発行前: 連携URLも接続メッセージも出ない
    expect(container.textContent).not.toContain('AI連携URL（');
    expect(container.textContent).not.toContain('/ai-connect/');
    expect(container.textContent).not.toContain('接続メッセージ');

    const issueButton = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('AI連携URLを発行する'),
    );
    expect(issueButton).toBeTruthy();
    await act(async () => {
      issueButton?.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(container.textContent).toContain('AI連携URL（');
    expect(container.textContent).toContain(
      '/ai-connect/ptl_token12345.secret-secret-secret',
    );
    expect(container.textContent).toContain('連携するAIにこのURLをコピーして渡して下さい。連携用URLは1度だけ開けるリンクで、発行から24時間で期限切れになります。コピーしたら表示されなくなります。くれぐれも、他の人には渡さないで下さい。');
    // URLを開けないAIへの予備: 実キー入りの接続メッセージ
    expect(container.textContent).toContain('URLを開けないAIには');
    expect(container.textContent).toContain('接続メッセージ');
    expect(container.textContent).toContain('文章をすべてコピー');
    expect(container.textContent).toContain('/ai-edit-guide');
    expect(container.textContent).toContain('イベントID: event-1');
    expect(container.textContent).toContain('/api/ai/v1/events/event-1');
    expect(container.textContent).toContain(
      '/api/ai/v1/events/event-1/setup-status',
    );
    expect(container.textContent).toContain(
      'X-AI-Key: pta_key12345.secret-secret-secret',
    );
    expect(container.textContent).toContain('ガイド付きセットアップ');

    const copyUrlButton = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === '連携URLをコピー',
    );
    expect(copyUrlButton).toBeTruthy();
    await act(async () => {
      copyUrlButton?.click();
    });
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining(
        '/ai-connect/ptl_token12345.secret-secret-secret',
      ),
    );
    // URLはコピーしたら表示されなくなるが、接続メッセージは残る
    expect(container.textContent).not.toContain('/ai-connect/');
    expect(container.textContent).not.toContain('連携URLをコピー');
    expect(container.textContent).toContain('接続メッセージ');

    const copyMessageButton = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === '文章をすべてコピー',
    );
    expect(copyMessageButton).toBeTruthy();
    await act(async () => {
      copyMessageButton?.click();
    });
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining('X-AI-Key: pta_key12345.secret-secret-secret'),
    );
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining('/api/ai/v1/events/event-1/setup-status'),
    );
    // メッセージもコピーしたら消える
    expect(container.textContent).not.toContain('接続メッセージ');
    expect(container.textContent).not.toContain('X-AI-Key:');
  });
});
