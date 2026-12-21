// lib/visitor-tiles.ts
// 来場者画面の上部タイル列の組み立てと開閉状態の純粋ロジック。
//
// タイルは2種類: 押すとタイル列の下に中身が展開する「セクション」
// タイルと、その場で動作する「アクション」タイル（チャットは
// オーバーレイを開く）。セクションはアコーディオン式で、同時に
// 開けるのは1つだけ（開いているタイルをもう一度押すと閉じる）。
//
// EVENT の機能に合わせた適応: スタンプ・レビュー・ログインボーナス・
// 広告は EVENT に無いため対象外。出店者はクーポンカタログの
// 出店者グループとして出す（カタログタイル）。
// 表示条件の判定と並び順はこのファイルが持ち、画面は描画だけを行う。

import type { UiTextKey } from './ui-text';

/** タイルの識別子。セクションタイルの開閉キーも兼ねる。 */
export type VisitorTileId =
  | 'my-coupons'
  | 'catalog'
  | 'notices'
  | 'chat'
  | 'qr'
  | 'pdf'
  | 'links'
  | 'language'
  | 'link';

/** タイルの補助行の種類。文言の組み立ては画面側（言語辞書）が行う。 */
export type VisitorTileMeta =
  | { type: 'count'; count: number }
  | { type: 'unread'; count: number }
  | { type: 'qrStored'; stored: boolean }
  | { type: 'none' };

export interface VisitorTile {
  id: VisitorTileId;
  /** 'section' は展開、'action' はその場で動作（チャットを開く等）。 */
  kind: 'section' | 'action';
  /** タイル上部の絵文字アイコン。 */
  icon: string;
  /** ラベルの言語辞書キー（lib/ui-text.ts）。 */
  labelKey: UiTextKey;
  meta: VisitorTileMeta;
}

/** タイルの表示判定に必要な画面側の状態。 */
export interface VisitorTileInput {
  /**
   * 会員向けセクションが見える状態か（ログイン済みで、登録中または
   * 登録完了）。登録前の画面では会員向けタイルは出さない。
   */
  memberVisible: boolean;
  /** 取得済みクーポンの件数。 */
  myClaimsCount: number;
  /** クーポンカタログの件数。 */
  couponsCount: number;
  /** お知らせの件数。 */
  noticesCount: number;
  /**
   * チャット入口を出せる状態か（登録完了＋チャット表示オン）。
   * フローティングボタンの表示条件と同じ。
   */
  chatAvailable: boolean;
  /** チャットの未読件数（補助行のバッジ表示用）。 */
  chatUnreadCount: number;
  /** 案内PDFの件数。 */
  infoPdfsCount: number;
  /** 主催者リンクの件数。 */
  linksCount: number;
  /** 入場用QRが有効か（memberVisible のときだけタイルになる）。 */
  admissionQrEnabled: boolean;
  /** 入場用QRを保存済みか（補助行の表示用）。 */
  admissionQrStored: boolean;
}

/**
 * 表示するタイルを並び順で返す。
 *
 * 並びは「日常の中心（取得済みクーポン・カタログ・お知らせ）→
 * チャット → 入場用QR → 案内（PDF・リンク）→ 言語」。
 * 言語タイルは常時出す（登録前でも言語を切り替えられるように）。
 * 案内PDF・主催者リンクも登録前から見える（従来の表示と同じ）。
 */
export function buildVisitorTiles(input: VisitorTileInput): VisitorTile[] {
  const tiles: VisitorTile[] = [];
  if (input.memberVisible && input.myClaimsCount > 0) {
    tiles.push({
      id: 'my-coupons',
      kind: 'section',
      icon: '🎫',
      labelKey: 'myCouponsTitle',
      meta: { type: 'count', count: input.myClaimsCount },
    });
  }
  if (input.memberVisible && input.couponsCount > 0) {
    tiles.push({
      id: 'catalog',
      kind: 'section',
      icon: '🎟️',
      labelKey: 'catalogTitle',
      meta: { type: 'count', count: input.couponsCount },
    });
  }
  if (input.memberVisible && input.noticesCount > 0) {
    tiles.push({
      id: 'notices',
      kind: 'section',
      icon: '📢',
      labelKey: 'noticesTitle',
      meta: { type: 'count', count: input.noticesCount },
    });
  }
  if (input.chatAvailable) {
    tiles.push({
      id: 'chat',
      kind: 'action',
      icon: '💬',
      labelKey: 'chatTitle',
      meta: { type: 'unread', count: input.chatUnreadCount },
    });
  }
  if (input.memberVisible && input.admissionQrEnabled) {
    tiles.push({
      id: 'qr',
      kind: 'section',
      icon: '🔳',
      labelKey: 'admissionQrTitle',
      meta: { type: 'qrStored', stored: input.admissionQrStored },
    });
  }
  if (input.infoPdfsCount > 0) {
    tiles.push({
      id: 'pdf',
      kind: 'section',
      icon: '📄',
      labelKey: 'infoTitle',
      meta: { type: 'count', count: input.infoPdfsCount },
    });
  }
  if (input.linksCount > 0) {
    tiles.push({
      id: 'links',
      kind: 'section',
      icon: '🔗',
      labelKey: 'linksTitle',
      meta: { type: 'count', count: input.linksCount },
    });
  }
  tiles.push({
    id: 'language',
    kind: 'section',
    icon: '🌐',
    labelKey: 'language',
    meta: { type: 'none' },
  });
  // 引き継ぎ・連携も常時出す（新しい端末・登録前でも引き継ぎの
  // 入口に届くように。2026-12-21 E2E で独立タイル化）
  tiles.push({
    id: 'link',
    kind: 'section',
    icon: '🔐',
    labelKey: 'linkTileTitle',
    meta: { type: 'none' },
  });
  return tiles;
}

/**
 * アコーディオン式の開閉。開いているタイルをもう一度押すと閉じ、
 * 別のタイルを押すと今のものが閉じて新しいものが開く。
 */
export function toggleTileSection(
  current: VisitorTileId | null,
  key: VisitorTileId,
): VisitorTileId | null {
  return current === key ? null : key;
}
