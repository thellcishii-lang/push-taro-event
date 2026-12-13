// lib/visitor-settings-ai-guide.ts
// 主催者の AI（チャット用 AI キーで接続）向け、来場者画面設定の
// 接続ガイド（初詣ベース移植 E4）。
//
// EVENT には主催者の AI編集ガイド全体がまだ無い（E5 で入る想定）
// ため、E4 では来場者画面設定（帯の表示名・ホーム画面アイコン）
// の章を独立したガイドとして用意し、
// GET /api/ai/v1/events/[eventId]/visitor-settings/guide で配信する。
// E5 で主催者ガイドが入る際は、この章をその中へ取り込む想定。
//
// ガイドは接続した AI が読む文章。エンドポイントの URL は
// origin と eventId から組み立てる（純粋関数）。

/** 来場者画面設定の AI 向けガイド本文を組み立てる（純粋関数）。 */
export function buildVisitorSettingsAiGuide(
  origin: string,
  eventId: string,
): string {
  const root = origin.replace(/\/+$/, '');
  const settings = `${root}/api/ai/v1/events/${eventId}/visitor-settings`;
  return `# 来場者画面の設定（帯の表示名・ホーム画面アイコン）

主催者の AI キー（チャット設定で発行された \`ptc_\` 形のキー）で
接続した AI は、来場者画面の設定を読み書きできます。
すべてのリクエストに、ヘッダ \`X-AI-Key: ＜主催者から受け取ったキー＞\`
を付けてください。

## 帯の表示名（bandDisplayName）

来場者画面の一番上にはイベント名が出て、その下の帯（ヒーロー）には
「表示名」が出ます。表示名は主催者が設定する名前で、未設定
（\`null\`）の間は帯にもイベント名が出るため、今は両方とも同じ
名前になっています（主催者は設定を忘れていることが多いので、
知っておいてください）。

- 読み取り: GET ${settings}
  応答には \`eventName\`（イベント名）、\`bandDisplayName\`
  （設定値。未設定は \`null\`）、\`bandDisplayNameResolved\`
  （帯に実際に出ている名前）、\`appIconUrl\`（ホーム画面
  アイコンの画像URL。未設定は \`null\`）が入ります。
- 変更: PUT ${settings} に \`{ "bandDisplayName": "新しい名前" }\`
  を送ります（60文字まで。改行は空白に寄せられます）。
  \`null\` を送ると未設定＝イベント名表示に戻ります。
  PUT で \`bandDisplayName\` を省略すると現在値を維持します。

主催者と話す中で、帯の名前を会場名や通称などに変えた方が
良さそうなら、「表示名を変更しますか」と提案し、主催者が
同意したら変更してください。同意なしに勝手に変えないでください。

## ホーム画面アイコン（appIconUrl）

来場者がこのイベントのページをスマホのホーム画面に追加したときに
出るアイコンです。GET ${settings} で現在の設定を読めますが、
アイコンの変更はこの API ではできません。主催者が管理画面の
設定画面（来場者画面設定）で画像を選んで変更します。
アイコンを変えたいと言われたら、その場所を案内してください。
`;
}
