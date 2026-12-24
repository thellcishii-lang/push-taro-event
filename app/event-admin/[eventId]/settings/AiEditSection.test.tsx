// @vitest-environment jsdom
// app/event-admin/[eventId]/settings/AiEditSection.test.tsx
// 接続URL・接続メッセージはキー発行前には出さず（プレースホルダを
// コピーさせない）、発行直後に実キー入りで出ることの確認。
// 主は接続URLの大きなコピーボタンで、接続メッセージは予備。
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

describe('AiEditSection（AIへの接続URL）', () => {
  it('発行前は接続URLを出さず、発行後に実キー入りで出る', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const callApi = vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return { key: 'pta_key12345.secret-secret-secret' };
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

    // 発行前: 接続URL・接続メッセージは出ない
    expect(container.textContent).not.toContain('AIへの接続URL');
    expect(container.textContent).not.toContain('/ai-connect/');

    const issueButton = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('キーを発行する'),
    );
    expect(issueButton).toBeTruthy();
    await act(async () => {
      issueButton?.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(container.textContent).toContain('AIへの接続URL');
    expect(container.textContent).toContain(
      '/ai-connect/pta_key12345.secret-secret-secret',
    );
    // 予備の接続メッセージも残る
    expect(container.textContent).toContain('URLを開けないAIには');
    expect(container.textContent).toContain(
      'X-AI-Key: pta_key12345.secret-secret-secret',
    );

    const copyUrlButton = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === '接続URLをコピー',
    );
    expect(copyUrlButton).toBeTruthy();
    await act(async () => {
      copyUrlButton?.click();
    });
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining(
        '/ai-connect/pta_key12345.secret-secret-secret',
      ),
    );
  });
});
