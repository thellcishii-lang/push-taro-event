// lib/event-register-push.test.ts
// マルチトークン購読・自動付け直し（heal）・通知オフの検証
// （インメモリ Firestore フェイク）。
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
      set: async (data: Record<string, any>, opts?: { merge?: boolean }) => {
        store.set(
          path,
          opts?.merge ? { ...(store.get(path) || {}), ...data } : data,
        );
      },
      update: async (data: Record<string, any>) => {
        store.set(path, { ...(store.get(path) || {}), ...data });
      },
      collection: (name: string) => makeCollectionRef(`${path}/${name}`),
    };
  }
  function makeCollectionRef(path: string): any {
    return {
      doc: (id: string) => makeDocRef(`${path}/${id}`),
      count: () => ({
        get: async () => ({
          data: () => ({
            count: [...store.keys()].filter(
              (p) => p.startsWith(`${path}/`) && !p.slice(path.length + 1).includes('/'),
            ).length,
          }),
        }),
      }),
    };
  }
  const db = {
    collection: (name: string) => makeCollectionRef(name),
    batch: () => {
      const ops: Array<() => Promise<void>> = [];
      return {
        set: (ref: any, data: Record<string, any>, opts?: { merge?: boolean }) =>
          ops.push(() => ref.set(data, opts)),
        update: (ref: any, data: Record<string, any>) =>
          ops.push(() => ref.update(data)),
        commit: async () => {
          for (const op of ops) await op();
        },
      };
    },
  };
  const messaging = {
    subscribeToTopic: vi.fn(async (_tokens: string[], _topic: string) => ({})),
    unsubscribeFromTopic: vi.fn(async (_tokens: string[], _topic: string) => ({})),
  };
  return { store, db, messaging };
});

const portalMocks = vi.hoisted(() => ({
  isPortalEventMuted: vi.fn(async () => false),
  setPortalEventMuted: vi.fn(async () => undefined),
  recordPortalMembership: vi.fn(async () => undefined),
}));

vi.mock('@/lib/firebase-admin', () => ({
  db: fake.db,
  messaging: fake.messaging,
  authAdmin: {},
}));
vi.mock('./event-store', () => ({
  getEvent: vi.fn(async (eventId: string) =>
    eventId === 'evt-1'
      ? {
          id: 'evt-1',
          status: 'live',
          startDate: '2026-11-07',
          endDate: '2026-11-09',
          subscriberCap: 50_000,
          defaultLocale: 'ja',
          resetTime: '00:00',
        }
      : null,
  ),
}));
vi.mock('./portal', () => portalMocks);
vi.mock('./portal-link', () => ({
  refreshUnifiedPortalTile: vi.fn(async () => undefined),
}));
vi.mock('./member-alias', () => ({
  getMemberAlias: vi.fn(async () => null),
}));

import {
  disableEventPush,
  getVisitorRegistrationStatus,
  registerEventVisitor,
} from './event-register';
import { memberIdForDevice } from './event-coupon';

const EVENT_ID = 'evt-1';
const UID = 'device-uid-1';
const MEMBER_ID = memberIdForDevice(UID);
const NOW = new Date('2026-11-08T10:00:00+09:00');
const SUB_PATH = `events/${EVENT_ID}/subscribers/${MEMBER_ID}`;

function seedSubscriber(data: Record<string, any>) {
  fake.store.set(SUB_PATH, { memberId: MEMBER_ID, ...data });
}

beforeEach(() => {
  fake.store.clear();
  vi.clearAllMocks();
  portalMocks.isPortalEventMuted.mockResolvedValue(false);
  portalMocks.setPortalEventMuted.mockResolvedValue(undefined);
});

