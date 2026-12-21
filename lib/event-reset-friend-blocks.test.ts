// lib/event-reset-friend-blocks.test.ts
// ブロック関係（memberFriendBlocks）の消去範囲を守るテスト。
//
// EVENT の友達関係・来場者同士チャットはポータル側のトップレベル
// データで、イベントの日次リセット（full-daily）でも終了処理でも
// 消えない（イベントが終わってもポータルに会話が残るため）。
// ブロック関係も友達関係と全く同じ置き場所・同じ扱いにし、
// 日次で消えるのは消去された本人のイベント側データだけ、
// 相手側のブロックはそのまま残ることをここで固定する。
// イベント配下の来場者データ（購読・登録・取得・消込・チャット）が
// 消えることもあわせて確認する（消去自体が動いていることの裏付け）。
import { beforeEach, describe, expect, it, vi } from 'vitest';

type DocData = Record<string, unknown>;

const fake = vi.hoisted(() => {
  const store = new Map<string, Map<string, DocData>>();
  const colMap = (path: string) => {
    let col = store.get(path);
    if (!col) {
      col = new Map();
      store.set(path, col);
    }
    return col;
  };
  const splitDoc = (path: string) => {
    const idx = path.lastIndexOf('/');
    return { colPath: path.slice(0, idx), id: path.slice(idx + 1) };
  };
  const deleteDoc = (path: string) => {
    const { colPath, id } = splitDoc(path);
    colMap(colPath).delete(id);
  };
  function makeDocRef(path: string): unknown {
    const { colPath, id } = splitDoc(path);
    return {
      id,
      path,
      async get() {
        const data = colMap(colPath).get(id);
        return { exists: data !== undefined, id, data: () => data };
      },
      async delete() {
        deleteDoc(path);
      },
      collection(name: string) {
        return makeCollectionRef(`${path}/${name}`);
      },
    };
  }
  function makeCollectionRef(path: string): unknown {
    return {
      doc(id: string) {
        return makeDocRef(`${path}/${id}`);
      },
      limit(n: number) {
        return {
          get: async () => {
            const entries = [...colMap(path).entries()].slice(0, n);
            return {
              empty: entries.length === 0,
              size: entries.length,
              docs: entries.map(([id, data]) => ({
                id,
                ref: makeDocRef(`${path}/${id}`),
                data: () => data,
              })),
            };
          },
        };
      },
    };
  }
  const db = {
    collection: (path: string) => makeCollectionRef(path),
    batch() {
      const ops: Array<() => void> = [];
      return {
        delete: (ref: { path: string }) => ops.push(() => deleteDoc(ref.path)),
        commit: async () => ops.forEach((op) => op()),
      };
    },
  };
  return {
    db,
    clear: () => store.clear(),
    seed: (colPath: string, id: string, data: DocData = {}) => {
      colMap(colPath).set(id, { ...data });
    },
    count: (colPath: string) => colMap(colPath).size,
    get: (colPath: string, id: string) => colMap(colPath).get(id),
  };
});

vi.mock('./firebase-admin', () => ({
  db: fake.db,
  messaging: { unsubscribeFromTopic: async () => {} },
  authAdmin: {},
}));
vi.mock('./event-store', () => ({ updateEvent: vi.fn(async () => {}) }));
vi.mock('./portal-link', () => ({
  removeUnifiedPortalTiles: vi.fn(async () => {}),
}));
vi.mock('./organizers', () => ({
  findOrganizerByOwnerUid: vi.fn(async () => null),
}));
vi.mock('./event-billing', () => ({
  cancelEventSubscriptionsForFinalization: vi.fn(async () => ({
    canceledCount: 0,
    failedCount: 0,
    errors: [],
  })),
}));
vi.mock('./event-report', () => ({
  buildAndPersistFinalReport: vi.fn(async () => ({})),
  ensureReportBackup: vi.fn(async () => {}),
  snapshotDailyStats: vi.fn(async () => {}),
}));
vi.mock('./event-report-send', () => ({
  trySendFinalReportEmail: vi.fn(async () => {}),
}));
vi.mock('./portal-chat-archive', () => ({
  archivePortalLinkedEventChats: vi.fn(async () => ({
    archived: 0,
    exhausted: false,
  })),
}));

