// @vitest-environment jsdom
// app/event-admin/[eventId]/settings/AiEditSection.test.tsx
// AI連携URLは発行前には出さず（プレースホルダをコピーさせない）、
// 発行直後に1回限りトークン入りで出ること、注意書きが指定文の
// とおり出ること、コピーしたら表示が消えることの確認。
// 渡し方は連携URLだけ（接続メッセージの予備表示は出ない）。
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
  it('発行前は連携URLを出さず、発行後にトークン入りで出て、コピーで消える', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const callApi = vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return { connectToken: 'ptl_token12345.secret-secret-secret' };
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

    // 発行前: 連携URLは出ない
    expect(container.textContent).not.toContain('AI連携URL（');
    expect(container.textContent).not.toContain('/ai-connect/');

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
    // 接続メッセージの予備表示は出ない（連携URLだけ）
    expect(container.textContent).not.toContain('URLを開けないAIには');
    expect(container.textContent).not.toContain('接続メッセージ');
    expect(container.textContent).not.toContain('文章をすべてコピー');
    expect(container.textContent).not.toContain('X-AI-Key:');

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
    // コピーしたら表示されなくなる
    expect(container.textContent).not.toContain('/ai-connect/');
    expect(container.textContent).not.toContain('連携URLをコピー');
  });
});
