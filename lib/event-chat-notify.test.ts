// lib/event-chat-notify.test.ts
// チャット返信プッシュの全トークン送信・無効トークン整理・
// 通知オフ（ミュート）判定の検証（インメモリ Firestore フェイク）。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => {
  const store = new Map<string, Record<string, any>>();
  function makeDocRef(path: string): any {
    return {
      id: path.split('/').pop(),
      get: async () => ({
        exists: store.has(path),
        data: () => store.get(path),
      }),
      update: async (data: Record<string, any>) => {
        store.set(path, { ...(store.get(path) || {}), ...data });
      },
      collection: (name: string) => ({
        doc: (id: string) => makeDocRef(`${path}/${name}/${id}`),
      }),
    };
  }
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => makeDocRef(`${name}/${id}`),
    }),
  };
  const messaging = { send: vi.fn(async (_msg: any) => 'msg-id') };
  return { store, db, messaging };
});

const portalMocks = vi.hoisted(() => ({
  isPortalEventMuted: vi.fn(async () => false),
}));

vi.mock('@/lib/firebase-admin', () => ({
  db: fake.db,
  messaging: fake.messaging,
  authAdmin: {},
}));
vi.mock('./portal', () => portalMocks);

import { notifyMemberOfChatReply } from './event-chat';

const EVENT_ID = 'evt-1';
const MEMBER_ID = 'member-1';
const SUB_PATH = `events/${EVENT_ID}/subscribers/${MEMBER_ID}`;
const INPUT = { title: '返信がありました', body: '本文' };

beforeEach(() => {
  fake.store.clear();
  vi.clearAllMocks();
  fake.messaging.send.mockResolvedValue('msg-id');
  portalMocks.isPortalEventMuted.mockResolvedValue(false);
});

describe('notifyMemberOfChatReply', () => {
  it('全トークンへ送る', async () => {
    fake.store.set(SUB_PATH, { fcmTokens: ['tok-1', 'tok-2'], fcmToken: 'tok-2' });
    await expect(notifyMemberOfChatReply(EVENT_ID, MEMBER_ID, INPUT)).resolves.toBe(true);
    expect(fake.messaging.send).toHaveBeenCalledTimes(2);
    expect(fake.messaging.send).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'tok-1' }),
    );
    expect(fake.messaging.send).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'tok-2' }),
    );
    // オフ判定は (memberId, eventId) の順で引く
    expect(portalMocks.isPortalEventMuted).toHaveBeenCalledWith(MEMBER_ID, EVENT_ID);
  });

  it('無効と返ったトークンは購読レコードから外す', async () => {
    fake.store.set(SUB_PATH, { fcmTokens: ['tok-dead', 'tok-2'], fcmToken: 'tok-2' });
    fake.messaging.send.mockImplementation(async (msg: any) => {
      if (msg.token === 'tok-dead') {
        throw { code: 'messaging/registration-token-not-registered' };
      }
      return 'msg-id';
    });
    await expect(notifyMemberOfChatReply(EVENT_ID, MEMBER_ID, INPUT)).resolves.toBe(true);
    expect(fake.store.get(SUB_PATH)?.fcmTokens).toEqual(['tok-2']);
    expect(fake.store.get(SUB_PATH)?.fcmToken).toBe('tok-2');
  });

  it('通知オフの間は送らない', async () => {
    fake.store.set(SUB_PATH, { fcmTokens: ['tok-1'] });
    portalMocks.isPortalEventMuted.mockResolvedValue(true);
    await expect(notifyMemberOfChatReply(EVENT_ID, MEMBER_ID, INPUT)).resolves.toBe(false);
    expect(fake.messaging.send).not.toHaveBeenCalled();
  });

  it('オフ判定に失敗したらオフ側に倒し、送らない（fail-closed）', async () => {
    fake.store.set(SUB_PATH, { fcmTokens: ['tok-1'] });
    portalMocks.isPortalEventMuted.mockRejectedValue(new Error('boom'));
    await expect(notifyMemberOfChatReply(EVENT_ID, MEMBER_ID, INPUT)).resolves.toBe(false);
    expect(fake.messaging.send).not.toHaveBeenCalled();
  });

  it('購読が無ければ送らない', async () => {
    await expect(notifyMemberOfChatReply(EVENT_ID, MEMBER_ID, INPUT)).resolves.toBe(false);
    expect(fake.messaging.send).not.toHaveBeenCalled();
  });
});
