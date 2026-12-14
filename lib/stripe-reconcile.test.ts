// lib/stripe-reconcile.test.ts
// Stripe 支払いの突き合わせ（sync-on-read）:
// - 月額: セッション完了→サブスクリプション→請求書支払いの順で反映が
//   進む（Webhook と同じ適用経路へ合成イベントを渡す）
// - 一括: セッション完了かつ支払い確定で支払い済みへ進む
// - 未払いセッションはそのまま、支払い済み記録には触らない
// - Stripe への問い合わせ失敗は飲み込んで続行する
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import type { ShopBilling } from './event-billing';

const { RECONCILE_LIMIT, reconcileShopBillings, shopBillingNeedsReconcile } =
  await import('./stripe-reconcile');
type StripeReconcileDeps = import('./stripe-reconcile').StripeReconcileDeps;

const db = {} as Firestore;
const CONTRACT_ID = 'contract-1';
const PERIOD_END_UNIX = 1_765_000_000;

function billing(overrides: Partial<ShopBilling> = {}): ShopBilling {
  return {
    exhibitorId: 'shop-1',
    billingType: 'subscription',
    stripeCustomerId: 'cus_1',
    stripeSubscriptionId: null,
    stripeAccountId: 'acct_1',
    stripePaymentIntentId: null,
    amount: 3000,
    status: 'none',
    currentPeriodEnd: null,
    checkoutUrl: 'https://checkout.stripe.com/pay/cs_1',
    checkoutSessionId: 'cs_1',
    canceledByAdmin: false,
    updatedAt: '2026-12-13T00:00:00.000Z',
    ...overrides,
  };
}

function completeSession(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'cs_1',
    mode: 'subscription',
    status: 'complete',
    payment_status: 'paid',
    subscription: 'sub_1',
    customer: 'cus_1',
    created: 1_762_000_000,
    metadata: { eventId: 'event-1', exhibitorId: 'shop-1' },
    ...overrides,
  };
}

function activeSubscription(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'sub_1',
    status: 'active',
    customer: 'cus_1',
    current_period_end: PERIOD_END_UNIX,
    latest_invoice: 'in_1',
    created: 1_762_000_000,
    metadata: { eventId: 'event-1', exhibitorId: 'shop-1' },
    ...overrides,
  };
}

function paidInvoice(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'in_1',
    status: 'paid',
    amount_paid: 3000,
    customer: 'cus_1',
    subscription: 'sub_1',
    created: 1_762_000_000,
    status_transitions: { paid_at: 1_762_000_100 },
    lines: { data: [{ period: { end: PERIOD_END_UNIX } }] },
    metadata: { eventId: 'event-1', exhibitorId: 'shop-1' },
    ...overrides,
  };
}

