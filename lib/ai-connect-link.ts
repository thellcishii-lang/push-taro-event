// lib/ai-connect-link.ts
// AI連携URL（/ai-connect/{token}）の1回限り・24時間トークン。
//
// 仕様（2026-12-24 石井さん）:
// - キー発行時に画面へ出るのは、キーそのものではなく別トークンの
//   連携URL。連携するAIが最初に開いた1回だけ、説明・ベースURL・
//   キーが全て入ったページが返る。
// - 発行から24時間で期限切れ。開封済み・期限切れ・失効済みキーの
//   リンクは、理由を区別しない同じ404で何も明かさない。
// - トークンはハッシュだけを保存する。キー平文は、トークンから
//   導いた鍵で暗号化して保存し（DBだけ漏れても復号できない。
//   検索用ハッシュと暗号鍵は用途を分けて導くので、ハッシュから
//   暗号鍵は作れない）、開封時に消す。
// - 開封（消費）はトランザクションで原子的に行う。同時に開かれても
//   成功するのは1つだけ。HEAD / プリフェッチでは消費しない
//   （app/ai-connect/[key]/route.ts 側で弾く）。
//
// データ配置: aiConnectLinks/{tokenId}（トップレベル。トークンに
// tokenId が入るので、コレクショングループ検索や索引は不要）
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';

export const AI_CONNECT_LINKS_COLLECTION = 'aiConnectLinks';

/** 連携URLの有効期間（発行から24時間）。 */
export const AI_CONNECT_LINK_TTL_MS = 24 * 60 * 60 * 1000;

export type AiConnectLinkKind = 'organizer' | 'exhibitor';

export interface ConsumedAiConnectLink {
  kind: AiConnectLinkKind;
  eventId: string;
  keyId: string;
  exhibitorId: string | null;
  /** 開封で初めて明かされるAPIキー平文。 */
  key: string;
}

interface EncryptedKey {
  iv: string;
  tag: string;
  data: string;
}

/**
 * トークン文字列 `ptl_<tokenId>.<secret>` を分解する（純粋関数）。
 * 形が合わなければ null。キー（pta_ / pte_）はここでは通らない
 * （キー入りURLの旧形は開けない）。
 */
export function parseAiConnectToken(
  presented: unknown,
): { tokenId: string; secret: string } | null {
  if (typeof presented !== 'string') return null;
  const match = /^ptl_([A-Za-z0-9_-]{8,64})\.([A-Za-z0-9_-]{16,128})$/.exec(
    presented.trim(),
  );
  if (!match) return null;
  return { tokenId: match[1], secret: match[2] };
}

/** 検索・照合用ハッシュ（純粋関数）。トークン平文は保存しない。 */
export function aiConnectTokenHash(token: string): string {
  return createHash('sha256').update(`lookup:${token}`, 'utf8').digest('hex');
}

function encryptionKey(token: string): Buffer {
  // 検索用ハッシュとは用途を分けて導く。保存されたハッシュを
  // 知っていても暗号鍵は作れない。
  return createHash('sha256').update(`encrypt:${token}`, 'utf8').digest();
}

/** キー平文をトークン由来の鍵で暗号化する（純粋関数、AES-256-GCM）。 */
export function encryptAiConnectKey(token: string, key: string): EncryptedKey {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(token), iv);
  const data = Buffer.concat([
    cipher.update(key, 'utf8'),
    cipher.final(),
  ]);
  return {
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
    data: data.toString('base64url'),
  };
}

