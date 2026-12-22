// lib/portal-link-shared.ts
// 共通ポータル（本家 push-taro.com の「Push-taro ポータル」）連携の共有定義。
//
// サーバー専用の送信・同期処理は lib/portal-link.ts に置く。ここには
// Firebase Admin や Node の crypto に触れない純粋関数だけを置き、
// 来場者画面（クライアント）からもそのまま import できるようにする。
//
// 契約の正本は本家（push-taro リポジトリ）の lib/unified-portal.ts /
// lib/unified-portal-shared.ts:
// - 登録 API: POST https://push-taro.com/api/portal/link
//   ヘッダー x-portal-secret に製品ごとの共有シークレットを入れる。
//   body は { action, product, identityKey, destination? / destinationId? }。
// - 入口: GET https://push-taro.com/api/portal/session
//   ?link_product=<product>&link_key=<本人キー> で共通会員へ紐付けてから
//   /portal へ戻す。
// 個人情報（電話番号・メール）は渡さない。本人キーは端末認証の memberId
// （端末 uid の SHA-256 ハッシュ）そのもの。ただし別名付け（ポータル
// 引き継ぎ）後は、タイル同期（lib/event-register.ts）と同じく別名解決
// 済みの memberId を使うこと。別名解決前の端末キーを link_key にすると、
// 本家の索引（同期で登録したキー）と食い違い、クッキー無しの入口で
// 別の共通会員が作られてしまう。
// キー無しの入口（素の /portal や link_key 無しの /api/portal/session）は
// 来場者向けに出さない。本人キーが取れていない間は遷移せず、押された
// 時点で取り直してからキー付き入口へ遷移する。

/** 共通ポータルでの製品 ID（本家 PORTAL_PRODUCTS の 'event'） */
export const PORTAL_LINK_PRODUCT = 'event' as const;

/** 共通ポータルのセッション発行入口（本人キーを紐付けてポータルを開く） */
export const PORTAL_SESSION_URL = 'https://push-taro.com/api/portal/session';

/**
 * 共通ポータルの入口 URL。本人の memberId（別名解決済み）を本人キーと
 * して渡し、共通会員への紐付けまで済ませてからポータルを開く。
 */
export function unifiedPortalSessionUrl(
  identityKey: string,
  options?: { addedDestinationId?: string },
): string {
  const params = new URLSearchParams({
    link_product: PORTAL_LINK_PRODUCT,
    link_key: identityKey,
  });
  // 1タップ追加の遷移では、追加した参加先（イベントID）を渡す。
  // 本家は紐付け後にそのタイルが実際に会員へ入っていることを確認
  // してから、ポータル画面へ追加完了の確認表示を渡す（タイルが
  // 無ければ確認表示は出ない＝嘘の完了表示をしない）。
  if (options?.addedDestinationId) {
    params.set('added_destination', options.addedDestinationId);
  }
  return `${PORTAL_SESSION_URL}?${params.toString()}`;
}

/**
 * この参加先（イベント）がマイポータルへ追加済みか（純粋関数）。
 *
 * 正はサーバー側の購読者レコード:
 * - portalAddedAt … 本人が「マイポータルに追加」を押してタイル送信が
 *   成功した時刻（ISO 文字列）
 * - portalBadgeSyncedDate ほかのバッジ送信値の控え … 明示追加の形に
 *   なる前に自動同期で既にタイルが入っている人は、控えがあれば
 *   追加済みとして扱う（既存の人のタイルを取り上げない）
 * どちらも無ければ未追加。端末側の保存（localStorage 等）では判定しない。
 * 日次リセットで購読者レコードごと消えた場合は未追加に戻る。
 */
export function isParticipationAddedToPortal(
  subscriber: {
    portalAddedAt?: unknown;
    portalBadgeSyncedDate?: unknown;
    portalBadgeUnread?: unknown;
    portalBadgeCoupon?: unknown;
  } | null | undefined,
): boolean {
  if (!subscriber) return false;
  if (
    typeof subscriber.portalAddedAt === 'string' &&
    subscriber.portalAddedAt.trim()
  ) {
    return true;
  }
  if (
    typeof subscriber.portalBadgeSyncedDate === 'string' &&
    subscriber.portalBadgeSyncedDate.trim()
  ) {
    return true;
  }
  return (
    typeof subscriber.portalBadgeUnread === 'number' &&
    typeof subscriber.portalBadgeCoupon === 'number'
  );
}
