// lib/ai-connect-link.test.ts
// AI連携URLの1回限り・24時間トークン:
// - 発行時はトークンハッシュと暗号化キーだけを保存する（平文なし）
// - 最初の開封だけ成功し、2回目は開けない（消費と同時に暗号化キーを消す）
// - 24時間を過ぎたら開けない
// - キーが失効していたら開けない（消費もしない）
// - キー入りURLの旧形（pta_ / pte_）はトークンとして通らない
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type DocData = Record<string, unknown>;

const store = vi.hoisted(() => new Map<string, DocData>());
let nextId = 0;

vi.mock('./firebase-admin', () => {
  const docRef = (path: string): any => ({
    id: path.split('/').pop() as string,
    path,
    collection: (name: string) => collectionRef(`${path}/${name}`),
    async set(data: DocData) {
      store.set(path, { ...data });
    },
    async get() {
      const data = store.get(path);
      return {
        exists: data !== undefined,
        data: () => data,
      };
    },
  });
  const collectionRef = (path: string) => ({
    doc: (id?: string) => docRef(`${path}/${id ?? `doc${++nextId}xxxxx`}`),
    collection: (name: string) => collectionRef(`${path}/${name}`),
  });
  return {
    db: {
      collection: (name: string) => collectionRef(name),
      // テスト用の単純なトランザクション（直列実行で原子性を模す）
      async runTransaction<T>(
        fn: (tx: {
          get: (ref: ReturnType<typeof docRef>) => Promise<{
            exists: boolean;
            data: () => DocData | undefined;
          }>;
          update: (ref: ReturnType<typeof docRef>, data: DocData) => void;
        }) => Promise<T>,
      ): Promise<T> {
        const updates: Array<[string, DocData]> = [];
        const result = await fn({
          get: (ref) => ref.get(),
          update: (ref, data) => updates.push([ref.path, data]),
        });
        for (const [path, data] of updates) {
          store.set(path, { ...(store.get(path) ?? {}), ...data });
        }
        return result;
      },
    },
  };
});

import {
  AI_CONNECT_LINK_TTL_MS,
  consumeAiConnectLink,
  createAiConnectLink,
  parseAiConnectToken,
} from './ai-connect-link';

const ORGANIZER_KEY = 'pta_key12345.secret-secret-secret';
const NOW = new Date('2026-12-24T03:00:00.000Z');

function seedOrganizerKey(revoked = false) {
  store.set('events/event-1/aiEditKeys/key12345', {
    hash: createHash('sha256')
      .update('secret-secret-secret')
      .digest('hex'),
    revokedAt: revoked ? new Date() : null,
  });
}

beforeEach(() => {
  store.clear();
  nextId = 0;
  seedOrganizerKey();
});

describe('createAiConnectLink / consumeAiConnectLink', () => {
  it('平文を保存せず、最初の開封だけキーと所属が返る', async () => {
    const { token, expiresAt } = await createAiConnectLink({
      kind: 'organizer',
      eventId: 'event-1',
      keyId: 'key12345',
      key: ORGANIZER_KEY,
      now: NOW,
    });
    expect(token).toMatch(/^ptl_/);
    expect(new Date(expiresAt).getTime() - NOW.getTime()).toBe(
      AI_CONNECT_LINK_TTL_MS,
    );
    const saved = [...store.entries()].find(([path]) =>
      path.startsWith('aiConnectLinks/'),
    );
    expect(saved).toBeTruthy();
    const serialized = JSON.stringify(saved?.[1]);
    expect(serialized).not.toContain(token);
    expect(serialized).not.toContain(ORGANIZER_KEY);
    expect(serialized).not.toContain('secret-secret-secret');

    const consumed = await consumeAiConnectLink(token, NOW);
    expect(consumed).toEqual({
      kind: 'organizer',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: null,
      key: ORGANIZER_KEY,
    });
    // 消費と同時に暗号化キーは消え、2回目は開けない
    expect(store.get(saved?.[0] as string)?.encryptedKey).toBeNull();
    expect(store.get(saved?.[0] as string)?.consumedAt).toBeTruthy();
    expect(await consumeAiConnectLink(token, NOW)).toBeNull();
  });

  it('24時間を過ぎたら開けない', async () => {
    const { token } = await createAiConnectLink({
      kind: 'organizer',
      eventId: 'event-1',
      keyId: 'key12345',
      key: ORGANIZER_KEY,
      now: NOW,
    });
    const justBefore = new Date(NOW.getTime() + AI_CONNECT_LINK_TTL_MS - 1);
    const atExpiry = new Date(NOW.getTime() + AI_CONNECT_LINK_TTL_MS);
    expect(await consumeAiConnectLink(token, atExpiry)).toBeNull();
    // 期限切れ判定では消費されない（境界の確認）
    expect(await consumeAiConnectLink(token, justBefore)).not.toBeNull();
  });

  it('キーが失効していたら開けず、消費もしない', async () => {
    const { token } = await createAiConnectLink({
      kind: 'organizer',
      eventId: 'event-1',
      keyId: 'key12345',
      key: ORGANIZER_KEY,
      now: NOW,
    });
    seedOrganizerKey(true);
    expect(await consumeAiConnectLink(token, NOW)).toBeNull();
    seedOrganizerKey(false);
    expect(await consumeAiConnectLink(token, NOW)).not.toBeNull();
  });

  it('出店者キーも同じ形で開封できる', async () => {
    const exhibitorKey = 'pte_event-1.key12345.secret-secret-secret';
    store.set('events/event-1/exhibitorAiKeys/key12345', {
      exhibitorId: 'shop-1',
      hash: createHash('sha256')
        .update('secret-secret-secret')
        .digest('hex'),
      revokedAt: null,
    });
    const { token } = await createAiConnectLink({
      kind: 'exhibitor',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: 'shop-1',
      key: exhibitorKey,
      now: NOW,
    });
    expect(await consumeAiConnectLink(token, NOW)).toEqual({
      kind: 'exhibitor',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: 'shop-1',
      key: exhibitorKey,
    });
    expect(await consumeAiConnectLink(token, NOW)).toBeNull();
  });

  it('トークンの形が違うもの・改変されたものは開けない', async () => {
    const { token } = await createAiConnectLink({
      kind: 'organizer',
      eventId: 'event-1',
      keyId: 'key12345',
      key: ORGANIZER_KEY,
      now: NOW,
    });
    expect(parseAiConnectToken(ORGANIZER_KEY)).toBeNull();
    expect(await consumeAiConnectLink(ORGANIZER_KEY, NOW)).toBeNull();
    expect(
      await consumeAiConnectLink('pte_event-1.key12345.secret-secret-secret', NOW),
    ).toBeNull();
    expect(await consumeAiConnectLink(`${token}x`, NOW)).toBeNull();
    // 改変の試行では消費されない
    expect(await consumeAiConnectLink(token, NOW)).not.toBeNull();
  });
});
