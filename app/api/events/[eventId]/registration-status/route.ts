// app/api/events/[eventId]/registration-status/route.ts
// 来場者本人のプッシュ購読が有効かどうかを返す。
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
  // pushEnabled は、本人の実際の購読（トークン）の有無。画面は現在の
  // 開き方ではなくこちらで「通知が有効か」を表示する。
  return NextResponse.json({
    registered: result.registered,
    pushEnabled: result.pushEnabled,
    memberId: auth.memberId,
  });
}
