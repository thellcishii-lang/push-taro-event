// @vitest-environment jsdom
// components/ExhibitorAiKeySection.test.tsx
// 自分専用AIキーの発行エリア: 発行するとAI連携URLと実キー入りの
// 接続メッセージがその場で1回だけ出て、注意書きが指定文のとおり
// 出て、各コピーでその表示が消え（URLコピー後もメッセージは残り）、キー一覧に
// 反映されること、失効ボタンで失効APIが呼ばれることを守る。
import { describe, it, vi, beforeEach, expect } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

import ExhibitorAiKeySection from './ExhibitorAiKeySection';

interface KeyItem {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revoked: boolean;
}

let keys: KeyItem[] = [];
const calls: Array<{ path: string; method: string }> = [];

async function callApi(path: string, init?: RequestInit): Promise<unknown> {
  const method = init?.method ?? 'GET';
  calls.push({ path, method });
  if (path.endsWith('/exhibitor-ai-keys') && method === 'GET') {
    return { keys };
  }
  if (path.endsWith('/exhibitor-ai-keys') && method === 'POST') {
    const body = JSON.parse(String(init?.body ?? '{}')) as { label?: string };
    keys = [
      {
        id: 'key12345',
        label: body.label ?? '',
        createdAt: '2026-12-13T10:00:00.000Z',
        lastUsedAt: null,
        revokedAt: null,
        revoked: false,
      },
      ...keys,
    ];
    return {
      keyId: 'key12345',
      key: 'pte_event-1.key12345.secret-secret-secret',
      connectToken: 'ptl_token12345.secret-secret-secret',
    };
  }
  if (method === 'DELETE') {
    keys = keys.map((k) =>
      path.endsWith(k.id) ? { ...k, revoked: true, revokedAt: '2026-12-13T11:00:00.000Z' } : k,
    );
    return { ok: true };
  }
  throw new Error(`unexpected call: ${method} ${path}`);
}

async function renderSection(): Promise<{ container: HTMLElement; root: Root }> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <ExhibitorAiKeySection eventId="event-1" locale="ja" callApi={callApi} />,
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return { container, root };
}

beforeEach(() => {
  keys = [];
  calls.length = 0;
  document.body.innerHTML = '';
});

describe('ExhibitorAiKeySection', () => {
  it('キー未発行の案内と発行ボタンが出る', async () => {
    const { container, root } = await renderSection();
    expect(container.textContent).toContain('発行済みのキーはありません');
    expect(container.textContent).toContain('AI連携URLを発行する');
    await act(async () => root.unmount());
  });

  it('発行すると連携URLと接続メッセージが出て、各コピーで消え、一覧に有効なキーが並ぶ', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const { container, root } = await renderSection();
    const issueButton = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'AI連携URLを発行する',
    );
    expect(issueButton).toBeDefined();
    await act(async () => {
      issueButton!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(container.textContent).toContain(
      '/ai-connect/ptl_token12345.secret-secret-secret',
    );
    expect(container.textContent).toContain('連携URLをコピー');
    expect(container.textContent).toContain('連携するAIにこのURLをコピーして渡して下さい。連携用URLは1度だけ開けるリンクで、発行から24時間で期限切れになります。コピーしたら表示されなくなります。くれぐれも、他の人には渡さないで下さい。');
    // URLを開けないAIへの予備: 実キー入りの接続メッセージ
    expect(container.textContent).toContain('URLを開けないAIには');
    expect(container.textContent).toContain('接続メッセージ');
    expect(container.textContent).toContain('文章をすべてコピー');
    const messageArea = container.querySelector('textarea');
    expect(messageArea).not.toBeNull();
    expect(messageArea?.value).toContain('/api/ai/guide');
    expect(messageArea?.value).toContain('イベントID: event-1');
    expect(messageArea?.value).toContain('/api/ai/v1/me');
    expect(messageArea?.value).toContain(
      'X-AI-Key: pte_event-1.key12345.secret-secret-secret',
    );
    const copyUrlButton = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === '連携URLをコピー',
    );
    expect(copyUrlButton).toBeDefined();
    await act(async () => {
      copyUrlButton!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining(
        '/ai-connect/ptl_token12345.secret-secret-secret',
      ),
    );
    // URLはコピーしたら消えるが、接続メッセージは予備として残る
    expect(container.textContent).not.toContain('/ai-connect/');
    expect(container.textContent).not.toContain('連携URLをコピー');
    expect(container.textContent).toContain('接続メッセージ');
    const copyAllButton = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === '文章をすべてコピー',
    );
    expect(copyAllButton).toBeDefined();
    await act(async () => {
      copyAllButton!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining(
        'X-AI-Key: pte_event-1.key12345.secret-secret-secret',
      ),
    );
    expect(container.textContent).not.toContain('接続メッセージ');
    expect(container.querySelector('textarea')).toBeNull();
    expect(container.textContent).toContain('有効');
    expect(container.textContent).toContain('失効する');
    await act(async () => root.unmount());
  });

  it('失効ボタンで失効APIが呼ばれ、失効済み表示になる', async () => {
    keys = [
      {
        id: 'key12345',
        label: '自分のClaude',
        createdAt: '2026-12-13T10:00:00.000Z',
        lastUsedAt: null,
        revokedAt: null,
        revoked: false,
      },
    ];
    const { container, root } = await renderSection();
    const revokeButton = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === '失効する',
    );
    expect(revokeButton).toBeDefined();
    await act(async () => {
      revokeButton!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(calls).toContainEqual({
      path: '/api/events/event-1/exhibitor-ai-keys/key12345',
      method: 'DELETE',
    });
    expect(container.textContent).toContain('失効済み');
    await act(async () => root.unmount());
  });
});