describe('registerEventVisitor（マルチトークン）', () => {
  it('新規登録でトークンを保持し、自分の言語のトピックへ登録する', async () => {
    const result = await registerEventVisitor(EVENT_ID, {
      deviceUid: UID,
      fcmToken: 'tok-1',
      lang: 'ja',
      now: NOW,
      source: 'explicit',
    });
    expect(result).toEqual({ ok: true, memberId: MEMBER_ID, pushEnabled: true });
    expect(fake.store.get(SUB_PATH)?.fcmTokens).toEqual(['tok-1']);
    expect(fake.messaging.subscribeToTopic).toHaveBeenCalledWith(
      ['tok-1'],
      expect.stringContaining('ja'),
    );
    // 明示的な有効化ではミュート記録（通知オフ状態）を解除する
    expect(portalMocks.setPortalEventMuted).toHaveBeenCalledWith(
      MEMBER_ID,
      EVENT_ID,
      false,
    );
  });

  it('別の開き場所から登録しても前のトークンを止めない', async () => {
    seedSubscriber({
      fcmToken: 'tok-1',
      fcmTokens: ['tok-1'],
      lang: 'ja',
      registeredDate: '2026-11-08',
      admissionQrContent: 'qr-content',
    });
    const result = await registerEventVisitor(EVENT_ID, {
      deviceUid: UID,
      fcmToken: 'tok-2',
      lang: 'ja',
      now: NOW,
      source: 'explicit',
    });
    expect(result.ok).toBe(true);
    const saved = fake.store.get(SUB_PATH);
    expect(saved?.fcmTokens).toEqual(['tok-1', 'tok-2']);
    // merge 保存のため入場用QRの保存内容は消えない
    expect(saved?.admissionQrContent).toBe('qr-content');
    expect(fake.messaging.subscribeToTopic).toHaveBeenCalledWith(
      ['tok-1', 'tok-2'],
      expect.stringContaining('ja'),
    );
  });

  it('上限を超えた古いトークンは全言語のトピックから外す', async () => {
    seedSubscriber({
      fcmToken: 'tok-5',
      fcmTokens: ['tok-1', 'tok-2', 'tok-3', 'tok-4', 'tok-5'],
      lang: 'ja',
      registeredDate: '2026-11-08',
    });
    await registerEventVisitor(EVENT_ID, {
      deviceUid: UID,
      fcmToken: 'tok-6',
      lang: 'ja',
      now: NOW,
      source: 'explicit',
    });
    expect(fake.store.get(SUB_PATH)?.fcmTokens).toEqual([
      'tok-2',
      'tok-3',
      'tok-4',
      'tok-5',
      'tok-6',
    ]);
    const droppedCalls = fake.messaging.unsubscribeFromTopic.mock.calls.filter(
      (call) => Array.isArray(call[0]) && call[0].length === 1 && call[0][0] === 'tok-1',
    );
    expect(droppedCalls.length).toBeGreaterThanOrEqual(4);
  });
});

describe('自動付け直し（heal）と通知オフ', () => {
  it('リセットで購読が消えたあと、許可済み端末の heal で付け直る', async () => {
    const result = await registerEventVisitor(EVENT_ID, {
      deviceUid: UID,
      fcmToken: 'tok-1',
      lang: 'ja',
      now: NOW,
      source: 'heal',
    });
    expect(result).toEqual({ ok: true, memberId: MEMBER_ID, pushEnabled: true });
    expect(fake.store.get(SUB_PATH)?.fcmTokens).toEqual(['tok-1']);
  });

  it('本人が通知をオフにしている間は heal で登録し直さない', async () => {
    portalMocks.isPortalEventMuted.mockResolvedValue(true);
    const result = await registerEventVisitor(EVENT_ID, {
      deviceUid: UID,
      fcmToken: 'tok-1',
      lang: 'ja',
      now: NOW,
      source: 'heal',
    });
    expect(result).toEqual({ ok: true, memberId: MEMBER_ID, pushEnabled: false });
    expect(fake.store.has(SUB_PATH)).toBe(false);
    expect(fake.messaging.subscribeToTopic).not.toHaveBeenCalled();
  });

  it('オフ判定に失敗したらオフ側に倒し、付け直さない（fail-closed）', async () => {
    portalMocks.isPortalEventMuted.mockRejectedValue(new Error('boom'));
    const result = await registerEventVisitor(EVENT_ID, {
      deviceUid: UID,
      fcmToken: 'tok-1',
      lang: 'ja',
      now: NOW,
      source: 'heal',
    });
    expect(result).toEqual({ ok: true, memberId: MEMBER_ID, pushEnabled: false });
    expect(fake.store.has(SUB_PATH)).toBe(false);
  });

  it('明示的な有効化ではオフが解除されて登録される', async () => {
    portalMocks.isPortalEventMuted.mockResolvedValue(true);
    const result = await registerEventVisitor(EVENT_ID, {
      deviceUid: UID,
      fcmToken: 'tok-1',
      lang: 'ja',
      now: NOW,
      source: 'explicit',
    });
    expect(result).toEqual({ ok: true, memberId: MEMBER_ID, pushEnabled: true });
    expect(portalMocks.setPortalEventMuted).toHaveBeenCalledWith(
      MEMBER_ID,
      EVENT_ID,
      false,
    );
    expect(fake.store.get(SUB_PATH)?.fcmTokens).toEqual(['tok-1']);
  });
});

