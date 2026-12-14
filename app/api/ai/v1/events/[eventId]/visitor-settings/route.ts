// app/api/ai/v1/events/[eventId]/visitor-settings/route.ts
// 主催者の AI（チャット用 AI キー）向け来場者画面設定 API。
//
// EVENT には主催者の AI編集キー基盤がまだ無い（E5 で拡張予定）
// ため、E4 では主催者発行の既存キー（チャット用 AI キー、
// lib/chat-ai-key.ts）で認証し、帯の表示名の読み書きだけを開く。
// E5 で AI編集キーが入る際は、ガードをそちらへ寄せる想定。
//
// - GET: イベント名・表示名（設定値と帯に出る解決値）・
//   ホーム画面アイコン URL を返す。
// - PUT: bandDisplayName の変更。省略は現在値維持、null・空文字は
//   未設定（イベント名表示）に戻す。変更の作法（主催者へ
//   「表示名を変更しますか」と提案し、同意を得てから変える）は
//   ガイド（lib/visitor-settings-ai-guide.ts）が担う。
// ホーム画面アイコンの変更はこの API では受け付けない
// （主催者が設定画面で画像を選ぶ。GET では現在値を読める）。
import { NextResponse } from 'next/server';
import { requireAiChatKey } from '@/lib/chat-ai-key';
import { updateEvent } from '@/lib/event-store';
import {
  normalizeBandDisplayName,
  resolveBandDisplayName,
} from '@/lib/event';

export const dynamic = 'force-dynamic';

function settingsPayload(event: {
  name: string;
  bandDisplayName: string | null;
  appIconUrl: string | null;
}) {
  return {
    eventName: event.name,
    bandDisplayName: event.bandDisplayName,
    bandDisplayNameResolved: resolveBandDisplayName(
      event.bandDisplayName,
      event.name,
    ),
    appIconUrl: event.appIconUrl,
  };
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiChatKey(request, eventId);
  if ('error' in guard) return guard.error;
  return NextResponse.json(settingsPayload(guard.event));
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiChatKey(request, eventId);
  if ('error' in guard) return guard.error;

  if (guard.event.finalizedAt) {
    return NextResponse.json(
      { error: '終了処理済みのイベントは変更できません' },
      { status: 409 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'リクエスト形式が不正です' },
      { status: 400 },
    );
  }

  let bandDisplayName: string | null = guard.event.bandDisplayName;
  try {
    if (body.bandDisplayName !== undefined) {
      bandDisplayName = normalizeBandDisplayName(body.bandDisplayName);
    }
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : '表示名の形式が不正です',
      },
      { status: 400 },
    );
  }

  const changes: string[] = [];
  if (guard.event.bandDisplayName !== bandDisplayName) {
    changes.push(
      bandDisplayName
        ? `来場者トップの表示名を「${bandDisplayName}」に変更しました`
        : '来場者トップの表示名を未設定（イベント名表示）に戻しました',
    );
  }

  if (changes.length > 0) {
    await updateEvent(eventId, { bandDisplayName });
  }

  return NextResponse.json({
    ok: true,
    changes,
    ...settingsPayload({ ...guard.event, bandDisplayName }),
  });
}
