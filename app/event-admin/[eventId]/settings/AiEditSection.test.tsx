// @vitest-environment jsdom
// app/event-admin/[eventId]/settings/AiEditSection.test.tsx
// AI連携URLは発行前には出さず（プレースホルダをコピーさせない）、
// 発行直後にトークン入りで出ること、注意書き（30分仕様）が指定文の
// とおり出ること、コピーしたら表示が消えることの確認。
// 画面に出すのは連携URLだけ（接続メッセージ・キーの表示は無い）。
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
  it('発行前は出さず、発行後に連携URLだけが出て、コピーで消える', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const callApi = vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return {
          connectToken: 'token12345secret',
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
      '/ai-connect/token12345secret',
    );
    expect(container.textContent).toContain('連携するAIにこのURLをコピーして渡して下さい。連携用URLは、最初に開いてから30分以内なら何度でも開けます。発行から24時間以内に開いて下さい。コピーしたら表示されなくなります。くれぐれも、他の人には渡さないで下さい。');
    // 接続メッセージ・キーは画面に出さない
    expect(container.textContent).not.toContain('接続メッセージ');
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
        '/ai-connect/token12345secret',
      ),
    );
    // URLはコピーしたら表示されなくなる
    expect(container.textContent).not.toContain('/ai-connect/');
    expect(container.textContent).not.toContain('連携URLをコピー');
  });
});