describe('getVisitorRegistrationStatus', () => {
  it('範囲内の登録でトークンがあれば pushEnabled', async () => {
    seedSubscriber({
      fcmTokens: ['tok-1'],
      fcmToken: 'tok-1',
      registeredDate: '2026-11-08',
    });
    await expect(
      getVisitorRegistrationStatus(EVENT_ID, MEMBER_ID, NOW),
    ).resolves.toEqual({ ok: true, registered: true, pushEnabled: true });
  });

  it('通知オフの間は registered でも pushEnabled は false', async () => {
    seedSubscriber({
      fcmTokens: ['tok-1'],
      fcmToken: 'tok-1',
      registeredDate: '2026-11-08',
    });
    portalMocks.isPortalEventMuted.mockResolvedValue(true);
    await expect(
      getVisitorRegistrationStatus(EVENT_ID, MEMBER_ID, NOW),
    ).resolves.toEqual({ ok: true, registered: true, pushEnabled: false });
  });

  it('前範囲の残存レコードは未登録として扱う', async () => {
    seedSubscriber({
      fcmTokens: ['tok-1'],
      fcmToken: 'tok-1',
      registeredDate: '2026-11-07',
    });
    await expect(
      getVisitorRegistrationStatus(EVENT_ID, MEMBER_ID, NOW),
    ).resolves.toEqual({ ok: true, registered: false, pushEnabled: false });
  });
});

describe('disableEventPush', () => {
  it('ミュート記録にオフを残し、全トークンを解除して空にする', async () => {
    seedSubscriber({
      fcmTokens: ['tok-1', 'tok-2'],
      fcmToken: 'tok-2',
      registeredDate: '2026-11-08',
      admissionQrContent: 'qr-content',
    });
    const result = await disableEventPush(EVENT_ID, MEMBER_ID);
    expect(result).toEqual({ ok: true });
    expect(portalMocks.setPortalEventMuted).toHaveBeenCalledWith(
      MEMBER_ID,
      EVENT_ID,
      true,
    );
    const saved = fake.store.get(SUB_PATH);
    expect(saved?.fcmTokens).toEqual([]);
    expect(saved?.fcmToken).toBe('');
    // ドキュメント自体は残るため入場用QRの保存内容は消えない
    expect(saved?.admissionQrContent).toBe('qr-content');
    expect(fake.messaging.unsubscribeFromTopic).toHaveBeenCalledWith(
      ['tok-1', 'tok-2'],
      expect.any(String),
    );
  });

  it('購読レコードが無くてもオフ状態だけ記録して成立する', async () => {
    const result = await disableEventPush(EVENT_ID, MEMBER_ID);
    expect(result).toEqual({ ok: true });
    expect(portalMocks.setPortalEventMuted).toHaveBeenCalledWith(
      MEMBER_ID,
      EVENT_ID,
      true,
    );
  });

  it('オフ状態を記録できない場合はオフを成立させない', async () => {
    portalMocks.setPortalEventMuted.mockRejectedValue(new Error('boom'));
    seedSubscriber({ fcmTokens: ['tok-1'], registeredDate: '2026-11-08' });
    const result = await disableEventPush(EVENT_ID, MEMBER_ID);
    expect(result.ok).toBe(false);
    expect(fake.store.get(SUB_PATH)?.fcmTokens).toEqual(['tok-1']);
  });
});