import { executeEventFinalization, executeEventReset } from './event-reset';
import type { EventConfig } from './event';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const PAIR = `${A}__${B}`;
const EVENT_ID = 'event-1';

function makeEvent(): EventConfig {
  return {
    id: EVENT_ID,
    ownerUid: 'owner-1',
    resetMode: 'full-daily',
    backupRetentionDays: 30,
  } as EventConfig;
}

function seedAll() {
  fake.seed(`events/${EVENT_ID}/subscribers`, A, { fcmToken: 'tok', lang: 'ja' });
  fake.seed(`events/${EVENT_ID}/members`, A);
  fake.seed(`events/${EVENT_ID}/claims`, 'claim-1');
  fake.seed(`events/${EVENT_ID}/redemptions`, 'redemption-1');
  fake.seed(`events/${EVENT_ID}/chatThreads`, 'thread-1');
  fake.seed(`events/${EVENT_ID}/openChatMessages`, 'msg-1');
  // ポータル側のトップレベルデータ（友達関係・ブロック・設定・会話）
  fake.seed('memberFriendships', PAIR, { memberIds: [A, B], status: 'accepted' });
  // 両者がブロックしている状態（消去で片側だけ落ちないことの確認用）
  fake.seed('memberFriendBlocks', PAIR, { memberIds: [A, B], blockedBy: [A, B] });
  fake.seed('memberFriendSettings', A, { acceptRequests: false });
  fake.seed('memberChatThreads', PAIR, { memberIds: [A, B] });
  // ポータル引き継ぎの別名（端末キー → 本人キー）も友達関係と同じ扱い
  fake.seed('memberUidAliases', B, { memberId: A, source: 'portal-handoff' });
}

function expectPortalFriendDataKept() {
  expect(fake.count('memberFriendships')).toBe(1);
  expect(fake.count('memberFriendBlocks')).toBe(1);
  expect(fake.count('memberFriendSettings')).toBe(1);
  expect(fake.count('memberChatThreads')).toBe(1);
  // 別名も日次リセット・終了処理を生き残る（端末キーの結び付けが要るため）
  expect(fake.count('memberUidAliases')).toBe(1);
  // 消去された本人の側だけがイベント側で消え、ブロックは
  // 両者の分がそのまま残る（相手のブロックも自分のブロックも）
  expect(fake.get('memberFriendBlocks', PAIR)).toEqual({
    memberIds: [A, B],
    blockedBy: [A, B],
  });
}

beforeEach(() => {
  fake.clear();
  seedAll();
});

describe('ブロック関係と日次消去', () => {
  it('full-daily の日次リセットは来場者データを消し、友達関係とブロックは残す', async () => {
    const result = await executeEventReset(
      makeEvent(),
      new Date('2026-12-19T05:00:00.000Z'),
    );
    expect(result.completed).toBe(true);
    // イベント配下の来場者データは消えている
    expect(fake.count(`events/${EVENT_ID}/subscribers`)).toBe(0);
    expect(fake.count(`events/${EVENT_ID}/members`)).toBe(0);
    expect(fake.count(`events/${EVENT_ID}/claims`)).toBe(0);
    expect(fake.count(`events/${EVENT_ID}/redemptions`)).toBe(0);
    expect(fake.count(`events/${EVENT_ID}/chatThreads`)).toBe(0);
    expect(fake.count(`events/${EVENT_ID}/openChatMessages`)).toBe(0);
    // 友達関係とブロックは同じ扱いで残る
    expectPortalFriendDataKept();
  });

  it('終了処理でも友達関係とブロックは残る（ポータルに会話が残るため）', async () => {
    const result = await executeEventFinalization(
      makeEvent(),
      new Date('2026-12-20T05:00:00.000Z'),
    );
    expect(result.completed).toBe(true);
    expect(fake.count(`events/${EVENT_ID}/members`)).toBe(0);
    expectPortalFriendDataKept();
  });
});
