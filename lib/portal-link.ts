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
import { db } from './firebase-admin';
import { EVENT_SUBCOLLECTIONS, jstDateString, type EventConfig } from './event';
import { getEvent } from './event-store';
import { buildNotices, listCampaigns } from './event-push';
import { listClaimsByMember } from './event-coupon';
import { countUnreadNotices } from './portal';
import { resolveLocale } from './i18n';
import { eventVisitorUrl } from './app-origin';

/** 共通ポータル側の製品 ID（本家 PORTAL_PRODUCTS の 'event'） */
export const PORTAL_LINK_PRODUCT = 'event';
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

/**
 * 本人のタイルを共通ポータルへ登録・同期する。
 * 登録時とイベントトップ表示時から呼ぶ。件数が前回送信値と同じで、
 * 今日すでに送れている場合は送らない（件数が同じでも日が変われば
 * 送り直す）。送信できたらスナップショットを購読者レコードに残す
 * （送れなかった場合は残さず、次回表示時に再送を試みる）。
 * シークレット未設定なら何もしない。
 */
export async function refreshUnifiedPortalTile(
  eventId: string,
  memberId: string,
): Promise<void> {
  if (!isPortalLinkConfigured()) return;
  const event = await getEvent(eventId);
  if (!event) return;
  const subscriberRef = db
    .collection('events')
    .doc(eventId)
    .collection(EVENT_SUBCOLLECTIONS.subscribers)
    .doc(memberId);
  const snap = await subscriberRef.get();
  if (!snap.exists) return;
  const data = snap.data() ?? {};
  const counts = await computeMemberBadgeCounts(event, memberId, data);
  const snapshot = {
    unreadCount: data[SNAPSHOT_UNREAD_FIELD],
    couponCount: data[SNAPSHOT_COUPON_FIELD],
    syncedDate: data[SNAPSHOT_DATE_FIELD],
    iconUrl: data[SNAPSHOT_ICON_FIELD],
  };
  const todayJst = jstDateString(new Date());
  if (!badgeCountsChanged(snapshot, counts, todayJst)) return;
  const sent = await postPortalLink(
    buildPortalUpsertBody(memberId, {
      eventId,
      eventName: event.name,
      url: eventVisitorUrl(eventId),
      counts,
    }),
  );
  if (!sent) return;
  try {
    await subscriberRef.update({
      [SNAPSHOT_UNREAD_FIELD]: counts.unreadCount,
      [SNAPSHOT_COUPON_FIELD]: counts.couponCount,
      [SNAPSHOT_DATE_FIELD]: todayJst,
      [SNAPSHOT_ICON_FIELD]: counts.iconUrl ?? '',
    });
  } catch (error) {
    // スナップショットが残らなくても、次回表示時に送り直すだけなので続行する
    console.warn('[portal-link] バッジ送信値の記録に失敗:', error);
  }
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
