// app/api/ai/v1/events/[eventId]/exhibitors/[exhibitorId]/route.ts
// AI編集: 出店者1件の取得・基本情報の編集・削除（初詣ベース移植 E5）。
// 編集・削除は管理画面とまったく同じ経路
// （updateExhibitorProfile / deleteExhibitorRecord）を通す:
// - 編集（PATCH）: アクセスコードには触れない。メールが他の出店者と
//   競合したら 409。パスワード（アクセスコード）の再発行は管理画面
//   だけ（送ると 400）。
// - 削除（DELETE）: クーポン・取得/消込記録・出店者課金の記録がある
//   出店者は 409 で拒否する。取り消せない操作のため、主催者の確認
//   （confirmed: true）が無ければ実行しない。
import { NextResponse } from 'next/server';
import { requireAiEditKey } from '@/lib/event-auth';
import {
  getExhibitor,
  listExhibitors,
  updateExhibitorLpPage,
} from '@/lib/event-coupon';
import {
  normalizeLpPageInput,
  type ExhibitorLpPage,
  type ExhibitorPageStyle,
} from '@/lib/event-lp-page';
import {
  ExhibitorAccessError,
  deleteExhibitorRecord,
  updateExhibitorProfile,
} from '@/lib/exhibitor-access';
import { recordAiEditLog } from '@/lib/event-ai-edit';
import { toAiExhibitor } from '../route';

export const dynamic = 'force-dynamic';

async function loadExhibitor(eventId: string, exhibitorId: string) {
  return getExhibitor(eventId, exhibitorId);
}

function notFound() {
  return NextResponse.json(
    {
      error:
        'その出店者は見つかりません。先に出店者の一覧を取得して、idを確認してください。',
    },
    { status: 404 },
  );
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string; exhibitorId: string }> },
) {
  const { eventId, exhibitorId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;
  const exhibitor = await loadExhibitor(eventId, exhibitorId);
  if (!exhibitor) return notFound();
  return NextResponse.json({ exhibitor: toAiExhibitor(exhibitor) });
}

export async function PATCH(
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

  const exhibitor = await loadExhibitor(eventId, exhibitorId);
  if (!exhibitor) return notFound();

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: 'リクエスト形式が不正です。JSONで送ってください。' },
      { status: 400 },
    );
  }
  // アクセスコード（パスワード）の再発行・変更は管理画面だけ
  if (
    body.password !== undefined ||
    body.accessCode !== undefined ||
    body.reissuePassword !== undefined
  ) {
    return NextResponse.json(
      {
        error:
          '出店者のパスワード（アクセスコード）の再発行はAI編集ではできません。管理画面で再発行してください。',
      },
      { status: 400 },
    );
  }
  const name =
    typeof body.name === 'string' ? body.name : exhibitor.name;
  const email =
    typeof body.email === 'string' ? body.email : (exhibitor.email ?? '');
  const touchesProfile = body.name !== undefined || body.email !== undefined;
  const touchesLp = body.lpPage !== undefined || body.pageStyle !== undefined;
  if (!touchesProfile && !touchesLp) {
    return NextResponse.json(
      {
        error:
          '変更項目がありません。name・email・lpPage・pageStyle のいずれかを指定してください。',
      },
      { status: 400 },
    );
  }

  // LPページの検証とゲート（pageStyle 'lp' は必須スロットが揃ったときだけ）
  let lpPage: ExhibitorLpPage | null | undefined;
  if (body.lpPage !== undefined) {
    try {
      lpPage = normalizeLpPageInput(body.lpPage);
    } catch (error) {
      return NextResponse.json(
        {
          error:
            error instanceof Error ? error.message : 'LPページの形式が不正です',
        },
        { status: 400 },
      );
    }
  }
  let pageStyle: ExhibitorPageStyle | undefined;
  if (body.pageStyle !== undefined) {
    if (body.pageStyle !== 'standard' && body.pageStyle !== 'lp') {
      return NextResponse.json(
        { error: "pageStyle は 'standard' または 'lp' で指定してください" },
        { status: 400 },
      );
    }
    pageStyle = body.pageStyle;
  }
  if (touchesLp) {
    const lpResult = await updateExhibitorLpPage(
      eventId,
      exhibitorId,
      { lpPage, pageStyle },
      exhibitor,
    );
    if (!lpResult.ok) {
      return NextResponse.json(
        {
          error: `LP風で公開するには必須スロットが不足しています: ${lpResult.lpMissing.join('・')}。不足分を出店者に聞いて lpPage を埋めてから、もう一度 pageStyle: 'lp' を送ってください。`,
          lpMissing: lpResult.lpMissing,
        },
        { status: 400 },
      );
    }
  }

  try {
    if (touchesProfile) {
      await updateExhibitorProfile({ eventId, exhibitorId, name, email });
    }
    const exhibitors = await listExhibitors(eventId);
    const updated = exhibitors.find((e) => e.id === exhibitorId);
    const summary = `出店者の基本情報を更新しました（「${updated?.name ?? name}」）`;
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: 'update',
      target: 'exhibitors',
      summary,
    });
    return NextResponse.json({
      exhibitor: updated ? toAiExhibitor(updated) : null,
      summary,
    });
  } catch (error) {
    if (error instanceof ExhibitorAccessError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    return NextResponse.json(
      { error: '出店者の更新に失敗しました。時間をおいて再試行してください。' },
      { status: 500 },
    );
  }
}

export async function DELETE(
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

  const exhibitor = await loadExhibitor(eventId, exhibitorId);
  if (!exhibitor) return notFound();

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
    const summary = `出店者を削除します（「${exhibitor.name}」）`;
    return NextResponse.json(
      {
        error:
          '出店者の削除は取り消せないため、主催者の確認が必要です。出店者名を主催者に提示して確認を取り、confirmed: true を付けて再送してください。',
        confirmationRequired: true,
        pendingExhibitor: toAiExhibitor(exhibitor),
        summary,
      },
      { status: 409 },
    );
  }

  try {
    await deleteExhibitorRecord({ eventId, exhibitorId });
    const summary = `出店者を削除しました（「${exhibitor.name}」）`;
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: 'delete',
      target: 'exhibitors',
      summary,
    });
    return NextResponse.json({ ok: true, summary });
  } catch (error) {
    if (error instanceof ExhibitorAccessError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    return NextResponse.json(
      { error: '出店者の削除に失敗しました。時間をおいて再試行してください。' },
      { status: 500 },
    );
  }
}
