// app/api/events/[eventId]/registration-status/route.ts
// 来場者本人が現在のリセット範囲で登録済みかどうかを返す。
// 端末認証のトークンから本人を特定する（登録 API と同じ方式）。
// 来場者ページは、登録済みの端末で開き直したときに登録フローを
// 出し直さないためにこの状態を確認する。あわせて本人キー
// （memberId）を返し、共通ポータルへの連携リンクに使う。
import { NextResponse } from 'next/server';
import { getVisitorRegistrationStatus } from '@/lib/event-register';
import { memberIdFromRequest } from '@/lib/event-member-auth';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;

  const auth = await memberIdFromRequest(request);
  if ('error' in auth) return auth.error;

  const result = await getVisitorRegistrationStatus(eventId, auth.memberId);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ registered: result.registered, memberId: auth.memberId });
}
