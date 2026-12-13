// app/api/ai/v1/events/[eventId]/shop-billings/route.ts
// AI編集: 出店者課金の状態確認（読み取り専用。初詣ベース移植 E5）。
// 出店者ごとの課金状態・支払い記録・入金合計を、管理画面の一覧
// （GET /api/events/[eventId]/shop-billings）と同じ内容で返す。
// 状態はローカル記録（Webhook で蓄積した Firestore）が正で、
// Stripe API へは問い合わせない（管理画面と同じ）。
// 課金オプションが無効な契約では、管理画面と同じく 404 にして
// 機能の存在自体を隠す（契約の解決はイベントの所有者から行う）。
// Stripe の設定（キー登録）は主催者の操作で、AI からは行わない。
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

  const [exhibitors, billings, recentPayments, allPayments] =
    await Promise.all([
      listExhibitors(eventId),
      listShopBillings(db, eventId),
      listBillingPayments(db, eventId, 50),
      listBillingPayments(db, eventId, 1000),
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
  });
}
