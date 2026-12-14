// app/api/ai/v1/events/[eventId]/shop-billings/[exhibitorId]/route.ts
// AI編集: 出店者課金の発行（支払いページ URL の発行。初詣ベース移植 E5）。
// 管理画面の発行とまったく同じ検証・ガードを通す: 主催者の Stripe で
// Checkout の URL を発行する。カード情報は Stripe のホスト型ページで
// 扱い、このアプリには一切触れない。支払い自体は出店者がそのページで
// 行う（AI が支払うことはない）。
// 既にサブスクリプションがある出店者と、一括払いが支払い済みの
// 出店者には再発行しない（409）。
// 発行はお金の操作のため、主催者の確認（confirmed: true）が
// 無ければ実行しない。発行した URL は課金レコードに保存され、
// 管理画面にも表示される。編集履歴の要約には URL を含めない。
// 課金オプションが無効な契約では 404 にして存在自体を隠す。
import { NextResponse } from 'next/server';
import { db } from '@/lib/firebase-admin';
import { requireAiEditKey } from '@/lib/event-auth';
import { getExhibitor } from '@/lib/event-coupon';
import {
  findEnabledBillingOrganizer,
  getShopBilling,
  parseBillingAmount,
  parseBillingType,
  startShopBilling,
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

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: 'リクエスト形式が不正です' },
      { status: 400 },
    );
  }
  const amount = parseBillingAmount(body.amount);
  if (!amount.ok) {
    return NextResponse.json({ error: amount.error }, { status: 400 });
  }
  const billingType = parseBillingType(body.billingType);
  if (!billingType.ok) {
    return NextResponse.json({ error: billingType.error }, { status: 400 });
  }

  const exhibitor = await getExhibitor(eventId, exhibitorId);
  if (!exhibitor) {
    return NextResponse.json(
      { error: '出店者が見つかりません' },
      { status: 404 },
    );
  }

  const existing = await getShopBilling(db, eventId, exhibitorId);
  if (existing?.stripeSubscriptionId && existing.status !== 'canceled') {
    return NextResponse.json(
      {
        error:
          'この出店者には既にサブスクリプションがあります。金額を変更する場合は解約してから再度お作りください',
      },
      { status: 409 },
    );
  }
  if (existing?.status === 'paid') {
    return NextResponse.json(
      {
        error:
          'この出店者は一括払いが支払い済みです。新しい課金は発行できません',
      },
      { status: 409 },
    );
  }

  if (body.confirmed !== true) {
    const typeLabel =
      billingType.value === 'subscription' ? '月額' : '一括';
    const summary = `出店者課金を発行します（「${exhibitor.name}」・${typeLabel} ${amount.value}円）`;
    return NextResponse.json(
      {
        error:
          '出店者課金の発行はお金の操作のため、主催者の確認が必要です。出店者名と金額を主催者に提示して確認を取り、confirmed: true を付けて再送してください。',
        confirmationRequired: true,
        pendingBilling: {
          exhibitorId,
          exhibitorName: exhibitor.name,
          amount: amount.value,
          billingType: billingType.value,
        },
        summary,
      },
      { status: 409 },
    );
  }

  try {
    const result = await startShopBilling(db, {
      contractId: organizer.contractId,
      eventId,
      exhibitorId,
      exhibitorName: exhibitor.name,
      amount: amount.value,
      billingType: billingType.value,
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        { status: result.status },
      );
    }
    const typeLabel =
      billingType.value === 'subscription' ? '月額' : '一括';
    const summary = `出店者課金を発行しました（「${exhibitor.name}」・${typeLabel} ${amount.value}円）`;
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: 'create',
      target: 'shop-billings',
      summary,
    });
    return NextResponse.json({
      ok: true,
      billing: result.billing,
      checkoutUrl: result.checkoutUrl,
      summary,
    });
  } catch {
    return NextResponse.json(
      { error: 'Stripeとの通信に失敗しました。時間をおいて再度お試しください' },
      { status: 502 },
    );
  }
}
