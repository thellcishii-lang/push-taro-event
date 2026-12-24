// app/api/ai/v1/me/setup-status/route.ts
// 出店者の自分専用キー: ガイド付きセットアップ用のセットアップ状況
// （読み取り専用）。主催者側 /events/{eventId}/setup-status と同じ形
// （items / next / progress / summary）で、AI が連携直後に
// 「まず何からやるか」を判断できる入口にする。対象はキーが指す
// 出店者本人のレコードだけ（他社・イベント設定は出さない）。
// 連携URL形式では {連携URL}/setup-status、ヘッダー形式では
// GET /api/ai/v1/me/setup-status で叩く。
import { NextResponse } from 'next/server';
import { requireExhibitorAiKey } from '@/lib/event-auth';
import { listCoupons } from '@/lib/event-coupon';
import { missingLpSlots } from '@/lib/event-lp-page';
import type { SetupItem } from '@/lib/event-setup-status';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const guard = await requireExhibitorAiKey(request);
  if ('error' in guard) return guard.error;
  const { eventId, exhibitor, event } = guard;

  const coupons = (await listCoupons(eventId)).filter(
    (coupon) => coupon.exhibitorId === exhibitor.id,
  );
  const lpMissing = missingLpSlots(exhibitor.lpPage);

  const items: SetupItem[] = [
    {
      key: 'chatComment',
      label: 'チャットのひとこと',
      status: exhibitor.chatComment.trim() ? 'done' : 'missing',
      required: true,
      via: 'ai',
      detail: exhibitor.chatComment.trim() || '未設定',
      hint: '店のひとこと（60文字まで）を聞いて、プロフィール（chatComment）に入れてください。',
    },
    {
      key: 'chatIconUrl',
      label: 'アイコン画像',
      status: exhibitor.chatIconUrl ? 'done' : 'missing',
      required: true,
      via: 'image',
      detail: exhibitor.chatIconUrl ? '設定済み' : '未設定（既定の絵文字が出ます）',
      hint: '出店者に「アイコンに使う画像をこのチャットに送ってください」と頼み、画像アップロード API でアップロードして、返った URL をプロフィール（chatIconUrl）に入れてください。',
    },
    {
      key: 'coupons',
      label: '自社クーポン',
      status: coupons.length > 0 ? 'done' : 'missing',
      required: true,
      via: 'ai',
      detail: `${coupons.length} 件`,
      hint: 'クーポンの内容（タイトル・説明）を聞いて提示し、確認を取ってから作成してください（作ったその場で来場者に公開されます）。',
    },
    {
      key: 'lpPage',
      label: 'LP風ページの必須スロット',
      status: lpMissing.length === 0 ? 'done' : 'missing',
      required: false,
      via: 'ai',
      detail:
        lpMissing.length === 0
          ? 'そろっています'
          : `不足: ${lpMissing.join('・')}`,
      hint: 'まず出店者に「LP風にしますか」と聞いてください。する場合は不足スロット（価格・営業時間・出店場所などの事実）を質問して聞き取り、プロフィール（lpPage）を埋めてください。',
    },
  ];

  const requiredItems = items.filter((item) => item.required);
  const progress = {
    done: items.filter((item) => item.status === 'done').length,
    total: items.length,
    requiredDone: requiredItems.filter((item) => item.status === 'done')
      .length,
    requiredTotal: requiredItems.length,
  };
  const next =
    requiredItems.find((item) => item.status === 'missing') ??
    items.find((item) => item.status === 'missing') ??
    null;

  return NextResponse.json({
    event: { id: eventId, name: event.name },
    exhibitor: { id: exhibitor.id, name: exhibitor.name },
    items,
    next,
    progress,
    lpMissing,
    couponCount: coupons.length,
    billingSuspended: exhibitor.billingSuspended,
    summary: next
      ? `セットアップは必須${progress.requiredTotal}項目中${progress.requiredDone}項目まで進んでいます。次は「${next.label}」です。`
      : 'セットアップ項目はすべて完了しています。',
  });
}
