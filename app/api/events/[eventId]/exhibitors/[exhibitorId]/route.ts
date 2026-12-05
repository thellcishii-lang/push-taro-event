// app/api/events/[eventId]/exhibitors/[exhibitorId]/route.ts
// 主催者向け: 出店者の登録情報（名前・メールアドレス）の編集と削除。
// 間違えて登録した出店者を直したり消したりするためのもの。
// - 編集（PATCH）: 検証は登録と同じ。メールが他の出店者と重なれば 409。
//   パスワード（アクセスコード）は変わらない。メールを変えると
//   ログイン ID が新しいメールになる。
// - 削除（DELETE）: クーポン・取得/消込記録・出店者課金の記録がある
//   出店者は履歴を守るため削除できない（409 で理由を返す）。
import { NextResponse } from 'next/server';
import { requireEventOwner } from '@/lib/event-auth';
import { listExhibitors } from '@/lib/event-coupon';
import {
  ExhibitorAccessError,
  deleteExhibitorRecord,
  updateExhibitorProfile,
} from '@/lib/exhibitor-access';

export const dynamic = 'force-dynamic';

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ eventId: string; exhibitorId: string }> },
) {
  const { eventId, exhibitorId } = await params;
  const guard = await requireEventOwner(request, eventId);
  if ('error' in guard) return guard.error;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'リクエスト形式が不正です' }, { status: 400 });
  }
  const name = typeof body.name === 'string' ? body.name : '';
  const email = typeof body.email === 'string' ? body.email : '';

  try {
    const result = await updateExhibitorProfile({
      eventId,
      exhibitorId,
      name,
      email,
    });
    const exhibitors = await listExhibitors(eventId);
    const exhibitor = exhibitors.find((e) => e.id === result.exhibitorId) ?? {
      id: result.exhibitorId,
      name: result.name,
      email: result.email,
      hasAccessCode: false,
      lang: guard.event.defaultLocale,
    };
    return NextResponse.json({ exhibitor });
  } catch (error) {
    if (error instanceof ExhibitorAccessError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json(
      { error: '出店者の更新に失敗しました' },
      { status: 500 },
    );
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ eventId: string; exhibitorId: string }> },
) {
  const { eventId, exhibitorId } = await params;
  const guard = await requireEventOwner(request, eventId);
  if ('error' in guard) return guard.error;

  try {
    await deleteExhibitorRecord({ eventId, exhibitorId });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof ExhibitorAccessError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json(
      { error: '出店者の削除に失敗しました' },
      { status: 500 },
    );
  }
}
