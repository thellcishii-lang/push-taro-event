// lib/portal-link.ts
// 共通ポータル（push-taro.com の「Push-taro ポータル」）への参加先タイルの
// 登録・同期・削除。本家側の基盤は POST /api/portal/link（本家
// lib/unified-portal.ts が正本）で、製品アプリのサーバーから呼ぶ。
//
// - 認証: ヘッダー x-portal-secret に、このアプリの共有シークレット
//   （環境変数 PORTAL_LINK_SECRET）を入れる。本家側は製品ごとに
//   PORTAL_LINK_SECRET_EVENT と突き合わせる。シークレットが未設定なら
//   「まだ連携の準備ができていない」ものとして、送信自体を行わない
//   （サイレントに no-op。本機能が無くてもアプリは従来どおり動く）。
// - 本人キー（identityKey）はこのアプリの memberId（端末 uid の SHA-256
//   ハッシュ）。uid そのものは送らない（イベント終了時に来場者データを
//   消す約束を守る）。
// - タイルの控えは本家側に置かれるため、バッジ件数は「登録時」と
//   「本人のイベントトップ表示時」に同期する。トップ表示時は、購読者
//   レコードに残した前回送信値（スナップショット）と変わったときだけ
//   送り直す。
// - 削除（remove）は、本人データ（members）を消すタイミングに合わせる。
//   イベント終了処理でタイルも一緒に消える。
// - 参加先の追加は本人の1タップ（addParticipationToPortal）が起点。
//   未追加の人は自動同期せず、追加済みの人だけバッジ同期を続ける。
import { db } from './firebase-admin';
import { EVENT_SUBCOLLECTIONS, jstDateString, type EventConfig } from './event';
import { getEvent } from './event-store';
import { buildNotices, listCampaigns } from './event-push';
import { listClaimsByMember } from './event-coupon';
import { countUnreadNotices } from './portal';
import { resolveLocale } from './i18n';
import { eventVisitorUrl } from './app-origin';
import {
  PORTAL_LINK_PRODUCT,
  isParticipationAddedToPortal,
} from './portal-link-shared';

export { PORTAL_LINK_PRODUCT };
export { isParticipationAddedToPortal } from './portal-link-shared';
/** 本家の参加先登録 API */
export const PORTAL_LINK_API_URL = 'https://push-taro.com/api/portal/link';
/** このアプリの共有シークレットを入れる環境変数 */
export const PORTAL_LINK_SECRET_ENV = 'PORTAL_LINK_SECRET';

/** 購読者レコードに残す「前回送信したバッジ件数」の項目名 */
const SNAPSHOT_UNREAD_FIELD = 'portalBadgeUnread';
const SNAPSHOT_COUPON_FIELD = 'portalBadgeCoupon';
/** 購読者レコードに残す「最後に送信できた日（JST の YYYY-MM-DD）」の項目名 */
const SNAPSHOT_DATE_FIELD = 'portalBadgeSyncedDate';
/** 購読者レコードに残す「前回送信したタイルのアイコンURL」の項目名 */
const SNAPSHOT_ICON_FIELD = 'portalBadgeIconUrl';

export interface PortalBadgeCounts {
  /** 未読のお知らせ件数（赤バッジ） */
  unreadCount: number;
  /** 使えるクーポン件数（青バッジ） */
  couponCount: number;
  /** タイルのアイコンURL（主催者が設定したアプリ用アイコン。未設定は空） */
  iconUrl?: string;
}

/** このアプリの共有シークレット（未設定・空なら null）。 */
export function portalLinkSecret(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const value = env[PORTAL_LINK_SECRET_ENV]?.trim();
  return value ? value : null;
}

/** 共通ポータルへの送信が有効かどうか（シークレット設定済みか）。 */
export function isPortalLinkConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return portalLinkSecret(env) !== null;
}

/** upsert（タイル登録・更新＋バッジ同期）のリクエストボディ（純粋関数）。 */
export function buildPortalUpsertBody(
  identityKey: string,
  tile: {
    eventId: string;
    eventName: string;
    url: string;
    counts: PortalBadgeCounts;
  },
): Record<string, unknown> {
  return {
    action: 'upsert',
    product: PORTAL_LINK_PRODUCT,
    identityKey,
    destination: {
      destinationId: tile.eventId,
      name: tile.eventName,
      // 主催者が設定したアプリ用アイコン（appIconUrl）をタイルの
      // アイコンとして送る。テーマ色の設定は無いため未設定で送る。
      iconUrl: tile.counts.iconUrl ?? '',
      themeColor: null,
      url: tile.url,
      unreadCount: tile.counts.unreadCount,
      couponCount: tile.counts.couponCount,
    },
  };
}

