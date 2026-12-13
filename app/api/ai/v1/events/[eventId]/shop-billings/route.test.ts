// app/api/ai/v1/events/[eventId]/shop-billings/route.test.ts
// AI編集: 出店者課金の状態確認 API（読み取り専用）
// - 管理画面の一覧と同じ内容に、Stripe Connect の接続状態
//   stripeConnect（読み取り専用）を加えて返す
// - 応答前に突き合わせを行い、状態が進んだら読み直す
// - 課金オプション無効の契約は 404
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  listExhibitors: vi.fn(),
  findEnabledBillingOrganizer: vi.fn(),
  listShopBillings: vi.fn(),
  listBillingPayments: vi.fn(),
  getConnectState: vi.fn(),
  reconcileShopBillings: vi.fn(),
}));

vi.mock('@/lib/firebase-admin', () => ({ db: {} }));
vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-coupon', () => ({
  listExhibitors: mocks.listExhibitors,
}));
vi.mock('@/lib/event-billing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/event-billing')>();
  return {
    ...actual,
    findEnabledBillingOrganizer: mocks.findEnabledBillingOrganizer,
    listShopBillings: mocks.listShopBillings,
    listBillingPayments: mocks.listBillingPayments,
  };
});
vi.mock('@/lib/stripe-connect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/stripe-connect')>();
  return {
    ...actual,
    getConnectState: mocks.getConnectState,
  };
});
vi.mock('@/lib/stripe-reconcile', () => ({
  reconcileShopBillings: mocks.reconcileShopBillings,
}));

const { GET } = await import('./route');

function request() {
  return new Request(
    'http://localhost/api/ai/v1/events/event-1/shop-billings',
    { headers: { Authorization: 'Bearer pta_test' } },
  );
}

function params() {
  return { params: Promise.resolve({ eventId: 'event-1' }) };
}

const NOW_ISO = new Date().toISOString();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('STRIPE_CONNECT_SECRET_KEY', 'sk_test_platform');
  mocks.requireAiEditKey.mockResolvedValue({
    keyId: 'key-1',
    event: { id: 'event-1', ownerUid: 'owner-1' },
  });
  mocks.findEnabledBillingOrganizer.mockResolvedValue({
    contractId: 'contract-1',
    ownerUid: 'owner-1',
    billingOptionEnabled: true,
  });
  mocks.listExhibitors.mockResolvedValue([{ id: 'shop-1', name: '出店者A' }]);
  mocks.listShopBillings.mockResolvedValue([
    {
      exhibitorId: 'shop-1',
      billingType: 'one-time',
      stripeCustomerId: 'cus_1',
      stripeSubscriptionId: null,
      stripeAccountId: 'acct_1',
      stripePaymentIntentId: 'pi_1',
      amount: 8000,
      status: 'paid',
      currentPeriodEnd: null,
      checkoutUrl: null,
      checkoutSessionId: 'cs_1',
      canceledByAdmin: false,
      updatedAt: NOW_ISO,
    },
  ]);
  mocks.listBillingPayments.mockResolvedValue([]);
  mocks.getConnectState.mockResolvedValue({
    accountId: 'acct_1',
    readyToProcessPayments: true,
    onboardingComplete: true,
    requirementsStatus: null,
    updatedAt: NOW_ISO,
  });
  mocks.reconcileShopBillings.mockResolvedValue({ checked: 0, flipped: 0 });
});

describe('GET /api/ai/v1/events/[eventId]/shop-billings', () => {
  it('課金状態と stripeConnect（読み取り専用）を返す', async () => {
    const res = await GET(request(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.billings[0]).toMatchObject({
      exhibitorId: 'shop-1',
      status: 'paid',
    });
    expect(body.stripeConnect).toEqual({
      available: true,
      connected: true,
      readyToProcessPayments: true,
      onboardingComplete: true,
      requirementsStatus: null,
    });
    // アカウントIDは含めない
    expect(body.stripeConnect.accountId).toBeUndefined();
  });

  it('未接続の契約では stripeConnect.connected が false', async () => {
    mocks.getConnectState.mockResolvedValue(null);
    const res = await GET(request(), params());
    const body = await res.json();
    expect(body.stripeConnect.connected).toBe(false);
    expect(body.stripeConnect.readyToProcessPayments).toBe(false);
  });

  it('突き合わせで状態が進んだら読み直す', async () => {
    mocks.reconcileShopBillings.mockResolvedValue({ checked: 1, flipped: 1 });
    const res = await GET(request(), params());
    expect(res.status).toBe(200);
    expect(mocks.listShopBillings).toHaveBeenCalledTimes(2);
  });

  it('課金オプション無効の契約は 404', async () => {
    mocks.findEnabledBillingOrganizer.mockResolvedValue(null);
    const res = await GET(request(), params());
    expect(res.status).toBe(404);
    expect(mocks.reconcileShopBillings).not.toHaveBeenCalled();
  });
});
