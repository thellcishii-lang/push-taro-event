// app/ai-connect/[key]/route.ts
// AI連携URL（/ai-connect/{token}）。キー発行時に画面へ出るURLで、
// 主催者（出店者も同じ）はこれをコピーして自分の AI に渡す。
// AI が開くと、説明・実イベントID入りのベースURL・キー・最初の一手が
// 返る。text/plain ではガイド全文入り、HTMLを求める取得
// （Accept: text/html）ではガイド全文を載せない軽いHTMLを返す
// （大きな平文本文を取得側が読み切れず失敗する形を避ける。
// ガイドは公開URLで案内し、そちらは再取得できる）。
// URLを開けないAI向けには、画面側に接続メッセージの予備表示がある。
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
import {
  buildAiConnectPage,
  buildAiConnectSummary,
} from '@/lib/event-ai-edit-guide';
import {
  buildExhibitorAiConnectPage,
  buildExhibitorAiConnectSummary,
} from '@/lib/exhibitor-ai-guide';
import { resolveAppOrigin } from '@/lib/app-origin';

export const dynamic = 'force-dynamic';

const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  Vary: 'Accept',
} as const;

const NOT_FOUND_BODY = [
  'この連携URLは使えません。',
  '一度開かれているか、発行から24時間を過ぎているか、キーが失効している可能性があります。',
  '発行した人に、新しいAI連携URLを発行して渡し直してもらってください。',
  '',
].join('\n');

function plain(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * HTMLを求める取得向けの軽い応答。本文は接続情報だけの平文を
 * <pre> に入れた最小のHTMLで、抽出側がそのまま読める形にする。
 * noindex / no-store / no-referrer は平文応答と同じ。
 */
function htmlPage(text: string): Response {
  const body = [
    '<!doctype html>',
    '<html lang="ja">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="robots" content="noindex, nofollow">',
    '<meta name="referrer" content="no-referrer">',
    '<title>Push-taro EVENT AI接続</title>',
    '</head>',
    '<body>',
    `<pre>${escapeHtml(text)}</pre>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
  return new Response(body, {
    status: 200,
    headers: { ...BASE_HEADERS, 'Content-Type': 'text/html; charset=utf-8' },
  });
}

/** Accept が HTML を求めているか（ブラウザ・HTML抽出型の取得）。 */
function wantsHtml(request: Request): boolean {
  const accept = request.headers.get('accept') ?? '';
  return /(^|,)\s*text\/html\s*(;|,|$)/i.test(accept);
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
    // 消費は形式によらずこの1回だけ。404は形式によらず同じ平文。
    if (consumed.kind === 'organizer') {
      const input = {
        origin,
        eventId: consumed.eventId,
        key: consumed.key,
      };
      return wantsHtml(request)
        ? htmlPage(buildAiConnectSummary(input))
        : plain(buildAiConnectPage(input), 200);
    }
    const input = {
      origin,
      eventId: consumed.eventId,
      key: consumed.key,
    };
    return wantsHtml(request)
      ? htmlPage(buildExhibitorAiConnectSummary(input))
      : plain(buildExhibitorAiConnectPage(input), 200);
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
