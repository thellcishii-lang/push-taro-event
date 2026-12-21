// lib/event-register.ts
// Push-taro EVENT の来場者登録（events/{eventId} 配下への配置）。
//
// - 本人確認は端末認証のみ（SMS電話認証は無い）。匿名認証の uid
//   （端末に保持される識別子）がその人の識別キーになり、電話番号は
//   一切集めない。登録は「タップで登録」。クーポンの二重取得は
//   memberId（端末キー）単位の取得記録で防ぐ。
// - members/{memberId}: 本人確認レコード。memberId は端末 uid の
//   SHA-256 ハッシュ（'device:' 接頭辞付き）で、uid そのものを
//   ドキュメントIDにしない。方式B（keep-phones）では日次リセットでも
//   残り、イベント終了時に消去される。
// - subscribers/{memberId}: プッシュ購読（FCMトークン）。同じ人でも
//   開く場所（ホーム画面のアプリ／ポータル経由のブラウザ／入れ直した
//   アイコン）ごとに別のトークンになるため、トークンは集合で保持し、
//   後から登録した場所が前の場所の通知を止めないようにする（上限
//   MAX_SUBSCRIBER_TOKENS 件、古い順に外す）。日次リセットで消去される
//   （EVENTの核のため、初詣 #145 の購読維持は入れない）。消えた購読は
//   許可済み端末の自動付け直し（heal）で戻る。本人が通知をオフにした
//   状態は、リセットで消えないポータルのミュート記録
//   （lib/portal.ts の mutedEventIds）に残し、heal はそれを尊重する。
import { FieldValue } from 'firebase-admin/firestore';
import { db, messaging } from './firebase-admin';
import {
  isPortalEventMuted,
  recordPortalMembership,
  setPortalEventMuted,
} from './portal';
import { refreshUnifiedPortalTile } from './portal-link';
import {
  EVENT_SUBCOLLECTIONS,
  EventConfig,
  jstDateString,
  jstTimeString,
  localeTopic,
} from './event';
import { isLocale, normalizeLocale, SUPPORTED_LOCALES, type Locale } from './i18n';
import { getEvent } from './event-store';
import { memberIdForDevice } from './event-coupon';
import { getMemberAlias } from './member-alias';

export type RegistrationRejection =
  | 'not-live'
  | 'before-period'
  | 'after-period'
  | 'cap-reached';

export type RegistrationDecision =
  | { allowed: true }
  | { allowed: false; reason: RegistrationRejection };

/**
 * 登録可否の判定（純粋関数）。
 * - 状態が live で、開催期間内（JST の今日が startDate〜endDate）のときだけ登録できる。
 * - 購読者上限は「新規登録」にだけ効く。登録済みの人の再登録（トークン更新）は
 *   上限に達していても通す（枠は既に確保されているため）。
 */
export function evaluateRegistration(
  event: Pick<EventConfig, 'status' | 'startDate' | 'endDate' | 'subscriberCap'>,
  today: string,
  subscriberCount: number,
  alreadyRegistered: boolean,
): RegistrationDecision {
  if (event.status !== 'live') return { allowed: false, reason: 'not-live' };
  if (today < event.startDate) return { allowed: false, reason: 'before-period' };
  if (today > event.endDate) return { allowed: false, reason: 'after-period' };
  if (!alreadyRegistered && subscriberCount >= event.subscriberCap) {
    return { allowed: false, reason: 'cap-reached' };
  }
  return { allowed: true };
}

const REJECTION_RESPONSES: Record<
  RegistrationRejection,
  { status: number; error: string }
> = {
  'not-live': { status: 403, error: 'このイベントは現在登録を受け付けていません' },
  'before-period': { status: 403, error: 'このイベントはまだ開催前です' },
  'after-period': { status: 403, error: 'このイベントは終了しました' },
  'cap-reached': { status: 409, error: '登録上限に達しました' },
};

export type RegisterVisitorResult =
  | { ok: true; memberId: string; pushEnabled: boolean }
  | { ok: false; status: number; error: string };