/** remove（タイル削除）のリクエストボディ（純粋関数）。 */
export function buildPortalRemoveBody(
  identityKey: string,
  destinationId: string,
): Record<string, unknown> {
  return {
    action: 'remove',
    product: PORTAL_LINK_PRODUCT,
    identityKey,
    destinationId,
  };
}

/**
 * ポータル統合コード発行のリクエストボディ（純粋関数）。
 * 主案内の逆向き（2026-12-22）: このアプリ側でコードを発行し、
 * 残したいポータル（ホーム画面のマイポータル）の設定画面に
 * 貼ってもらう。貼った側の会員が残り、本人の会員が吸収される
 * （本家 lib/portal-merge-code.ts）。
 * 本人キーが未連携なら本家は会員を作らず code: 'not_linked' で弾く。
 */
export function buildMergeCodeIssueLinkBody(
  identityKey: string,
): Record<string, unknown> {
  return {
    action: 'merge-code-issue',
    product: PORTAL_LINK_PRODUCT,
    identityKey,
  };
}

/**
 * ポータル統合コード入力のリクエストボディ（純粋関数）。
 * 従来の向き（予備）: 残したいポータルで発行したコードをこの
 * アプリで入力し、本人の会員をそちらへ統合する
 * （本家 lib/portal-merge-code.ts）。
 */
export function buildMergeCodeLinkBody(
  identityKey: string,
  code: string,
): Record<string, unknown> {
  return {
    action: 'merge-code',
    product: PORTAL_LINK_PRODUCT,
    identityKey,
    code,
  };
}

/**
 * バッジ件数が前回送信値（スナップショット）から変わったかどうか（純粋関数）。
 * スナップショットが無い（未送信）場合は「変わった」として送る。
 * 件数が同じでも、前回送信日が今日（JST）でなければ送り直す（1日1回）。
 * ポータル側で会員の付け替え等が起きてタイルが移っていない場合でも、
 * 翌日に本人の画面を開いた時点でタイルが戻るようにするため。
 */
export function badgeCountsChanged(
  snapshot:
    | {
        unreadCount?: unknown;
        couponCount?: unknown;
        syncedDate?: unknown;
        iconUrl?: unknown;
      }
    | null
    | undefined,
  counts: PortalBadgeCounts,
  todayJst?: string,
): boolean {
  if (!snapshot) return true;
  if (
    snapshot.unreadCount !== counts.unreadCount ||
    snapshot.couponCount !== counts.couponCount
  ) {
    return true;
  }
  if (todayJst && snapshot.syncedDate !== todayJst) return true;
  // アイコンが変わっていれば、件数が同じでも送り直す
  if (
    counts.iconUrl !== undefined &&
    (typeof snapshot.iconUrl === 'string' ? snapshot.iconUrl : '') !==
      counts.iconUrl
  ) {
    return true;
  }
  return false;
}

type FetchFn = typeof fetch;

/**
 * 本家の登録 API へ POST する。シークレット未設定なら送信自体を行わず
 * false を返す。通信失敗・HTTP エラーでも例外にせず false を返す
 * （ポータル連携はベストエフォートで、呼び出し側の処理を止めない）。
 */
export async function postPortalLink(
  body: Record<string, unknown>,
  options?: { secret?: string | null; fetchFn?: FetchFn },
): Promise<boolean> {
  const secret = options?.secret !== undefined ? options.secret : portalLinkSecret();
  if (!secret) return false;
  const fetchFn = options?.fetchFn ?? fetch;
  try {
    const res = await fetchFn(PORTAL_LINK_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-portal-secret': secret,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      console.warn('[portal-link] 共通ポータルへの送信が失敗:', res.status);
      return false;
    }
    return true;
  } catch (error) {
    console.warn('[portal-link] 共通ポータルへの送信をスキップ:', error);
    return false;
  }
}

