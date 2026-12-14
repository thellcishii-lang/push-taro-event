// app/api/ai/v1/events/[eventId]/shop-billings/[exhibitorId]/cancel/route.ts
// AI編集: 出店者課金の解約（初詣ベース移植 E5）。
// 管理画面の解約とまったく同じ経路（cancelShopBilling）を通し、
// Stripe 側のサブスクリプションも止める。解約はお金の操作のため、
// 主催者の確認（confirmed: true）が無ければ実行しない。
// 課金オプションが無効な契約では 404 にして存在自体を隠す。
import { NextResponse } from 'next/server';
import { db } from '@/lib/firebase-admin';
import { requireAiEditKey } from '@/lib/event-auth';
import { getExhibitor } from '@/lib/event-coupon';
import {
  cancelShopBilling,
  findEnabledBillingOrganizer,
  getShopBilling,
} from '@/lib/event-billing';
import { recordAiEditLog } from '@/lib/event-ai-edit';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ eventId: string; exhibitorId: string }> },
) {
  const { eventId, exhibitorId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;

  if (guard.event.finalizedAt) {
    return NextResponse.json(
      { error: '終了処理済みのイベントは変更できません' },
      { status: 409 },
    );
  }

  const organizer = await findEnabledBillingOrganizer(guard.event.ownerUid);
  if (!organizer) {
    return NextResponse.json({ error: '見つかりません' }, { status: 404 });
  }

  const exhibitor = await getExhibitor(eventId, exhibitorId);
  if (!exhibitor) {
    return NextResponse.json(
      { error: '出店者が見つかりません' },
      { status: 404 },
    );
  }
  const existing = await getShopBilling(db, eventId, exhibitorId);
  if (!existing || existing.status === 'canceled') {
    return NextResponse.json(
      { error: '解約できる課金がありません。' },
      { status: 409 },
    );
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await request.json();
    if (parsed && typeof parsed === 'object') {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    // body は任意。確認が無ければ下で止める。
  }
  if (body.confirmed !== true) {
    const summary = `出店者課金を解約します（「${exhibitor.name}」・現在の状態: ${existing.status}）`;
    return NextResponse.json(
      {
        error:
          '出店者課金の解約はお金の操作のため、主催者の確認が必要です。出店者名と現在の課金状態を主催者に提示して確認を取り、confirmed: true を付けて再送してください。',
        confirmationRequired: true,
        pendingBilling: {
          exhibitorId,
          exhibitorName: exhibitor.name,
          status: existing.status,
          billingType: existing.billingType,
          amount: existing.amount,
        },
        summary,
      },
      { status: 409 },
    );
  }

  const result = await cancelShopBilling(
    db,
    organizer.contractId,
    eventId,
    exhibitorId,
  );
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  const summary = `出店者課金を解約しました（「${exhibitor.name}」）`;
  await recordAiEditLog(eventId, {
    keyId: guard.keyId,
    keyLabel: guard.keyLabel,
    action: 'delete',
    target: 'shop-billings',
    summary,
  });
  return NextResponse.json({ ok: true, billing: result.billing, summary });
}
