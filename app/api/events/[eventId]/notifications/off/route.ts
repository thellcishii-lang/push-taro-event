// app/api/events/[eventId]/notifications/off/route.ts
// 来場者本人がこのイベントのプッシュ通知をオフにする。
// 全トークンの解除とオフ状態（pushOptOut）の記録は lib/event-register.ts
// の disableEventPush が行う。再度オンにする場合は、登録バナーからの
// 明示的な有効化（register の source: 'explicit'）で解除される。
import { NextResponse } from 'next/server';
import { disableEventPush } from '@/lib/event-register';
import { memberIdFromRequest } from '@/lib/event-member-auth';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;

  const auth = await memberIdFromRequest(request);
  if ('error' in auth) return auth.error;

  const result = await disableEventPush(eventId, auth.memberId);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}