/**
 * 登録 API へ POST し、応答 JSON も返す（統合コード発行のように
 * 戻り値が要る場合用）。シークレット未設定・通信失敗では
 * { ok: false, status: 0, data: null }。例外は投げない。
 */
export async function postPortalLinkJson(
  body: Record<string, unknown>,
  options?: { secret?: string | null; fetchFn?: FetchFn },
): Promise<{
  ok: boolean;
  status: number;
  data: Record<string, unknown> | null;
}> {
  const secret =
    options?.secret !== undefined ? options.secret : portalLinkSecret();
  if (!secret) return { ok: false, status: 0, data: null };
  const fetchFn = options?.fetchFn ?? fetch;
  try {
    const res = await fetchFn(PORTAL_LINK_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-portal-secret': secret,
      },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => null)) as
      | Record<string, unknown>
      | null;
    if (!res.ok) {
      console.warn('[portal-link] 共通ポータルへの送信が失敗:', res.status);
    }
    return { ok: res.ok, status: res.status, data };
  } catch (error) {
    console.warn('[portal-link] 共通ポータルへの送信をスキップ:', error);
    return { ok: false, status: 0, data: null };
  }
}

/**
 * 本人のバッジ件数を数える（アプリ内ポータルのホームと同じ数え方）。
 * 未読 = 最終確認時刻より後に届いたお知らせ、クーポン = 取得済み
 * （未消込）の件数。
 */
export async function computeMemberBadgeCounts(
  event: Pick<EventConfig, 'id' | 'defaultLocale' | 'appIconUrl'>,
  memberId: string,
  subscriber: Record<string, unknown> | undefined,
): Promise<PortalBadgeCounts> {
  const locale = resolveLocale(subscriber?.lang, event.defaultLocale);
  const campaigns = await listCampaigns(event.id);
  const notices = buildNotices(campaigns, locale, event.defaultLocale);
  const lastSeenAt =
    typeof subscriber?.lastNoticeSeenAt === 'string'
      ? subscriber.lastNoticeSeenAt
      : null;
  const unreadCount = countUnreadNotices(notices, lastSeenAt);
  const claims = await listClaimsByMember(event.id, memberId);
  const couponCount = claims.filter((c) => c.status === 'claimed').length;
  return { unreadCount, couponCount, iconUrl: event.appIconUrl ?? '' };
}

function subscriberRef(eventId: string, memberId: string) {
  return db
    .collection('events')
    .doc(eventId)
    .collection(EVENT_SUBCOLLECTIONS.subscribers)
    .doc(memberId);
}

/**
 * この参加先がマイポータルへ追加済みかをサーバーの控えで判定する。
 * 購読者レコードが無い（未登録・日次リセット済み）場合は
 * registered: false。画面の「マイポータルに追加／追加済み」表示の
 * 正はここ。
 */
export async function getPortalAddedState(
  eventId: string,
  memberId: string,
): Promise<{ registered: boolean; added: boolean }> {
  const snap = await subscriberRef(eventId, memberId).get();
  if (!snap.exists) return { registered: false, added: false };
  return {
    registered: true,
    added: isParticipationAddedToPortal(snap.data() ?? {}),
  };
}

export type PortalAddResult =
  | 'added'
  | 'already-added'
  | 'not-registered'
  | 'failed';

/**
 * 本人のタイルを共通ポータルへ登録・同期する。
 * 登録時とイベントトップ表示時から呼ぶ。
 *
 * 追加は本人の1タップ（「マイポータルに追加」）が起点:
 * - 未追加の人は、登録・画面表示の自動同期ではタイルを送らない。
 *   explicitAdd（追加ボタンの明示操作）のときだけ送り、送信成功後に
 *   portalAddedAt を控える。
 * - 追加済みの人（portalAddedAt あり、または自動同期時代のバッジ
 *   送信値の控えあり）は従来どおり自動でバッジ同期する。件数が
 *   前回送信値と同じで今日すでに送れている場合は送らない（件数が
 *   同じでも日が変われば送り直す）。
 * 送信できたら控えを購読者レコードに残す（送れなかった場合は残さず、
 * 次回表示時に再送を試みる）。シークレット未設定なら何もしない。
 * 戻り値は送信したか。
 */
