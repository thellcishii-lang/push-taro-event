// lib/event-setup-status.ts
// ガイド付きセットアップ用の「セットアップ状況」導出（純粋関数）。
//
// 主催者が AI を連携した直後、AI が「まず何からやるか」を判断できるよう、
// イベントの実データからセットアップ項目ごとの完了／未完了を導く。
// AI は未完了の項目を順に質問し、答えを既存の編集 API で書き込み、
// 画像はチャットで受け取って画像アップロード API 経由で置く。
// 項目の並びが、そのまま質問の順番になる。
//
// EVENT の項目は EVENT の実機能に合わせる（特設サイト・おみくじ・
// ガチャ・広告は EVENT に無いため対象外。プッシュは下書きが無く
// 予約時刻（scheduledAt）が必須のため、項目は「プッシュ予約」とする）。

import type { EventConfig } from './event';

export type SetupItemStatus = 'done' | 'missing';

/** 項目の進め方。ai = AI が編集 API で書ける / console = 主催者の管理画面操作が要る / image = 画像の受け渡しが要る。 */
export type SetupItemVia = 'ai' | 'console' | 'image';

export interface SetupItem {
  key: string;
  label: string;
  status: SetupItemStatus;
  /** 必須項目かどうか。任意項目は未完了でも next の優先度が下がる。 */
  required: boolean;
  via: SetupItemVia;
  /** 現在の状態の短い説明（件数や設定値など）。 */
  detail: string;
  /** 未完了のときに何が必要か（AI が主催者に聞くこと・やること）。 */
  hint: string;
}

export interface SetupCounts {
  exhibitors: number;
  coupons: number;
  activeCoupons: number;
  infoPdfs: number;
  pushScheduled: number;
  /** 出店者課金オプションが有効か（主催者レコードの billingOptionEnabled）。 */
  billingOptionEnabled: boolean;
}

export interface SetupStatus {
  items: SetupItem[];
  /** 次に進めるべき項目（必須の未完了を優先）。全て完了なら null。 */
  next: SetupItem | null;
  progress: { done: number; total: number; requiredDone: number; requiredTotal: number };
  /** 主催者に見せる画面へのリンク（プレビュー・管理画面）。 */
  links: { visitor: string; console: string };
}

/**
 * イベントの実データと件数から、セットアップ状況を導く。
 * origin は主催者に見せるリンク組み立て用（このアプリの公開オリジン）。
 */