function eventRef(eventId: string) {
  return db.collection('events').doc(eventId);
}

/** 1人分として保持する FCM トークンの上限（開く場所の数ぶん） */
export const MAX_SUBSCRIBER_TOKENS = 5;

/**
 * 購読者ドキュメントから有効な FCM トークンの一覧を取り出す（純関数）。
 * 新形式の fcmTokens（配列）と旧形式の fcmToken（単一）の両方を読む。
 */
export function subscriberTokens(
  data: Record<string, unknown> | null | undefined,
): string[] {
  if (!data) return [];
  const tokens: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === 'string' && value && !tokens.includes(value)) {
      tokens.push(value);
    }
  };
  if (Array.isArray(data.fcmTokens)) {
    for (const value of data.fcmTokens) push(value);
  }
  push(data.fcmToken);
  return tokens;
}

/**
 * 既存トークン集合へ新しいトークンを加える（純関数）。
 * 新しいトークンは末尾（最新）へ置き、上限を超えた分は古い順に外す。
 * 外したトークンは dropped で返し、呼び出し側がトピックから解除する。
 */
export function mergeSubscriberTokens(
  existing: string[],
  incoming: string,
  cap: number = MAX_SUBSCRIBER_TOKENS,
): { tokens: string[]; dropped: string[] } {
  const tokens = existing.filter((token) => token !== incoming);
  tokens.push(incoming);
  const dropped: string[] = [];
  while (tokens.length > cap) {
    const oldest = tokens.shift();
    if (oldest) dropped.push(oldest);
  }
  return { tokens, dropped };
}

/**
 * 言語別 FCM トピックの所属を「その言語のトピックだけ」に揃え直す。
 *
 * 配信は言語別トピック宛てで、1つのトークンが2つの言語トピックに
 * 残ると同じ通知が二重に届く。解除はベストエフォートで、失敗した
 * 解除やトークンの差し替えがあると所属がずれていくので、登録・
 * 言語変更のたびにここで揃え直して自己修復する。
 *
 * トークンは「開く場所」ごとに別になるため、本人の全トークンを
 * 同じ扱いにする。後から登録した場所が前の場所のトークンを
 * トピックから外して通知を止めることはしない。
 *
 * - droppedTokens（上限超過で集合から外したトークン）は全言語の
 *   トピックから外す。
 * - 保持中の全トークンは、自分の言語以外のトピックから外してから、
 *   自分の言語のトピックへ登録する。
 * - 個々の解除・登録の失敗は握りつぶし（警告ログのみ）、呼び出し元の
 *   登録・言語変更自体は必ず成功させる。
 */
async function syncLocaleTopicMembership(
  eventId: string,
  tokens: string[],
  lang: Locale,
  droppedTokens: string[] = [],
): Promise<void> {
  if (droppedTokens.length > 0) {
    for (const locale of SUPPORTED_LOCALES) {
      try {
        await messaging.unsubscribeFromTopic(
          droppedTokens,
          localeTopic(eventId, locale),
        );
      } catch (error) {
        console.warn('[EVENT] 外したトークンのトピック解除をスキップ:', error);
      }
    }
  }
  if (tokens.length === 0) return;
  for (const locale of SUPPORTED_LOCALES) {
    if (locale === lang) continue;
    try {
      await messaging.unsubscribeFromTopic(tokens, localeTopic(eventId, locale));
    } catch (error) {
      console.warn('[EVENT] トピック解除をスキップ:', error);
    }
  }
  try {
    await messaging.subscribeToTopic(tokens, localeTopic(eventId, lang));
  } catch (error) {
    console.warn('[EVENT] FCMトピック登録をスキップ:', error);
  }
}

/**
 * 端末認証の来場者登録。本人キーは匿名認証の uid（端末に保持される
 * 識別子）で、members レコードに電話番号は持たない。
 */