/** 暗号化されたキーを復号する（純粋関数）。失敗したら null。 */
export function decryptAiConnectKey(
  token: string,
  encrypted: unknown,
): string | null {
  const enc = encrypted as Partial<EncryptedKey> | null;
  if (
    !enc ||
    typeof enc.iv !== 'string' ||
    typeof enc.tag !== 'string' ||
    typeof enc.data !== 'string'
  ) {
    return null;
  }
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      encryptionKey(token),
      Buffer.from(enc.iv, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(enc.tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(enc.data, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}

function hashMatches(presentedHash: string, storedHash: unknown): boolean {
  if (typeof storedHash !== 'string' || !storedHash) return false;
  const presented = Buffer.from(presentedHash, 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  if (presented.length !== expected.length) return false;
  return timingSafeEqual(presented, expected);
}

function toDate(value: unknown): Date | null {
  if (value instanceof Date) return value;
  const ts = value as { toDate?: unknown } | null;
  if (ts && typeof ts.toDate === 'function') {
    return (ts.toDate as () => Date)();
  }
  if (typeof value === 'string') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

/**
 * 連携URLのトークンを発行する。平文トークンはこの戻り値で1回だけ
 * 返す（画面でURLとして表示し、コピーしたら表示は消える）。
 * キー平文は暗号化して保存し、開封時に消す。
 */
export async function createAiConnectLink(input: {
  kind: AiConnectLinkKind;
  eventId: string;
  keyId: string;
  exhibitorId?: string | null;
  key: string;
  now?: Date;
}): Promise<{ token: string; expiresAt: string }> {
  const now = input.now ?? new Date();
  const ref = db.collection(AI_CONNECT_LINKS_COLLECTION).doc();
  const secret = randomBytes(32).toString('base64url');
  const token = `ptl_${ref.id}.${secret}`;
  const expiresAt = new Date(now.getTime() + AI_CONNECT_LINK_TTL_MS);
  await ref.set({
    kind: input.kind,
    eventId: input.eventId,
    keyId: input.keyId,
    exhibitorId: input.exhibitorId ?? null,
    tokenHash: aiConnectTokenHash(token),
    encryptedKey: encryptAiConnectKey(token, input.key),
    createdAt: FieldValue.serverTimestamp(),
    expiresAt: Timestamp.fromDate(expiresAt),
    consumedAt: null,
  });
  return { token, expiresAt: expiresAt.toISOString() };
}

/**
 * 連携URLを開封する（消費する）。有効な未開封トークンのときだけ、
 * キー平文と所属を返す。開封済み・期限切れ・失効済み・不一致は
 * すべて null（呼び出し側は理由を区別しない404にする）。
 * 判定と消費はトランザクションで原子的に行い、同時に開かれても
 * 成功するのは1つだけ。消費と同時に暗号化キーは消す。
 */
export async function consumeAiConnectLink(
  presented: string | null | undefined,
  now: Date = new Date(),
): Promise<ConsumedAiConnectLink | null> {
  const token = typeof presented === 'string' ? presented.trim() : '';
  const parsed = parseAiConnectToken(token);
  if (!parsed) return null;
  const linkRef = db
    .collection(AI_CONNECT_LINKS_COLLECTION)
    .doc(parsed.tokenId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(linkRef);
    if (!snap.exists) return null;
    const data = snap.data() ?? {};
    if (!hashMatches(aiConnectTokenHash(token), data.tokenHash)) return null;
    if (data.consumedAt) return null;
    const expiresAt = toDate(data.expiresAt);
    if (!expiresAt || expiresAt.getTime() <= now.getTime()) return null;
    const kind = data.kind;
    const eventId = typeof data.eventId === 'string' ? data.eventId : '';
    const keyId = typeof data.keyId === 'string' ? data.keyId : '';
    const exhibitorId =
      typeof data.exhibitorId === 'string' ? data.exhibitorId : null;
    if ((kind !== 'organizer' && kind !== 'exhibitor') || !eventId || !keyId) {
      return null;
    }
    if (kind === 'exhibitor' && !exhibitorId) return null;
    const key = decryptAiConnectKey(token, data.encryptedKey);
    if (!key) return null;

    // 紐づくキーが今も有効か確認する（失効したら連携URLも開けない）。
    const keyRef = db
      .collection('events')
      .doc(eventId)
      .collection(kind === 'organizer' ? 'aiEditKeys' : 'exhibitorAiKeys')
      .doc(keyId);
    const keySnap = await tx.get(keyRef);
    if (!keySnap.exists) return null;
    const keyData = keySnap.data() ?? {};
    if (keyData.revokedAt) return null;
    const keyExpiresAt = toDate(keyData.expiresAt);
    if (keyExpiresAt && keyExpiresAt.getTime() <= now.getTime()) return null;
    if (kind === 'exhibitor' && keyData.exhibitorId !== exhibitorId) {
      return null;
    }
    // 復号したキーが、そのキー文書のものか照合する（secret の
    // ハッシュ比較。キー形式は pta_<keyId>.<secret> /
    // pte_<eventId>.<keyId>.<secret> で、末尾が secret）。
    const secret = key.split('.').pop() ?? '';
    const secretHash = createHash('sha256').update(secret).digest('hex');
    if (!hashMatches(secretHash, keyData.hash)) return null;

    tx.update(linkRef, {
      consumedAt: Timestamp.fromDate(now),
      encryptedKey: null,
    });
    return { kind, eventId, keyId, exhibitorId, key };
  });
}
