// app/api/ai/v1/events/[eventId]/shop-billings/[exhibitorId]/route.test.ts
// AI編集: 出店者課金の発行 API
// - 課金オプション無効は404で存在を隠す
// - 既存サブスク・支払い済み一括は409
// - 発行はお金の操作のため confirmed:true が無ければ409
// - checkoutUrl は応答に返すが、編集履歴の要約には含めない
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  getExhibitor: vi.fn(),
  findEnabledBillingOrganizer: vi.fn(),
  getShopBilling: vi.fn(),
  parseBillingAmount: vi.fn(),
  parseBillingType: vi.fn(),
  startShopBilling: vi.fn(),
  recordAiEditLog: vi.fn(),
}));

vi.mock('@/lib/firebase-admin', () => ({ db: { name: 'mock-db' } }));
vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-coupon', () => ({
  getExhibitor: mocks.getExhibitor,
}));
vi.mock('@/lib/event-billing', () => ({
  findEnabledBillingOrganizer: mocks.findEnabledBillingOrganizer,
  getShopBilling: mocks.getShopBilling,
  parseBillingAmount: mocks.parseBillingAmount,
  parseBillingType: mocks.parseBillingType,
  startShopBilling: mocks.startShopBilling,
}));
vi.mock('@/lib/event-ai-edit', () => ({
  recordAiEditLog: mocks.recordAiEditLog,
}));

import { POST } from './route';

const EVENT_ID = 'event-1';
const EXHIBITOR_ID = 'shop-1';
const CHECKOUT_URL = 'https://checkout.example.com/session-1';
const params = {
  params: Promise.resolve({ eventId: EVENT_ID, exhibitorId: EXHIBITOR_ID }),
};

function exhibitor(partial: Record<string, unknown> = {}) {
  return {
    id: EXHIBITOR_ID,
    name: 'たこ焼き八福',
    email: 'shop@example.com',
    hasAccessCode: true,
    lang: 'ja',
    billingSuspended: false,
    chatComment: '',
    chatIconUrl: null,
    chatActive: false,
    ...partial,
  };
}

function billing(partial: Record<string, unknown> = {}) {
  return {
    exhibitorId: EXHIBITOR_ID,
    billingType: 'subscription',
    stripeCustomerId: 'cus_1',
    stripeSubscriptionId: null,
    stripePaymentIntentId: null,
    amount: 3000,
    status: 'none',
    currentPeriodEnd: null,
    checkoutUrl: CHECKOUT_URL,
    checkoutSessionId: 'cs_1',
    canceledByAdmin: false,
    updatedAt: '2026-12-31T00:00:00.000Z',
    ...partial,
  };
}

function guardOk(partial: Record<string, unknown> = {}) {
  mocks.requireAiEditKey.mockResolvedValue({
    keyId: 'key-1',
    keyLabel: 'テストキー',
    event: {
      id: EVENT_ID,
      ownerUid: 'owner-1',
      finalizedAt: null,
      ...partial,
    },
  });
}