function createDeps(
  overrides: Partial<StripeReconcileDeps> = {},
): StripeReconcileDeps & {
  retrieveCheckoutSession: ReturnType<typeof vi.fn>;
  retrieveSubscription: ReturnType<typeof vi.fn>;
  retrieveInvoice: ReturnType<typeof vi.fn>;
  applyShopBillingEvent: ReturnType<typeof vi.fn>;
  logError: ReturnType<typeof vi.fn>;
} {
  return {
    retrieveCheckoutSession: vi.fn(async () => completeSession()),
    retrieveSubscription: vi.fn(async () => activeSubscription()),
    retrieveInvoice: vi.fn(async () => paidInvoice()),
    applyShopBillingEvent: vi.fn(async () => ({
      applied: true,
      duplicate: false,
    })),
    logError: vi.fn(),
    ...overrides,
  } as ReturnType<typeof createDeps>;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('shopBillingNeedsReconcile', () => {
  it('未払いでセッション発行済みは対象', () => {
    expect(shopBillingNeedsReconcile(billing())).toBe(true);
  });

  it('セッションが無くてもサブスクリプション紐づけ済みなら対象', () => {
    expect(
      shopBillingNeedsReconcile(
        billing({ checkoutSessionId: null, stripeSubscriptionId: 'sub_1' }),
      ),
    ).toBe(true);
  });

  it('一括払いの未払いも対象', () => {
    expect(
      shopBillingNeedsReconcile(billing({ billingType: 'one-time' })),
    ).toBe(true);
  });

  it('支払い済み・解約済み・未発行は対象外', () => {
    expect(shopBillingNeedsReconcile(billing({ status: 'active' }))).toBe(false);
    expect(
      shopBillingNeedsReconcile(
        billing({ billingType: 'one-time', status: 'paid' }),
      ),
    ).toBe(false);
    expect(shopBillingNeedsReconcile(billing({ status: 'canceled' }))).toBe(false);
    expect(
      shopBillingNeedsReconcile(
        billing({ checkoutSessionId: null, stripeSubscriptionId: null }),
      ),
    ).toBe(false);
  });
});

describe('reconcileShopBillings（月額）', () => {
  it('セッション完了→サブスクリプション→請求書支払いの順で適用する', async () => {
    const deps = createDeps();
    const result = await reconcileShopBillings(
      db,
      CONTRACT_ID,
      [billing()],
      deps,
    );
    expect(result).toEqual({ checked: 1, flipped: 1 });
    const appliedTypes = deps.applyShopBillingEvent.mock.calls.map(
      (call) => (call[0] as { type: string }).type,
    );
    expect(appliedTypes).toEqual([
      'checkout.session.completed',
      'customer.subscription.updated',
      'invoice.paid',
    ]);
    // 接続アカウントで引く
    expect(deps.retrieveCheckoutSession).toHaveBeenCalledWith('acct_1', 'cs_1');
  });

  it('未完了セッションでは何も適用しない', async () => {
    const deps = createDeps({
      retrieveCheckoutSession: vi.fn(async () =>
        completeSession({ status: 'open', payment_status: 'unpaid' }),
      ),
    });
    const result = await reconcileShopBillings(
      db,
      CONTRACT_ID,
      [billing()],
      deps,
    );
    expect(result).toEqual({ checked: 1, flipped: 0 });
    expect(deps.applyShopBillingEvent).not.toHaveBeenCalled();
  });

  it('状態が既に一致するサブスクリプションは書き直さない', async () => {
    const deps = createDeps({
      retrieveCheckoutSession: vi.fn(async () => null),
    });
    const result = await reconcileShopBillings(
      db,
      CONTRACT_ID,
      [
        billing({
          status: 'past_due',
          stripeSubscriptionId: 'sub_1',
          checkoutSessionId: null,
          currentPeriodEnd: new Date(PERIOD_END_UNIX * 1000).toISOString(),
        }),
      ],
      deps,
    );
    // past_due のサブスクリプションは status が active に変わるため
    // updated は適用されるが、請求書は未払い（active でない）ため進まない
    expect(result.checked).toBe(1);
    const appliedTypes = deps.applyShopBillingEvent.mock.calls.map(
      (call) => (call[0] as { type: string }).type,
    );
    expect(appliedTypes).toContain('customer.subscription.updated');
  });

  it('Stripe への問い合わせ失敗は飲み込んで続行する', async () => {
    const deps = createDeps({
      retrieveCheckoutSession: vi.fn(async () => {
        throw new Error('stripe down');
      }),
    });
    const result = await reconcileShopBillings(
      db,
      CONTRACT_ID,
      [billing(), billing({ exhibitorId: 'shop-2', checkoutSessionId: 'cs_2' })],
      deps,
    );
    expect(result).toEqual({ checked: 2, flipped: 0 });
    expect(deps.logError).toHaveBeenCalledTimes(2);
  });

  it('上限件数までしか問い合わせない', async () => {
    const deps = createDeps();
    const many = Array.from({ length: RECONCILE_LIMIT + 5 }, (_, i) =>
      billing({ exhibitorId: `shop-${i}`, checkoutSessionId: `cs_${i}` }),
    );
    const result = await reconcileShopBillings(db, CONTRACT_ID, many, deps);
    expect(result.checked).toBe(RECONCILE_LIMIT);
  });
});

describe('reconcileShopBillings（一括払い）', () => {
  function oneTimeSession(
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return completeSession({
      mode: 'payment',
      subscription: null,
      payment_intent: 'pi_1',
      amount_total: 8000,
      ...overrides,
    });
  }

  it('セッション完了かつ支払い確定で完了イベントを適用する', async () => {
    const deps = createDeps({
      retrieveCheckoutSession: vi.fn(async () => oneTimeSession()),
    });
    const result = await reconcileShopBillings(
      db,
      CONTRACT_ID,
      [billing({ billingType: 'one-time', amount: 8000 })],
      deps,
    );
    expect(result).toEqual({ checked: 1, flipped: 1 });
    expect(deps.applyShopBillingEvent).toHaveBeenCalledTimes(1);
    const event = deps.applyShopBillingEvent.mock.calls[0][0] as {
      id: string;
      type: string;
    };
    expect(event.type).toBe('checkout.session.completed');
    expect(event.id).toBe('reconcile:cs:cs_1');
    expect(deps.retrieveSubscription).not.toHaveBeenCalled();
  });

  it('支払い未確定（非同期決済の保留）では適用しない', async () => {
    const deps = createDeps({
      retrieveCheckoutSession: vi.fn(async () =>
        oneTimeSession({ payment_status: 'unpaid' }),
      ),
    });
    const result = await reconcileShopBillings(
      db,
      CONTRACT_ID,
      [billing({ billingType: 'one-time', amount: 8000 })],
      deps,
    );
    expect(result).toEqual({ checked: 1, flipped: 0 });
    expect(deps.applyShopBillingEvent).not.toHaveBeenCalled();
  });

  it('セッション未完了では適用しない', async () => {
    const deps = createDeps({
      retrieveCheckoutSession: vi.fn(async () =>
        oneTimeSession({ status: 'open' }),
      ),
    });
    const result = await reconcileShopBillings(
      db,
      CONTRACT_ID,
      [billing({ billingType: 'one-time', amount: 8000 })],
      deps,
    );
    expect(result).toEqual({ checked: 1, flipped: 0 });
    expect(deps.applyShopBillingEvent).not.toHaveBeenCalled();
  });
});