export function deriveSetupStatus(
  event: EventConfig,
  counts: SetupCounts,
  origin: string,
): SetupStatus {
  const root = origin.replace(/\/+$/, '');
  const displayName = event.bandDisplayName?.trim() ?? '';

  const items: SetupItem[] = [
    {
      key: 'name',
      label: 'イベント名',
      status: event.name.trim().length > 0 ? 'done' : 'missing',
      required: true,
      via: 'ai',
      detail:
        event.name.trim().length > 0
          ? `「${event.name}」${displayName ? `（表示名: ${displayName}）` : ''}`
          : '未設定',
      hint: 'イベント名を聞いて、イベント設定（name）に入れてください。来場者トップの表示名は次の項目で決めます。',
    },
    {
      key: 'period',
      label: '開催期間',
      status:
        event.startDate.trim().length > 0 && event.endDate.trim().length > 0
          ? 'done'
          : 'missing',
      required: true,
      via: 'ai',
      detail: `${event.startDate} 〜 ${event.endDate}`,
      hint: '開催期間（開始日と終了日）を聞いて、イベント設定（startDate / endDate）に入れてください。終了日を過ぎると来場者データの消去（終了処理）が始まるので、日付は主催者に確認してから保存してください。',
    },
    {
      key: 'displayName',
      label: '来場者トップの表示名',
      status: displayName.length > 0 ? 'done' : 'missing',
      required: false,
      via: 'ai',
      detail: displayName.length > 0 ? displayName : '未設定（イベント名がそのまま出ます）',
      hint: '表示名の候補をイベント名からAIが提案し、主催者に選んでもらってください。決まったら来場者画面設定の bandDisplayName に入れてください。',
    },
    {
      key: 'appIcon',
      label: 'ホーム画面アイコン',
      status: event.appIconUrl ? 'done' : 'missing',
      required: false,
      via: 'image',
      detail: event.appIconUrl ? '設定済み' : '未設定（共通の既定アイコンが出ます）',
      hint: '主催者に「ホーム画面アイコンに使う画像をこのチャットに送ってください」と頼み、受け取った画像を画像アップロード API でアップロードして、返った URL を来場者画面設定の appIconUrl に入れてください。置いたらプレビューのリンクを見せてください。',
    },
    {
      key: 'links',
      label: '主催者リンク',
      status: event.links.length > 0 ? 'done' : 'missing',
      required: false,
      via: 'ai',
      detail: `${event.links.length} 件`,
      hint: '来場者に見せたいリンク（公式サイト・アクセス案内など）があれば、タイトルと URL を聞いてイベント設定の links に入れてください（最大3件）。',
    },
    {
      key: 'infoPdfs',
      label: '案内PDF',
      status: counts.infoPdfs > 0 ? 'done' : 'missing',
      required: false,
      via: 'console',
      detail: `${counts.infoPdfs} 件`,
      hint: '会場案内などの PDF があるか聞いてください。PDF の登録は管理画面で行います（AI ではアップロードできません）。管理画面への直行リンクと、押すボタンを1手順ずつ案内してください。',
    },
    {
      key: 'exhibitors',
      label: '出店者の登録',
      status: counts.exhibitors > 0 ? 'done' : 'missing',
      required: true,
      via: 'ai',
      detail: `${counts.exhibitors} 件`,
      hint: '出店するお店の名前とメールアドレスを聞いてください。登録は確認カードで主催者の明示的な承認を得てから行い、発行されたログイン情報はそのまま正確に伝えてください。お店のアイコン画像もチャットで受け取り、アップロードして chatIconUrl に置けます。',
    },
    {
      key: 'coupons',
      label: 'クーポン',
      status: counts.coupons > 0 ? 'done' : 'missing',
      required: true,
      via: 'ai',
      detail: `${counts.coupons} 件（公開中 ${counts.activeCoupons} 件）`,
      hint: '最初のお店のクーポン内容（タイトル・説明）を聞いてください。作成は内容を提示して確認を取ってから行います（作ったその場で公開されます）。EVENT のクーポンに画像はありません（タイトル・説明・キーワードだけです）。',
    },
    {
      key: 'admissionQr',
      label: '入場用QR',
      status: event.admissionQrEnabled ? 'done' : 'missing',
      required: false,
      via: 'ai',
      detail: event.admissionQrEnabled ? '有効' : '無効',
      hint: '既存の事前登録・チケットシステムの入場用QRを来場者が取り込めるようにするか聞いてください。使う場合はイベント設定の admissionQrEnabled をオンにしてください。',
    },
    {
      key: 'chat',
      label: 'チャット設定',
      status: event.chat.enabled ? 'done' : 'missing',
      required: false,
      via: 'ai',
      detail: event.chat.enabled ? '有効' : '無効',
      hint: '問い合わせチャット・オープンチャットを使うか聞いてください。使う場合はチャット設定 API でオンにし、来場者画面への表示と相手ペアごとの機能を主催者と決めてください。',
    },
    {
      key: 'shopBilling',
      label: '出店者課金',
      status: counts.billingOptionEnabled ? 'done' : 'missing',
      required: false,
      via: 'console',
      detail: counts.billingOptionEnabled ? '課金オプション有効' : '課金オプション無効',
      hint: '出店料などを出店者から集めるか聞いてください。Stripe の接続と課金オプションの手続きは主催者本人の操作です（AI では代行できません）。管理画面への直行リンクと、押すボタンを1手順ずつ案内してください。',
    },
    {
      key: 'pushReservation',
      label: 'プッシュ予約',
      status: counts.pushScheduled > 0 ? 'done' : 'missing',
      required: false,
      via: 'ai',
      detail: `予約 ${counts.pushScheduled} 件`,
      hint: '最初の案内プッシュの文面と送信時刻を聞いて、予約として保存してください。EVENT のプッシュには下書きが無く、送信時刻（scheduledAt）が必須です。文面と時刻は保存前に主催者に提示して確認を取ってください。',
    },
    {
      key: 'publish',
      label: '公開（開催中にする）',
      status: event.status === 'live' ? 'done' : 'missing',
      required: true,
      via: 'ai',
      detail:
        event.status === 'live'
          ? '開催中'
          : event.status === 'ended'
            ? '終了'
            : '下書き（未公開）',
      hint: '必須項目がそろったら、来場者画面のプレビューを主催者に見せて最終確認を行い、主催者の確認を得てからイベント設定の status を live にして公開してください。公開の判断は主催者が行います。',
    },
  ];

  const requiredItems = items.filter((item) => item.required);
  const next =
    items.find((item) => item.required && item.status === 'missing') ??
    items.find((item) => item.status === 'missing') ??
    null;

  return {
    items,
    next,
    progress: {
      done: items.filter((item) => item.status === 'done').length,
      total: items.length,
      requiredDone: requiredItems.filter((item) => item.status === 'done').length,
      requiredTotal: requiredItems.length,
    },
    links: {
      visitor: `${root}/e/${encodeURIComponent(event.id)}`,
      console: `${root}/event-admin?edit=${encodeURIComponent(event.id)}`,
    },
  };
}
