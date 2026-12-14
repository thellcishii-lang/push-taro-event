// app/api/events/[eventId]/public/route.ts
// 来場者向けの公開情報。登録前の来場者が見るため認証なしで返すが、
//返すのは表示に必要な最小項目だけ（所有者uidなどは出さない）。
import { NextResponse } from 'next/server';
import { getEvent } from '@/lib/event-store';
import { eventChatVisible } from '@/lib/event-chat-settings';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const event = await getEvent(eventId);
  if (!event) {
    return NextResponse.json({ error: 'イベントが見つかりません' }, { status: 404 });
  }
  return NextResponse.json({
    event: {
      name: event.name,
      startDate: event.startDate,
      endDate: event.endDate,
      status: event.status,
      resetMode: event.resetMode,
      defaultLocale: event.defaultLocale,
      // 入場用QRの取り込みが有効かどうか（来場者画面の表示制御に使う）
      admissionQrEnabled: event.admissionQrEnabled,
      // 主催者リンク（最大3件、タイトル付きで来場者画面に表示する）
      links: event.links,
      // 帯の表示名（未設定は null。来場者画面はイベント名に倒す）
      bandDisplayName: event.bandDisplayName,
      // ホーム画面アイコン（未設定は null。既定アイコンになる）
      appIconUrl: event.appIconUrl,
      // チャットボタンを来場者画面に出すかどうか（マスター・表示・機能の合成）
      chatVisible: eventChatVisible(event.chat),
    },
  });
}