function postRequest(body: unknown) {
  return new Request(
    `http://localhost/api/ai/v1/events/${EVENT_ID}/shop-billings/${EXHIBITOR_ID}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AI-Key': 'dummy' },
      body: JSON.stringify(body),
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  guardOk();
  mocks.findEnabledBillingOrganizer.mockResolvedValue({
    contractId: 'contract-1',
    billingOptionEnabled: true,
  });
  mocks.parseBillingAmount.mockImplementation((raw: unknown) =>
    typeof raw === 'number' && Number.isInteger(raw) && raw >= 100
      ? { ok: true, value: raw }
      : { ok: false, error: '金額は円単位の整数で指定してください' },
  );
  mocks.parseBillingType.mockImplementation((raw: unknown) => {
    if (raw === undefined || raw === 'subscription') {
      return { ok: true, value: 'subscription' };
    }
    if (raw === 'one-time') return { ok: true, value: 'one-time' };
    return { ok: false, error: '課金形態が不正です' };
  });
  mocks.getExhibitor.mockResolvedValue(exhibitor());
  mocks.getShopBilling.mockResolvedValue(null);
  mocks.startShopBilling.mockResolvedValue({
    ok: true,
    billing: billing(),
    checkoutUrl: CHECKOUT_URL,
  });
  mocks.recordAiEditLog.mockResolvedValue(undefined);
});

describe('POST shop-billings/[exhibitorId]', () => {
  it('ガードで弾かれたらそのまま返す', async () => {
    mocks.requireAiEditKey.mockResolvedValue({
      error: NextResponse.json({ error: 'AIキーが正しくありません' }, { status: 401 }),
    });
    const res = await POST(postRequest({ amount: 3000 }), params);
    expect(res.status).toBe(401);
    expect(mocks.findEnabledBillingOrganizer).not.toHaveBeenCalled();
  });

  it('課金オプション無効なら404で止める', async () => {
    mocks.findEnabledBillingOrganizer.mockResolvedValue(null);
    const res = await POST(postRequest({ amount: 3000 }), params);
    expect(res.status).toBe(404);
    expect(mocks.startShopBilling).not.toHaveBeenCalled();
  });

  it('金額・課金形態が不正なら400', async () => {
    const amountRes = await POST(postRequest({ amount: 99 }), params);
    expect(amountRes.status).toBe(400);

    const typeRes = await POST(
      postRequest({ amount: 3000, billingType: 'weekly' }),
      params,
    );
    expect(typeRes.status).toBe(400);
    expect(mocks.startShopBilling).not.toHaveBeenCalled();
  });

  it('出店者が無ければ404', async () => {
    mocks.getExhibitor.mockResolvedValue(null);
    const res = await POST(postRequest({ amount: 3000 }), params);
    expect(res.status).toBe(404);
    expect(mocks.startShopBilling).not.toHaveBeenCalled();
  });

  it('既存サブスクリプションがある出店者は409', async () => {
    mocks.getShopBilling.mockResolvedValue(
      billing({ stripeSubscriptionId: 'sub_1', status: 'active' }),
    );
    const res = await POST(
      postRequest({ amount: 3000, confirmed: true }),
      params,
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain('サブスクリプション');
    expect(mocks.startShopBilling).not.toHaveBeenCalled();
  });

  it('一括払い支払い済みの出店者は409', async () => {
    mocks.getShopBilling.mockResolvedValue(
      billing({ billingType: 'one-time', status: 'paid' }),
    );
    const res = await POST(
      postRequest({ amount: 3000, billingType: 'one-time', confirmed: true }),
      params,
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain('支払い済み');
    expect(mocks.startShopBilling).not.toHaveBeenCalled();
  });

  it('確認なしでは409で止まり、発行しない', async () => {
    const res = await POST(
      postRequest({ amount: 3000, billingType: 'subscription' }),
      params,
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.confirmationRequired).toBe(true);
    expect(body.pendingBilling).toEqual({
      exhibitorId: EXHIBITOR_ID,
      exhibitorName: 'たこ焼き八福',
      amount: 3000,
      billingType: 'subscription',
    });
    expect(body.summary).toContain('月額 3000円');
    expect(mocks.startShopBilling).not.toHaveBeenCalled();
  });

  it('確認済みなら発行し、URLは応答だけに含めて履歴要約には含めない', async () => {
    const res = await POST(
      postRequest({ amount: 3000, billingType: 'one-time', confirmed: true }),
      params,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.checkoutUrl).toBe(CHECKOUT_URL);
    expect(body.summary).toContain('一括 3000円');
    expect(mocks.startShopBilling).toHaveBeenCalledWith(
      expect.anything(),
      {
        contractId: 'contract-1',
        eventId: EVENT_ID,
        exhibitorId: EXHIBITOR_ID,
        exhibitorName: 'たこ焼き八福',
        amount: 3000,
        billingType: 'one-time',
      },
    );
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ action: 'create', target: 'shop-billings' }),
    );
    const logCall = mocks.recordAiEditLog.mock.calls[0][1] as {
      summary: string;
    };
    expect(logCall.summary).not.toContain(CHECKOUT_URL);
    expect(JSON.stringify(logCall)).not.toContain('checkout.example.com');
  });

  it('発行側の失敗はステータスをそのまま返す', async () => {
    mocks.startShopBilling.mockResolvedValue({
      ok: false,
      status: 400,
      error: 'Stripe設定が未完了です',
    });
    const res = await POST(
      postRequest({ amount: 3000, confirmed: true }),
      params,
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain('Stripe設定');
    expect(mocks.recordAiEditLog).not.toHaveBeenCalled();
  });

  it('終了処理済みイベントは409で、課金可否確認へ進まない', async () => {
    guardOk({ finalizedAt: '2027-01-03T00:00:00.000Z' });
    const res = await POST(
      postRequest({ amount: 3000, confirmed: true }),
      params,
    );
    expect(res.status).toBe(409);
    expect(mocks.findEnabledBillingOrganizer).not.toHaveBeenCalled();
  });
});