export async function refreshUnifiedPortalTile(
  eventId: string,
  memberId: string,
  options: { explicitAdd?: boolean } = {},
): Promise<boolean> {
  const result = await refreshPortalTileInternal(eventId, memberId, options);
  return result.sent;
}

/**
 * 「マイポータルに追加」の明示操作。タイルを本家へ送り、成功したら
 * 追加済みの控え（portalAddedAt）を残す。既に追加済みでも送り直す
 * （タイルがポータル側で欠けていた場合の自己修復を兼ねる）。
 */
export async function addParticipationToPortal(
  eventId: string,
  memberId: string,
): Promise<PortalAddResult> {
  const result = await refreshPortalTileInternal(eventId, memberId, {
    explicitAdd: true,
  });
  if (result.status === 'not-registered') return 'not-registered';
  if (!result.sent) return 'failed';
  return result.wasAdded ? 'already-added' : 'added';
}

export type PortalMergeCodeResult =
  | 'merged'
  | 'not-registered'
  | 'wrong-direction'
  | 'failed';

export type PortalMergeCodeIssueResult =
  | { status: 'issued'; code: string; expiresAt: string }
  | { status: 'not-registered' }
  | { status: 'not-linked' }
  | { status: 'failed' };

/**
 * ポータル統合コードをこのアプリ側で発行する（主案内の逆向き）。
 *
 * 起きる場面: ホーム画面のマイポータルと、このアプリの参加先が
 * 指す共通会員が分かれてしまった場合。ここで表示したコードを
 * ホーム画面のマイポータルの設定（「ポータルをまとめる」）に
 * 貼ってもらうと、貼った側＝ホーム画面のポータルの会員が残り、
 * 本人の会員（タイル・本人キーの索引）がそちらへ吸収される。
 * ホーム画面のアイコンがそのまま正しくなる。
 *
 * 本人キーが本家側で未連携なら not-linked（会員は作られない）。
 * 先に「マイポータルに追加」してもらう案内を出すこと。
 * 統合がポータル側で完了した後は、タイルも索引も残った側へ
 * 移っているため、このアプリ側の追加済み表示（portalAddedAt /
 * バッジ送信値の控え）はそのまま正しく、次回のタイル同期
 * （日次再送・バッジ変化時）は本人キーの索引経由で残った側へ
 * 送られる。控えが同日・同件数で再送を止めても、タイル自体は
 * 統合で移っているため欠けない。
 */
export async function issuePortalMergeCode(
  eventId: string,
  memberId: string,
): Promise<PortalMergeCodeIssueResult> {
  if (!isPortalLinkConfigured()) return { status: 'failed' };
  const state = await getPortalAddedState(eventId, memberId);
  if (!state.registered) return { status: 'not-registered' };
  const res = await postPortalLinkJson(buildMergeCodeIssueLinkBody(memberId));
  if (!res.ok) {
    if (res.data?.code === 'not_linked') return { status: 'not-linked' };
    return { status: 'failed' };
  }
  const code = typeof res.data?.code === 'string' ? res.data.code : '';
  const expiresAt =
    typeof res.data?.expiresAt === 'string' ? res.data.expiresAt : '';
  if (!code) return { status: 'failed' };
  return { status: 'issued', code, expiresAt };
}

/**
 * ポータル統合コードを本家へ送り、本人の会員をコード発行側の
 * ポータルへ統合する。
 *
 * 従来の向き（予備）: 残したいポータルの設定画面で発行したコードを
 * ここで入力すると、タイル・通知・チャット集約の宛先がそちらへ寄る。
 * 主案内は逆向き（issuePortalMergeCode でここから発行し、
 * ホーム画面のポータルに貼る）。このアプリで発行したコードが
 * ここに入力された場合は本家が wrong_direction で弾くので、
 * その旨を返してポータル側への貼り直しを案内する（コードは
 * 使用済みにならない）。
 *
 * 統合後はタイルを明示追加として送り直す。統合でタイルが移っていても
 * 送り直しは上書きで無害で、未追加だった人のタイルも統合先へ入る
 * （「追加済み」の表示と、実際に開くポータルの中身を一致させる）。
 */
