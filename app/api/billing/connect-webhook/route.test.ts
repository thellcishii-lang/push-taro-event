// app/api/billing/connect-webhook/route.test.ts
// Stripe Connect 通常 Webhook 受信口:
// - 署名検証に失敗したら 400
// - イベントの account から契約を特定して出店者課金の適用経路へ渡す
// - 契約が特定できないイベントは受け取りだけして 200
// - 未設定（プラットフォームキー／署名シークレット無し）は 400
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  constructEvent: vi.fn(),
  findContractIdByConnectAccount: vi.fn(),
  applyStripeWebhookEffect: vi.fn(),
}));

vi.mock('@/lib/firebase-admin', () => ({ db: {} }));
vi.mock('@/lib/event-billing', () => ({
  applyStripeWebhookEffect: mocks.applyStripeWebhookEffect,
}));
vi.mock('@/lib/stripe-connect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/stripe-connect')>();
  return {
    ...actual,
    asConnectClient: () => ({
      webhooks: { constructEvent: mocks.constructEvent },
    }),
    createConnectClient: () => ({}),
    findContractIdByConnectAccount: mocks.findContractIdByConnectAccount,
  };
});

const { POST } = await import('./route');

function request(signature: string | null = 't=1,v1=sig') {
  return new Request('http://localhost/api/billing/connect-webhook', {
    method: 'POST',
    headers: signature ? { 'stripe-signature': signature } : {},
    body: '{}',
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('STRIPE_CONNECT_SECRET_KEY', 'sk_test_platform');
  vi.stubEnv('STRIPE_CONNECT_WEBHOOK_SECRET', 'whsec_test');
  mocks.findContractIdByConnectAccount.mockResolvedValue('contract-1');
  mocks.applyStripeWebhookEffect.mockResolvedValue({
    applied: true,
    duplicate: false,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('POST /api/billing/connect-webhook', () => {
  it('署名シークレット未設定は 400', async () => {
    vi.stubEnv('STRIPE_CONNECT_WEBHOOK_SECRET', '');
    const res = await POST(request());
    expect(res.status).toBe(400);
    expect(mocks.applyStripeWebhookEffect).not.toHaveBeenCalled();
  });

  it('署名が無ければ 400', async () => {
    const res = await POST(request(null));
    expect(res.status).toBe(400);
  });

  it('署名検証に失敗したら 400', async () => {
    mocks.constructEvent.mockImplementation(() => {
      throw new Error('bad signature');
    });
    const res = await POST(request());
    expect(res.status).toBe(400);
    expect(mocks.applyStripeWebhookEffect).not.toHaveBeenCalled();
  });

  it('account から契約を特定して適用経路へ渡す', async () => {
    const event = {
      id: 'evt_1',
      type: 'invoice.paid',
      account: 'acct_1',
      data: { object: { id: 'in_1', metadata: {} } },
    };
    mocks.constructEvent.mockReturnValue(event);
    const res = await POST(request());
    expect(res.status).toBe(200);
    expect(mocks.findContractIdByConnectAccount).toHaveBeenCalledWith(
      expect.anything(),
      'acct_1',
    );
    expect(mocks.applyStripeWebhookEffect).toHaveBeenCalledWith(
      expect.anything(),
      'contract-1',
      event,
    );
    const body = await res.json();
    expect(body).toMatchObject({ received: true, applied: true });
  });

  it('account が無ければ metadata の contractId で特定する', async () => {
    mocks.findContractIdByConnectAccount.mockResolvedValue(null);
    mocks.constructEvent.mockReturnValue({
      id: 'evt_2',
      type: 'invoice.paid',
      data: { object: { id: 'in_1', metadata: { contractId: 'contract-9' } } },
    });
    const res = await POST(request());
    expect(res.status).toBe(200);
    expect(mocks.applyStripeWebhookEffect).toHaveBeenCalledWith(
      expect.anything(),
      'contract-9',
      expect.anything(),
    );
  });

  it('契約が特定できないイベントは受け取りだけして 200', async () => {
    mocks.findContractIdByConnectAccount.mockResolvedValue(null);
    mocks.constructEvent.mockReturnValue({
      id: 'evt_3',
      type: 'invoice.paid',
      account: 'acct_unknown',
      data: { object: { id: 'in_1', metadata: {} } },
    });
    const res = await POST(request());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ received: true, applied: false });
    expect(mocks.applyStripeWebhookEffect).not.toHaveBeenCalled();
  });
});
