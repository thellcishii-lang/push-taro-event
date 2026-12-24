// lib/ai-connect-link.ts
// AI連携URL（/ai-connect/{token}）のトークン基盤（DX-taro と同じ入口。
// 2026-12-24 町おこし #100〜#102 で Dola 接続確認済みの形を移植）。
//
// 仕様:
// - 連携URL自体が API ベースURL。続きにパス（/setup-status 等）を
//   付けて叩く形で、認証ヘッダーは不要（URL自体が鍵。サーバー側で
//   キーを復号して内部APIへ中継する。中継は
//   app/ai-connect/[key]/[...path]/route.ts）。
// - ページ本文は最初に開いてから30分以内なら何度でも開ける。30分を
//   過ぎると本文（キー入り）は表示されなくなるが、ベースURLでの接続は
//   キーが失効するまで使える。発行から24時間以内に一度も開かれなければ
//   期限切れ（理由を区別しない同じ404）。
// - トークンはドットの無い base64url 1文字列（tokenId と秘密を包む。
//   リンク解析で切れない形）。旧形式（ptl_{tokenId}.{secret}）も
//   読み取りだけ受け付ける。トークンはハッシュだけを保存する。
// - キー平文は、トークンから導いた鍵で暗号化して保存する（DBだけ
//   漏れても復号できない。検索用ハッシュと暗号鍵は用途を分けて導く
//   ので、ハッシュから暗号鍵は作れない）。ベースURL中継で毎回使うため
//   開封では消さず、キーの失効で即停止する（失効時に暗号文も消す）。
// - 最初に開いた時刻（openedAt）はトランザクションで1回だけ記録する
//   （30分の本文表示猶予の起点）。HEAD / プリフェッチでは記録しない
//   （route.ts 側で弾く）。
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

/** 連携URLを最初に開くまでの有効期間（発行から24時間）。 */
export const AI_CONNECT_LINK_TTL_MS = 24 * 60 * 60 * 1000;

/** ページ本文を表示する猶予（最初に開いてから30分）。 */
export const AI_CONNECT_PAGE_WINDOW_MS = 30 * 60 * 1000;

export type AiConnectLinkKind = 'organizer' | 'exhibitor';

export interface OpenedAiConnectLink {
  kind: AiConnectLinkKind;
  eventId: string;
  keyId: string;
  exhibitorId: string | null;
  /** 復号したキー平文（本文表示猶予内と内部中継でのみ使う）。 */
  key: string;
  /** 最初に開いた時刻（30分の本文表示猶予の起点）。 */
  openedAt: Date;
  /** ページ本文（キー入り）を表示してよい期間内か。 */
  bodyVisible: boolean;
}

/** 旧名の互換エイリアス。 */
export type ConsumedAiConnectLink = OpenedAiConnectLink;

interface EncryptedKey {
  iv: string;
  tag: string;
  data: string;
}

/**
 * トークン文字列を分解する（純粋関数）。新形式はドットの無い
 * base64url 1文字列（[tokenId, secret] の JSON を包む）。旧形式
 * `ptl_<tokenId>.<secret>` も読み取りだけ受け付ける。形が合わなければ
 * null。キー（pta_ / pte_）はここでは通らない。
 */
export function parseAiConnectToken(
  presented: unknown,
): { tokenId: string; secret: string } | null {
  if (typeof presented !== 'string') return null;
  const token = presented.trim();
  if (!token || token.length > 600 || /\s/.test(token)) return null;
  if (!token.includes('.')) {
    if (!/^[A-Za-z0-9_-]+$/.test(token)) return null;
    let decoded: unknown;
    try {
      decoded = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (!Array.isArray(decoded) || decoded.length !== 2) return null;
    const [tokenId, secret] = decoded as unknown[];
    if (typeof tokenId !== 'string' || typeof secret !== 'string') {
      return null;
    }
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(tokenId)) return null;
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(secret)) return null;
    // 正規形だけ受ける（同じ内容の別表記を弾く）。
    const canonical = Buffer.from(
      JSON.stringify([tokenId, secret]),
      'utf8',
    ).toString('base64url');
    if (canonical !== token) return null;
    return { tokenId, secret };
  }
  // 旧形式（ドット区切り）: 発行済みURLの読み取り互換だけ残す。
  const match = /^ptl_([A-Za-z0-9_-]{8,64})\.([A-Za-z0-9_-]{16,128})$/.exec(
    token,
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
 * キー平文は暗号化して保存し、ベースURL中継で使う（失効時に消す）。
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
  // ドットの無い1文字列にする（リンク解析で切れない形。DX-taro と同じ）。
  const token = Buffer.from(JSON.stringify([ref.id, secret]), 'utf8').toString(
    'base64url',
  );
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
    openedAt: null,
    // 旧仕様（1回限り）の残置項目。新規発行では常に null。
    consumedAt: null,
  });
  return { token, expiresAt: expiresAt.toISOString() };
}

/**
 * 連携URLを開く（ページ表示・API中継の共通入口）。有効なトークンの
 * ときだけ、キー平文と所属を返す。未開封のまま24時間経過・失効済み・
 * 不一致はすべて null（呼び出し側は理由を区別しない404にする）。
 * 最初に開いた時刻はトランザクションで1回だけ記録し、本文表示猶予
 * （最初に開いてから30分）の判定に使う。猶予を過ぎてもベースURLでの
 * 接続はキーが失効するまで使えるため、暗号文は消さない。
 */
export async function openAiConnectLink(
  presented: string | null | undefined,
  now: Date = new Date(),
): Promise<OpenedAiConnectLink | null> {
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
    // 旧仕様で開封済み（consumedAt）のものは、その時刻を開いた時刻と
    // みなす（暗号文が消えている旧ドキュメントは下の復号で落ちる）。
    const openedAt = toDate(data.openedAt) ?? toDate(data.consumedAt);
    if (!openedAt) {
      const expiresAt = toDate(data.expiresAt);
      if (!expiresAt || expiresAt.getTime() <= now.getTime()) return null;
    }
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

    // 紐づくキーが今も有効か確認する（失効したら連携URLも使えない）。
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

    const firstOpenedAt = openedAt ?? now;
    if (!openedAt) {
      tx.update(linkRef, { openedAt: Timestamp.fromDate(now) });
    }
    return {
      kind,
      eventId,
      keyId,
      exhibitorId,
      key,
      openedAt: firstOpenedAt,
      bodyVisible:
        now.getTime() - firstOpenedAt.getTime() < AI_CONNECT_PAGE_WINDOW_MS,
    };
  });
}

/** 旧名の互換エイリアス（消費はしない）。 */
export const consumeAiConnectLink = openAiConnectLink;

/**
 * キー失効時に、そのキーに紐づく連携URLの暗号化キーを消す
 * （ベースURLでの接続も即停止する。判定側でも失効を見る二重の守り）。
 * 単一フィールド検索なので索引追加は不要。失敗しても失効自体は
 * 止めない（呼び出し側で握る）。
 */
export async function clearAiConnectLinksForKey(keyId: string): Promise<void> {
  const snap = await db
    .collection(AI_CONNECT_LINKS_COLLECTION)
    .where('keyId', '==', keyId)
    .get();
  await Promise.all(
    snap.docs.map((doc) => doc.ref.update({ encryptedKey: null })),
  );
}
