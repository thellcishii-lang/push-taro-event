// app/api/ai/v1/events/[eventId]/shop-billings/[exhibitorId]/cancel/route.test.ts
// AI編集: 出店者課金の解約 API
// - 課金オプション無効は404、解約できる課金が無ければ409
// - 解約はお金の操作のため confirmed:true が無ければ409
// - 確認済みなら管理画面と同じ cancelShopBilling を通す
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  getExhibitor: vi.fn(),
  findEnabledBillingOrganizer: vi.fn(),
  getShopBilling: vi.fn(),
  cancelShopBilling: vi.fn(),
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
  cancelShopBilling: mocks.cancelShopBilling,
}));
vi.mock('@/lib/event-ai-edit', () => ({
  recordAiEditLog: mocks.recordAiEditLog,
}));

import { POST } from './route';

const EVENT_ID = 'event-1';
const EXHIBITOR_ID = 'shop-1';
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
    stripeSubscriptionId: 'sub_1',
    stripePaymentIntentId: null,
    amount: 3000,
    status: 'active',
    currentPeriodEnd: '2027-01-31T00:00:00.000Z',
    checkoutUrl: null,
    checkoutSessionId: null,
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

function postRequest(body?: unknown) {
  return new Request(
    `http://localhost/api/ai/v1/events/${EVENT_ID}/shop-billings/${EXHIBITOR_ID}/cancel`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AI-Key': 'dummy' },
      body: body === undefined ? undefined : JSON.stringify(body),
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
  mocks.getExhibitor.mockResolvedValue(exhibitor());
  mocks.getShopBilling.mockResolvedValue(billing());
  mocks.cancelShopBilling.mockResolvedValue({
    ok: true,
    billing: billing({ status: 'canceled', canceledByAdmin: true }),
  });
  mocks.recordAiEditLog.mockResolvedValue(undefined);
});

describe('POST shop-billings/[exhibitorId]/cancel', () => {
  it('ガードで弾かれたらそのまま返す', async () => {
    mocks.requireAiEditKey.mockResolvedValue({
      error: NextResponse.json({ error: 'AIキーが正しくありません' }, { status: 401 }),
    });
    const res = await POST(postRequest({ confirmed: true }), params);
    expect(res.status).toBe(401);
    expect(mocks.findEnabledBillingOrganizer).not.toHaveBeenCalled();
  });

  it('課金オプション無効なら404で止める', async () => {
    mocks.findEnabledBillingOrganizer.mockResolvedValue(null);
    const res = await POST(postRequest({ confirmed: true }), params);
    expect(res.status).toBe(404);
    expect(mocks.cancelShopBilling).not.toHaveBeenCalled();
  });

  it('出店者が無ければ404', async () => {
    mocks.getExhibitor.mockResolvedValue(null);
    const res = await POST(postRequest({ confirmed: true }), params);
    expect(res.status).toBe(404);
    expect(mocks.cancelShopBilling).not.toHaveBeenCalled();
  });

  it('解約できる課金が無ければ409', async () => {
    mocks.getShopBilling.mockResolvedValue(null);
    const noneRes = await POST(postRequest({ confirmed: true }), params);
    expect(noneRes.status).toBe(409);

    mocks.getShopBilling.mockResolvedValue(billing({ status: 'canceled' }));
    const canceledRes = await POST(postRequest({ confirmed: true }), params);
    expect(canceledRes.status).toBe(409);
    expect(mocks.cancelShopBilling).not.toHaveBeenCalled();
  });

  it('確認なしでは409で止まり、解約しない', async () => {
    const res = await POST(postRequest({}), params);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.confirmationRequired).toBe(true);
    expect(body.pendingBilling).toEqual({
      exhibitorId: EXHIBITOR_ID,
      exhibitorName: 'たこ焼き八福',
      status: 'active',
      billingType: 'subscription',
      amount: 3000,
    });
    expect(body.summary).toContain('現在の状態: active');
    expect(mocks.cancelShopBilling).not.toHaveBeenCalled();
  });

  it('確認済みなら解約し、履歴に残す', async () => {
    const res = await POST(postRequest({ confirmed: true }), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.billing.status).toBe('canceled');
    expect(mocks.cancelShopBilling).toHaveBeenCalledWith(
      expect.anything(),
      'contract-1',
      EVENT_ID,
      EXHIBITOR_ID,
    );
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ action: 'delete', target: 'shop-billings' }),
    );
  });

  it('解約側の失敗はステータスをそのまま返す', async () => {
    mocks.cancelShopBilling.mockResolvedValue({
      ok: false,
      status: 400,
      error: '一括払いは解約できません',
    });
    const res = await POST(postRequest({ confirmed: true }), params);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain('一括払い');
    expect(mocks.recordAiEditLog).not.toHaveBeenCalled();
  });

  it('終了処理済みイベントは409で、課金可否確認へ進まない', async () => {
    guardOk({ finalizedAt: '2027-01-03T00:00:00.000Z' });
    const res = await POST(postRequest({ confirmed: true }), params);
    expect(res.status).toBe(409);
    expect(mocks.findEnabledBillingOrganizer).not.toHaveBeenCalled();
  });
});
