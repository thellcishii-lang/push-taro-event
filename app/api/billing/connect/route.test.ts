// app/api/billing/connect/route.test.ts
// Stripe Connect 接続 API（主催者単位）:
// - GET: 接続状態を返す。プラットフォームキー未設定なら available: false
// - POST: アカウントが無ければ作り、オンボーディングリンクを返す
// - オプション OFF の契約は 404、未認証は 401
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getUidFromRequest: vi.fn(),
  passwordChangeBlock: vi.fn(),
  findEnabledBillingOrganizer: vi.fn(),
  getConnectState: vi.fn(),
  saveConnectState: vi.fn(),
  createConnectedAccount: vi.fn(),
  createOnboardingLink: vi.fn(),
  fetchConnectStatus: vi.fn(),
}));

vi.mock('@/lib/firebase-admin', () => ({ db: {} }));
vi.mock('@/lib/event-auth', () => ({
  getUidFromRequest: mocks.getUidFromRequest,
  passwordChangeBlock: mocks.passwordChangeBlock,
}));
vi.mock('@/lib/event-billing', () => ({
  findEnabledBillingOrganizer: mocks.findEnabledBillingOrganizer,
}));
vi.mock('@/lib/stripe-connect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/stripe-connect')>();
  return {
    ...actual,
    asConnectClient: () => ({}),
    createConnectClient: () => ({}),
    getConnectState: mocks.getConnectState,
    saveConnectState: mocks.saveConnectState,
    createConnectedAccount: mocks.createConnectedAccount,
    createOnboardingLink: mocks.createOnboardingLink,
    fetchConnectStatus: mocks.fetchConnectStatus,
  };
});

const { GET, POST } = await import('./route');

function request(method = 'GET') {
  return new Request('http://localhost/api/billing/connect', {
    method,
    headers: { Authorization: 'Bearer token' },
    ...(method === 'POST'
      ? { body: JSON.stringify({ eventId: 'event-1' }) }
      : {}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('STRIPE_CONNECT_SECRET_KEY', 'sk_test_platform');
  mocks.getUidFromRequest.mockResolvedValue('owner-1');
  mocks.passwordChangeBlock.mockResolvedValue(null);
  mocks.findEnabledBillingOrganizer.mockResolvedValue({
    contractId: 'contract-1',
    ownerUid: 'owner-1',
    companyName: '主催者商事',
    email: 'organizer@example.com',
    billingOptionEnabled: true,
  });
  mocks.getConnectState.mockResolvedValue(null);
  mocks.saveConnectState.mockImplementation(
    async (_db: unknown, _contractId: string, state: Record<string, unknown>) => ({
      ...state,
      updatedAt: '2026-12-14T00:00:00.000Z',
    }),
  );
  mocks.createConnectedAccount.mockResolvedValue('acct_1');
  mocks.createOnboardingLink.mockResolvedValue(
    'https://connect.stripe.test/onboarding',
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('GET /api/billing/connect', () => {
  it('未認証は 401', async () => {
    mocks.getUidFromRequest.mockResolvedValue(null);
    const res = await GET(request());
    expect(res.status).toBe(401);
  });

  it('オプション OFF の契約は 404', async () => {
    mocks.findEnabledBillingOrganizer.mockResolvedValue(null);
    const res = await GET(request());
    expect(res.status).toBe(404);
  });

  it('プラットフォームキー未設定なら available: false', async () => {
    vi.stubEnv('STRIPE_CONNECT_SECRET_KEY', '');
    const res = await GET(request());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.available).toBe(false);
    expect(body.connected).toBe(false);
  });

  it('未接続なら connected: false', async () => {
    const res = await GET(request());
    const body = await res.json();
    expect(body).toMatchObject({ available: true, connected: false });
  });

  it('接続済みなら Stripe から読み直して最新状態を返す', async () => {
    mocks.getConnectState.mockResolvedValue({
      accountId: 'acct_1',
      readyToProcessPayments: false,
      onboardingComplete: false,
      requirementsStatus: 'currently_due',
      updatedAt: '2026-12-13T00:00:00.000Z',
    });
    mocks.fetchConnectStatus.mockResolvedValue({
      accountId: 'acct_1',
      readyToProcessPayments: true,
      onboardingComplete: true,
      requirementsStatus: null,
    });
    const res = await GET(request());
    const body = await res.json();
    expect(body).toMatchObject({
      connected: true,
      readyToProcessPayments: true,
      onboardingComplete: true,
    });
    expect(mocks.saveConnectState).toHaveBeenCalled();
  });
});

describe('POST /api/billing/connect', () => {
  it('アカウントが無ければ作ってオンボーディングリンクを返す', async () => {
    const res = await POST(request('POST'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.url).toBe('https://connect.stripe.test/onboarding');
    expect(mocks.createConnectedAccount).toHaveBeenCalledWith(
      expect.anything(),
      { displayName: '主催者商事', contactEmail: 'organizer@example.com' },
    );
    expect(mocks.saveConnectState).toHaveBeenCalledWith(
      expect.anything(),
      'contract-1',
      expect.objectContaining({ accountId: 'acct_1' }),
    );
  });

  it('接続済みなら新しいアカウントは作らず続きのリンクを返す', async () => {
    mocks.getConnectState.mockResolvedValue({
      accountId: 'acct_1',
      readyToProcessPayments: false,
      onboardingComplete: false,
      requirementsStatus: 'currently_due',
      updatedAt: '2026-12-13T00:00:00.000Z',
    });
    const res = await POST(request('POST'));
    expect(res.status).toBe(200);
    expect(mocks.createConnectedAccount).not.toHaveBeenCalled();
    expect(mocks.createOnboardingLink).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ accountId: 'acct_1' }),
    );
  });

  it('プラットフォームキー未設定なら 400', async () => {
    vi.stubEnv('STRIPE_CONNECT_SECRET_KEY', '');
    const res = await POST(request('POST'));
    expect(res.status).toBe(400);
  });
});