export async function registerEventVisitor(
  eventId: string,
  input: {
    deviceUid: string;
    fcmToken: string;
    lang?: string;
    now?: Date;
    /**
     * 登録のきっかけ。'heal' は許可済み端末が開いたときの自動付け直しで、
     * 本人が通知をオフにしている（ポータルのミュート記録）場合は登録
     * し直さない。未指定・'explicit' は本人の明示的な有効化として扱い、
     * オフを解除する。
     */
    source?: 'heal' | 'explicit';
  },
): Promise<RegisterVisitorResult> {
  const event = await getEvent(eventId);
  if (!event) {
    return { ok: false, status: 404, error: 'イベントが見つかりません' };
  }

  const now = input.now ?? new Date();
  const today = jstDateString(now);
  // ポータル引き継ぎで別名が付いた端末は、本人の memberId で登録する
  const baseMemberId = memberIdForDevice(input.deviceUid);
  const memberId =
    (await getMemberAlias(baseMemberId).catch(() => null)) ?? baseMemberId;
  const subscribersRef = eventRef(eventId).collection(EVENT_SUBCOLLECTIONS.subscribers);
  const membersRef = eventRef(eventId).collection(EVENT_SUBCOLLECTIONS.members);
  const subscriberRef = subscribersRef.doc(memberId);
  const memberRef = membersRef.doc(memberId);

  const [subscriberSnap, memberSnap] = await Promise.all([
    subscriberRef.get(),
    memberRef.get(),
  ]);
  const alreadyRegistered = subscriberSnap.exists;

  let subscriberCount = 0;
  if (!alreadyRegistered) {
    const countSnap = await subscribersRef.count().get();
    subscriberCount = countSnap.data().count;
  }

  const decision = evaluateRegistration(event, today, subscriberCount, alreadyRegistered);
  if (!decision.allowed) {
    const response = REJECTION_RESPONSES[decision.reason];
    return { ok: false, status: response.status, error: response.error };
  }

  const batch = db.batch();
  if (!memberSnap.exists) {
    batch.set(memberRef, {
      authMethod: 'device',
      deviceUid: input.deviceUid,
      createdAt: FieldValue.serverTimestamp(),
      lastRegisteredAt: FieldValue.serverTimestamp(),
    });
  } else {
    batch.update(memberRef, { lastRegisteredAt: FieldValue.serverTimestamp() });
  }
  // 言語は個人の選択を優先し、無ければイベントのデフォルト言語で登録する
  const lang = normalizeLocale(input.lang, event.defaultLocale);
  const previousData = alreadyRegistered ? subscriberSnap.data() : undefined;
  // 本人が通知をオフにしている場合、許可済み端末の自動付け直し（heal）では
  // 勝手に戻さない。本人レコードだけ揃えて、購読には触れずに返す。
  // 明示的な有効化（バナーのタップ）ではこの分岐に入らず、オフが解除される。
  // オフ状態は日次リセットで消えないポータルのミュート記録で判定する。
  // 判定に失敗したときはオフ側に倒す（fail-closed: 付け直さない）。
  if (input.source === 'heal') {
    const muted = await isPortalEventMuted(memberId, eventId).catch(
      () => true,
    );
    if (muted) {
      await batch.commit();
      return { ok: true, memberId, pushEnabled: false };
    }
  }
  // トークンは開く場所ごとに別になるため、既存分へ加える形で保持する
  // （後から開いた場所が前の場所の通知を止めない）。上限を超えた古い
  // トークンは外し、トピックからも解除する。
  const { tokens, dropped } = mergeSubscriberTokens(
    subscriberTokens(previousData),
    input.fcmToken,
  );
  // merge で書く: 購読者ドキュメントには入場用QRの保存内容も載るため、
  // 上書きで消さない。
  batch.set(
    subscriberRef,
    {
      memberId,
      // 旧形式の読み取り（単一トークン前提の箇所）向けに最新分も残す
      fcmToken: input.fcmToken,
      fcmTokens: tokens,
      lang,
      registeredDate: today,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
  await batch.commit();

  // マルチテナント（ポータル）の参加先リストへ記録する（失敗しても
  // 登録自体は成立させる）。
  try {
    await recordPortalMembership(memberId, eventId);
  } catch (error) {
    console.warn('[portal] 参加先の記録に失敗:', error);
  }

  // 共通ポータル（push-taro.com）にもタイルを登録する（失敗しても
  // 登録自体は成立させる。シークレット未設定なら送信自体を行わない）。
  try {
    await refreshUnifiedPortalTile(eventId, memberId);
  } catch (error) {
    console.warn('[portal-link] 共通ポータルへの登録に失敗:', error);
  }

  // 明示的な有効化では、ポータルのミュート記録（通知オフ状態）も解除する。
  // heal の場合は上の判定でミュートでないことが分かっている。
  if (input.source !== 'heal') {
    try {
      await setPortalEventMuted(memberId, eventId, false);
    } catch (error) {
      console.warn('[portal] 通知オフ状態の解除に失敗:', error);
    }
  }

  // 配信は言語別 FCM トピック宛て。失敗しても登録自体は成立させる。
  // 本人の全トークンを自分の言語のトピックだけに揃え直す。
  await syncLocaleTopicMembership(eventId, tokens, lang, dropped);

  return { ok: true, memberId, pushEnabled: true };
}

/**
 * 現在のリセット範囲が始まった JST 日付（純粋関数）。
 * 日次リセットは resetTime に「その日の分」として走るため、いまの時刻が
 * resetTime より前なら、現在の範囲は昨日の resetTime から始まっている。
 */
export function registrationScopeStartDate(
  event: Pick<EventConfig, 'resetTime'>,
  now: Date,
): string {
  const today = jstDateString(now);
  if (jstTimeString(now) >= event.resetTime) return today;
  // JST に夏時間はないため、24時間前の JST 日付が「昨日」で正しい
  return jstDateString(new Date(now.getTime() - 24 * 60 * 60 * 1000));
}

/**
 * 購読者レコードが「現在のリセット範囲内」の登録かどうか（純粋関数）。
 *
 * 日次リセットは購読者を全消去するため（lib/event-reset.ts の resetTargets は
 * どちらの方式でも subscribers を対象に含む）、通常はレコードの存在＝現行の
 * 登録である。ただし、リセット時刻を過ぎてから tick が消去するまでの間は
 * 前の範囲のレコードが残るため、その残存を registeredDate（登録時の JST
 * 日付）で弾く。registeredDate を持たない旧レコードは、存在をもって
 * 現行とみなす。
 */
export function isCurrentSubscriber(
  data: Record<string, unknown> | undefined,
  event: Pick<EventConfig, 'resetTime'>,
  now: Date,
): boolean {
  if (!data) return false;
  const registeredDate = data.registeredDate;
  if (typeof registeredDate !== 'string') return true;
  return registeredDate >= registrationScopeStartDate(event, now);
}

export type RegistrationStatusResult =
  | { ok: true; registered: boolean; pushEnabled: boolean }
  | { ok: false; status: number; error: string };

/**
 * 来場者本人の登録状態とプッシュ購読の有効無効。
 * 来場者ページが、登録済みの端末に登録フローを出し直さないために使う。
 *
 * registered は従来どおり「現在のリセット範囲内の登録か」（日次
 * リセットで購読は消えるため、消去までの残存は範囲判定で弾く）。
 * pushEnabled は、画面が「通知が有効か」を現在の開き方ではなく
 * 本人の実際の購読で表示するための値で、範囲内の登録があり、
 * トークンが残っていて、本人が通知をオフにしていないときに true。
 * オフ判定（ポータルのミュート記録）に失敗したときはオフ側に倒す。
 */
export async function getVisitorRegistrationStatus(
  eventId: string,
  memberId: string,
  now: Date = new Date(),
): Promise<RegistrationStatusResult> {
  const event = await getEvent(eventId);
  if (!event) {
    return { ok: false, status: 404, error: 'イベントが見つかりません' };
  }
  const snap = await eventRef(eventId)
    .collection(EVENT_SUBCOLLECTIONS.subscribers)
    .doc(memberId)
    .get();
  const data = snap.exists ? snap.data() : undefined;
  const registered = snap.exists && isCurrentSubscriber(data, event, now);
  let pushEnabled = false;
  if (registered && subscriberTokens(data).length > 0) {
    const muted = await isPortalEventMuted(memberId, eventId).catch(
      () => true,
    );
    pushEnabled = !muted;
  }
  return { ok: true, registered, pushEnabled };
}

export type UpdateLanguageResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

/**
 * 登録済み購読者の言語を変更する（来場者画面の言語切替から呼ぶ）。
 * 購読者レコードの lang と、言語別 FCM トピックの付け替えを一緒に行う。
 */
export async function updateSubscriberLanguage(
  eventId: string,
  memberId: string,
  lang: Locale,
): Promise<UpdateLanguageResult> {
  const event = await getEvent(eventId);
  if (!event) {
    return { ok: false, status: 404, error: 'イベントが見つかりません' };
  }
  const ref = eventRef(eventId)
    .collection(EVENT_SUBCOLLECTIONS.subscribers)
    .doc(memberId);
  const snap = await ref.get();
  if (!snap.exists) {
    return { ok: false, status: 404, error: '登録が見つかりません' };
  }
  const data = snap.data() ?? {};
  const previous = normalizeLocale(data.lang, event.defaultLocale);
  if (previous === lang) return { ok: true };

  await ref.update({ lang, updatedAt: FieldValue.serverTimestamp() });

  const tokens = subscriberTokens(data);
  // オフ判定に失敗したときはオフ側に倒し、トピックへ付け直さない
  const portalMuted =
    tokens.length > 0
      ? await isPortalEventMuted(memberId, eventId).catch(() => true)
      : false;
  if (tokens.length > 0 && !portalMuted) {
    // 旧言語だけでなく、自分の言語以外の全トピックから外して揃え直す
    // （過去に解除が失敗して残っていても、ここで修復される）。
    await syncLocaleTopicMembership(eventId, tokens, lang);
  }
  return { ok: true };
}

export type DisablePushResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

/**
 * 本人が通知をオフにする。オフ状態は日次リセットで消えないポータルの
 * ミュート記録に残す（許可済み端末の自動付け直しで勝手に戻らない
 * ようにするため）。あわせて全トークンを全言語の FCM トピックから
 * 外し、購読者ドキュメントのトークンを空にする（ドキュメント自体は
 * 残す: 入場用QRの保存内容などを消さないため）。再度オンにする場合は
 * 登録バナーの明示的な有効化でミュートが解除される。
 */
export async function disableEventPush(
  eventId: string,
  memberId: string,
): Promise<DisablePushResult> {
  const event = await getEvent(eventId);
  if (!event) {
    return { ok: false, status: 404, error: 'イベントが見つかりません' };
  }
  // オフ状態の記録が本体。記録できない場合はオフを成立させない。
  try {
    await setPortalEventMuted(memberId, eventId, true);
  } catch (error) {
    console.warn('[portal] 通知オフ状態の記録に失敗:', error);
    return { ok: false, status: 500, error: '通知をオフにできませんでした' };
  }
  const ref = eventRef(eventId)
    .collection(EVENT_SUBCOLLECTIONS.subscribers)
    .doc(memberId);
  const snap = await ref.get();
  const tokens = snap.exists ? subscriberTokens(snap.data()) : [];
  if (snap.exists) {
    await ref.update({
      fcmToken: '',
      fcmTokens: [],
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
  if (tokens.length > 0) {
    for (const locale of SUPPORTED_LOCALES) {
      try {
        await messaging.unsubscribeFromTopic(tokens, localeTopic(eventId, locale));
      } catch (error) {
        console.warn('[EVENT] 通知オフ時のトピック解除をスキップ:', error);
      }
    }
  }
  return { ok: true };
}
