// app/ai-connect/[key]/route.ts
// AI連携URL（/ai-connect/{token}）。キー発行時に画面へ出る1つのURLで、
// 主催者（出店者も同じ）はこれをコピーして自分の AI に渡すだけ。
// AI が開くと、説明（ガイド全文）・実イベントID入りのベースURL・
// キー・最初の一手が入った text/plain の Markdown が返る。
//
// 1回限り・24時間（2026-12-24 石井さん）:
// - URL内の値はキーそのものではなく別トークン（ptl_ 形、
//   lib/ai-connect-link.ts）。最初に成功した開封で消費され、
//   発行から24時間で期限切れになる。開封済み・期限切れ・
//   キー失効済みは、理由を区別せず同じ404の平文だけを返す
//   （イベントやキーの存在を漏らさない。提示された値も映さない）。
// - HEAD とプリフェッチ・プレビュー（Sec-Purpose / Purpose 等）では消費しない。
//   リンクプレビューや先読みで開封されてしまうのを防ぐ。
// - キー入りURLの旧形（pta_ / pte_）は開けない。
// - noindex / nofollow、Cache-Control: no-store、Referrer-Policy:
//   no-referrer で、検索・キャッシュ・参照元に残さない。
// - 開封だけではレート制限を消費せず、最終利用時刻も更新しない
//   （説明を読む行為はAPI利用ではない）。
import { consumeAiConnectLink } from '@/lib/ai-connect-link';
import { buildAiConnectPage } from '@/lib/event-ai-edit-guide';
import { buildExhibitorAiConnectPage } from '@/lib/exhibitor-ai-guide';
import { resolveAppOrigin } from '@/lib/app-origin';

export const dynamic = 'force-dynamic';

const HEADERS = {
  'Content-Type': 'text/plain; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
} as const;

const NOT_FOUND_BODY = [
  'この連携URLは使えません。',
  '一度開かれているか、発行から24時間を過ぎているか、キーが失効している可能性があります。',
  '発行した人に、新しいAI連携URLを発行して渡し直してもらってください。',
  '',
].join('\n');

function plain(body: string, status: number): Response {
  return new Response(body, { status, headers: HEADERS });
}

/** プリフェッチ・プリレンダーの先読みかどうか（消費してはいけない）。 */
function isPrefetchRequest(request: Request): boolean {
  const values = [
    request.headers.get('sec-purpose'),
    request.headers.get('purpose'),
    request.headers.get('x-purpose'),
    request.headers.get('x-moz'),
  ];
  return values.some(
    (value) =>
      typeof value === 'string' &&
      /prefetch|prerender|preview/i.test(value),
  );
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ key: string }> },
) {
  // 先読みでは開封しない（同じ404を返し、本当の開封を残す）。
  if (isPrefetchRequest(request)) {
    return plain(NOT_FOUND_BODY, 404);
  }
  const { key: rawToken } = await params;
  let token = '';
  try {
    token = decodeURIComponent(rawToken ?? '').trim();
  } catch {
    token = '';
  }
  // トークンの形から外れるものは照合せず同じ404に倒す
  // （発行トークンは ptl_ 形。空白や長すぎる値はトークンではない）。
  if (
    !token ||
    token.length > 200 ||
    /\s/.test(token) ||
    !token.startsWith('ptl_')
  ) {
    return plain(NOT_FOUND_BODY, 404);
  }

  // ベースURLは、AI がこのページを開いたのと同じ origin で組み立てる
  // （画面でコピーしたURLのホストと一致させる）。
  let origin = resolveAppOrigin();
  try {
    origin = new URL(request.url).origin;
  } catch {
    // request.url が読めない場合は公開 origin に倒す
  }

  try {
    const consumed = await consumeAiConnectLink(token);
    if (!consumed) {
      return plain(NOT_FOUND_BODY, 404);
    }
    if (consumed.kind === 'organizer') {
      return plain(
        buildAiConnectPage({
          origin,
          eventId: consumed.eventId,
          key: consumed.key,
        }),
        200,
      );
    }
    return plain(
      buildExhibitorAiConnectPage({ origin, key: consumed.key }),
      200,
    );
  } catch (error) {
    // トークンはログに残さない。詳細も本文に出さない。
    console.error(
      '[ai-connect] 接続情報の取得に失敗しました:',
      error instanceof Error ? error.message : 'unknown error',
    );
    return plain(
      'いま接続情報を取得できません。時間をおいて、もう一度このURLを開いてください。\n',
      503,
    );
  }
}

/** HEAD では開封しない（リンク確認・プレビュー対策）。 */
export async function HEAD() {
  return plain(NOT_FOUND_BODY, 404);
}