export async function redeemPortalMergeCode(
  eventId: string,
  memberId: string,
  code: string,
): Promise<PortalMergeCodeResult> {
  if (!isPortalLinkConfigured()) return 'failed';
  const state = await getPortalAddedState(eventId, memberId);
  if (!state.registered) return 'not-registered';
  const res = await postPortalLinkJson(buildMergeCodeLinkBody(memberId, code));
  if (!res.ok) {
    return res.data?.code === 'wrong_direction' ? 'wrong-direction' : 'failed';
  }
  // 統合自体は完了している。タイル送り直しはベストエフォート
  // （失敗しても次回画面を開いたときの日次再送で戻る。ここで失敗と
  //   言うと、使用済みコードの再入力を促してしまう）。
  await refreshPortalTileInternal(eventId, memberId, {
    explicitAdd: true,
  }).catch(() => null);
  return 'merged';
}

async function refreshPortalTileInternal(
  eventId: string,
  memberId: string,
  options: { explicitAdd?: boolean },
): Promise<{
  sent: boolean;
  wasAdded: boolean;
  status: 'sent' | 'unchanged' | 'not-registered' | 'failed';
}> {
  if (!isPortalLinkConfigured()) {
    return { sent: false, wasAdded: false, status: 'failed' };
  }
  const event = await getEvent(eventId);
  if (!event) {
    return { sent: false, wasAdded: false, status: 'not-registered' };
  }
  const ref = subscriberRef(eventId, memberId);
  const snap = await ref.get();
  if (!snap.exists) {
    return { sent: false, wasAdded: false, status: 'not-registered' };
  }
  const data = snap.data() ?? {};
  const added = isParticipationAddedToPortal(data);
  // 未追加の人は自動同期しない（追加は本人の1タップから）
  if (!added && !options.explicitAdd) {
    return { sent: false, wasAdded: false, status: 'unchanged' };
  }
  const counts = await computeMemberBadgeCounts(event, memberId, data);
  const snapshot = {
    unreadCount: data[SNAPSHOT_UNREAD_FIELD],
    couponCount: data[SNAPSHOT_COUPON_FIELD],
    syncedDate: data[SNAPSHOT_DATE_FIELD],
    iconUrl: data[SNAPSHOT_ICON_FIELD],
  };
  const todayJst = jstDateString(new Date());
  if (!options.explicitAdd && !badgeCountsChanged(snapshot, counts, todayJst)) {
    return { sent: false, wasAdded: added, status: 'unchanged' };
  }
  const sent = await postPortalLink(
    buildPortalUpsertBody(memberId, {
      eventId,
      eventName: event.name,
      url: eventVisitorUrl(eventId),
      counts,
    }),
  );
  if (!sent) {
    return { sent: false, wasAdded: added, status: 'failed' };
  }
  try {
    await ref.update({
      [SNAPSHOT_UNREAD_FIELD]: counts.unreadCount,
      [SNAPSHOT_COUPON_FIELD]: counts.couponCount,
      [SNAPSHOT_DATE_FIELD]: todayJst,
      [SNAPSHOT_ICON_FIELD]: counts.iconUrl ?? '',
      // 明示追加の控え。送信が成功したときだけ付ける
      // （付ける前に失敗したら「追加済み」と嘘をつかないため）。
      ...(options.explicitAdd && !added
        ? { portalAddedAt: new Date().toISOString() }
        : {}),
    });
  } catch (error) {
    // スナップショットが残らなくても、次回表示時に送り直すだけなので続行する
    console.warn('[portal-link] バッジ送信値の記録に失敗:', error);
  }
  return { sent: true, wasAdded: added, status: 'sent' };
}

/** 本人1人分のタイルを共通ポータルから消す。 */
export async function removeUnifiedPortalTile(
  eventId: string,
  memberId: string,
): Promise<void> {
  await postPortalLink(buildPortalRemoveBody(memberId, eventId));
}

/**
 * 複数人分のタイルを共通ポータルから消す（本人データの削除に合わせて
 * 呼ぶ）。シークレット未設定なら何もしない。失敗はベストエフォート
 * （呼び出し側の削除処理は止めない）。
 */
export async function removeUnifiedPortalTiles(
  eventId: string,
  memberIds: string[],
): Promise<void> {
  if (!isPortalLinkConfigured() || memberIds.length === 0) return;
  await Promise.allSettled(
    memberIds.map((memberId) => removeUnifiedPortalTile(eventId, memberId)),
  );
}
