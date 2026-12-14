// app/api/ai/v1/events/[eventId]/shop-billings/route.ts
// AI編集: 出店者課金の状態確認（読み取り専用。初詣ベース移植 E5）。
// 出店者ごとの課金状態・支払い記録・入金合計を、管理画面の一覧
// （GET /api/events/[eventId]/shop-billings）と同じ内容で返す。
// 状態はローカル記録（Webhook で蓄積した Firestore）が正。応答前に
// 未払い分の Stripe 突き合わせ（lib/stripe-reconcile.ts）を行うのも
// 管理画面と同じ（Webhook が届かない場合の救済）。
// 応答には Stripe Connect の接続状態 stripeConnect（読み取り専用）も
// 含める。接続自体は主催者の操作で、AI からは行わない。
// 課金オプションが無効な契約では、管理画面と同じく 404 にして
// 機能の存在自体を隠す（契約の解決はイベントの所有者から行う）。
// Stripe の設定（キー登録・接続）は主催者の操作で、AI からは行わない。
import { NextResponse } from 'next/server';
import { db } from '@/lib/firebase-admin';
import { requireAiEditKey } from '@/lib/event-auth';
import { listExhibitors } from '@/lib/event-coupon';
import {
  findEnabledBillingOrganizer,
  listBillingPayments,
  listShopBillings,
  summarizePaymentsByMonth,
} from '@/lib/event-billing';
import { getConnectState, toConnectPublicState } from '@/lib/stripe-connect';
import { reconcileShopBillings } from '@/lib/stripe-reconcile';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;

  const organizer = await findEnabledBillingOrganizer(guard.event.ownerUid);
  if (!organizer) {
    return NextResponse.json({ error: '見つかりません' }, { status: 404 });
  }

  const exhibitors = await listExhibitors(eventId);
  let billings = await listShopBillings(db, eventId);
  // 未払い分の突き合わせ。状態が進んだら課金・支払い記録を読み直す。
  const reconciled = await reconcileShopBillings(
    db,
    organizer.contractId,
    billings,
  );
  if (reconciled.flipped > 0) {
    billings = await listShopBillings(db, eventId);
  }
  const [recentPayments, allPayments, connectState] = await Promise.all([
    listBillingPayments(db, eventId, 50),
    listBillingPayments(db, eventId, 1000),
    getConnectState(db, organizer.contractId),
  ]);
  const summary = summarizePaymentsByMonth(allPayments, new Date());

  return NextResponse.json({
    exhibitors: exhibitors.map((exhibitor) => ({
      id: exhibitor.id,
      name: exhibitor.name,
    })),
    billings,
    payments: recentPayments,
    summary: {
      currentMonthKey: summary.currentMonthKey,
      currentMonthTotal: summary.currentMonthTotal,
      previousMonthKey: summary.previousMonthKey,
      previousMonthTotal: summary.previousMonthTotal,
    },
    // Stripe Connect の接続状態（読み取り専用。アカウントIDは含めない）。
    stripeConnect: toConnectPublicState(connectState),
  });
}
