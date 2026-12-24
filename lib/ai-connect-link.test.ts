// lib/ai-connect-link.test.ts
// AI連携URLのトークン（DX-taro と同じ入口）:
// - 発行時はトークンハッシュと暗号化キーだけを保存する（平文なし）
// - トークンはドットの無い1文字列。旧形式（ptl_…）も読み取り互換
// - 本文は最初に開いてから30分以内なら何度でも開ける。30分を過ぎても
//   ベースURL接続用に開ける（bodyVisible だけ false）
// - 発行から24時間以内に一度も開かなければ期限切れ。一度開けば
//   24時間を過ぎてもキーが失効するまで使える
// - キーが失効していたら開けない（開いた時刻も記録しない）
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
    async update(data: DocData) {
      store.set(path, { ...(store.get(path) ?? {}), ...data });
    },
  });
  const collectionRef = (path: string): any => ({
    doc: (id?: string) => docRef(`${path}/${id ?? `doc${++nextId}xxxxx`}`),
    collection: (name: string) => collectionRef(`${path}/${name}`),
    where: (field: string, _op: string, value: unknown) => ({
      async get() {
        const docs = [...store.entries()]
          .filter(
            ([p, data]) =>
              p.startsWith(`${path}/`) && data[field] === value,
          )
          .map(([p, data]) => ({ ref: docRef(p), data: () => data }));
        return { docs };
      },
    }),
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
  AI_CONNECT_PAGE_WINDOW_MS,
  aiConnectTokenHash,
  clearAiConnectLinksForKey,
  consumeAiConnectLink,
  createAiConnectLink,
  encryptAiConnectKey,
  openAiConnectLink,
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

describe('createAiConnectLink / openAiConnectLink', () => {
  it('平文を保存せず、ドットの無いトークンで何度でも開ける（30分以内は本文表示可）', async () => {
    const { token, expiresAt } = await createAiConnectLink({
      kind: 'organizer',
      eventId: 'event-1',
      keyId: 'key12345',
      key: ORGANIZER_KEY,
      now: NOW,
    });
    expect(token).not.toContain('.');
    expect(parseAiConnectToken(token)).not.toBeNull();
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

    const opened = await openAiConnectLink(token, NOW);
    expect(opened).toMatchObject({
      kind: 'organizer',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: null,
      key: ORGANIZER_KEY,
      bodyVisible: true,
    });
    expect(opened?.openedAt.getTime()).toBe(NOW.getTime());
    // 2回目も開ける（1回限りではない）。暗号文も消えない。
    const again = await openAiConnectLink(
      token,
      new Date(NOW.getTime() + AI_CONNECT_PAGE_WINDOW_MS - 1),
    );
    expect(again?.bodyVisible).toBe(true);
    expect(store.get(saved?.[0] as string)?.encryptedKey).toBeTruthy();
  });

  it('30分を過ぎると本文は出せないが、ベースURL接続用には開ける', async () => {
    const { token } = await createAiConnectLink({
      kind: 'organizer',
      eventId: 'event-1',
      keyId: 'key12345',
      key: ORGANIZER_KEY,
      now: NOW,
    });
    await openAiConnectLink(token, NOW);
    const after = await openAiConnectLink(
      token,
      new Date(NOW.getTime() + AI_CONNECT_PAGE_WINDOW_MS),
    );
    expect(after?.key).toBe(ORGANIZER_KEY);
    expect(after?.bodyVisible).toBe(false);
    // 一度開けば24時間を過ぎても失効まで使える
    const later = await openAiConnectLink(
      token,
      new Date(NOW.getTime() + AI_CONNECT_LINK_TTL_MS + 60_000),
    );
    expect(later?.key).toBe(ORGANIZER_KEY);
    expect(later?.bodyVisible).toBe(false);
  });

  it('発行から24時間以内に一度も開かなければ期限切れ', async () => {
    const { token } = await createAiConnectLink({
      kind: 'organizer',
      eventId: 'event-1',
      keyId: 'key12345',
      key: ORGANIZER_KEY,
      now: NOW,
    });
    const justBefore = new Date(NOW.getTime() + AI_CONNECT_LINK_TTL_MS - 1);
    const atExpiry = new Date(NOW.getTime() + AI_CONNECT_LINK_TTL_MS);
    expect(await openAiConnectLink(token, atExpiry)).toBeNull();
    expect(await openAiConnectLink(token, justBefore)).not.toBeNull();
  });

  it('キーが失効していたら開けず、開いた時刻も記録しない', async () => {
    const { token } = await createAiConnectLink({
      kind: 'organizer',
      eventId: 'event-1',
      keyId: 'key12345',
      key: ORGANIZER_KEY,
      now: NOW,
    });
    seedOrganizerKey(true);
    expect(await openAiConnectLink(token, NOW)).toBeNull();
    seedOrganizerKey(false);
    const opened = await openAiConnectLink(token, NOW);
    expect(opened?.openedAt.getTime()).toBe(NOW.getTime());
    // 失効で暗号文を消すと以後開けない
    await clearAiConnectLinksForKey('key12345');
    expect(await openAiConnectLink(token, NOW)).toBeNull();
  });

  it('旧形式（ptl_ドット区切り）の発行済みURLも読み取れる', async () => {
    const oldToken = 'ptl_token12345.secret-secret-secret-secret';
    store.set('aiConnectLinks/token12345', {
      kind: 'organizer',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: null,
      tokenHash: aiConnectTokenHash(oldToken),
      encryptedKey: encryptAiConnectKey(oldToken, ORGANIZER_KEY),
      expiresAt: new Date(NOW.getTime() + AI_CONNECT_LINK_TTL_MS),
      consumedAt: null,
    });
    expect(parseAiConnectToken(oldToken)).toEqual({
      tokenId: 'token12345',
      secret: 'secret-secret-secret-secret',
    });
    const opened = await consumeAiConnectLink(oldToken, NOW);
    expect(opened?.key).toBe(ORGANIZER_KEY);
    expect(opened?.bodyVisible).toBe(true);
  });

  it('出店者キーも同じ形で開ける', async () => {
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
    expect(token).not.toContain('.');
    expect(await openAiConnectLink(token, NOW)).toMatchObject({
      kind: 'exhibitor',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: 'shop-1',
      key: exhibitorKey,
      bodyVisible: true,
    });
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
    expect(await openAiConnectLink(ORGANIZER_KEY, NOW)).toBeNull();
    expect(
      await openAiConnectLink('pte_event-1.key12345.secret-secret-secret', NOW),
    ).toBeNull();
    expect(await openAiConnectLink(`${token}x`, NOW)).toBeNull();
    expect(await openAiConnectLink(token, NOW)).not.toBeNull();
  });
});
