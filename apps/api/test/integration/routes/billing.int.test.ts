import { randomBytes, randomUUID } from 'node:crypto';
import {
  BillingPreview,
  BillingPrices,
  BillingRedirect,
  BillingState,
  CreatedApiKey,
  ErrorBody,
  WORKSPACE_HEADER,
  type OrgRole,
  type WorkspaceRole,
} from '@relay/contract';
import {
  createAccessRepository,
  createAuditRepository,
  createSessionRepository,
  createUnitOfWork,
  createUserRepository,
  DEFAULT_ORG_ID,
  DEFAULT_SCOPE,
  DEFAULT_WORKSPACE_ID,
} from '@relay/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashSessionToken, mintSessionToken } from '../../../src/lib/session-token.js';
import type { BillingGateway } from '../../../src/services/billing-service.js';
import { createUserAdminService } from '../../../src/services/user-admin-service.js';
import { setTenancyMode } from '../../../src/tenancy/request-tenant.js';
import { AUTH, startApi, type ApiHarness } from '../../support/api-harness.js';

// REQ-771 part three: the real wiring on a relay_api login, with Stripe faked at the gateway.
const ENV = {
  RELAY_PROFILE: 'production',
  RELAY_LOCAL_LOGIN: 'true',
  RELAY_BILLING: 'true',
  STRIPE_WEBHOOK_SECRET: 'whsec_billing_test_secret',
  STRIPE_SECRET_KEY: 'k'.repeat(32),
  STRIPE_TEAM_PRICE_ID: 'price_team1',
  STRIPE_TEAM_YEARLY_PRICE_ID: 'price_year1',
  RELAY_PUBLIC_URL: 'https://relay.example.com',
};
const customers: string[] = [];
const gateway: BillingGateway = {
  createCustomer: (orgId) => {
    customers.push(orgId);
    return Promise.resolve({ id: 'cus_int1' });
  },
  createCheckoutSession: () => {
    if (failNext) {
      failNext = false;
      return Promise.reject(new Error('stripe answered 500'));
    }
    sessions += 1;
    return Promise.resolve({
      id: `cs_int${String(sessions)}`,
      url: 'https://checkout.stripe.com/c/pay/cs_int',
    });
  },
  expireCheckoutSession: (id) => {
    expired.push(id);
    return Promise.resolve();
  },
  getCheckoutSession: () => Promise.resolve({ status: 'expired', subscriptionId: null }),
  createPortalSession: () =>
    Promise.resolve({ url: 'https://billing.stripe.com/p/session/ps_int' }),
  getPrice: (id) =>
    Promise.resolve({
      id,
      currency: 'eur',
      unitAmount: id === 'price_year1' ? 19000 : 1900,
      interval: id === 'price_year1' ? 'year' : 'month',
      intervalCount: 1,
    }),
  getSubscription: (id) =>
    Promise.resolve({
      id,
      itemId: 'si_int',
      price: {
        id: 'price_team1',
        currency: 'eur',
        unitAmount: 1900,
        interval: 'month',
        intervalCount: 1,
      },
    }),
  previewPriceChange: () => Promise.resolve({ amountDue: 17500, currency: 'eur', credit: -1500 }),
  changePrice: (change, key) => {
    changes.push({ priceId: change.priceId, key });
    return Promise.resolve({ pending: false, replayed: false });
  },
};
const changes: { priceId: string; key: string }[] = [];
const expired: string[] = [];
let sessions = 0;

let failNext = false;
let owner: ApiHarness;
let h: ApiHarness;
let ownerSession: Record<string, string>;
beforeAll(async () => {
  owner = await startApi({ env: ENV });
  const login = `relay_billing_${randomBytes(5).toString('hex')}`;
  const password = randomBytes(16).toString('hex');
  await owner.tdb.pool.query(`CREATE ROLE ${login} LOGIN PASSWORD '${password}' IN ROLE relay_api`);
  const url = new URL(owner.tdb.url);
  url.username = login;
  url.password = password;
  h = await startApi({
    database: owner.tdb,
    purgeLogin: false,
    env: { ...ENV, DATABASE_URL: url.toString() },
    billingGateway: gateway,
  });
  ownerSession = await member('owner');
});

async function member(
  role: WorkspaceRole,
  opts: { readonly orgRole?: OrgRole; readonly workspaceHeader?: boolean } = {},
): Promise<Record<string, string>> {
  const made = await createUserAdminService({
    uow: createUnitOfWork(owner.db, (ex) => ({
      users: createUserRepository(ex),
      access: createAccessRepository(ex, DEFAULT_SCOPE),
      audit: createAuditRepository(ex),
    })),
    hasher: {
      hash: () => Promise.reject(new Error('unused')),
      verify: () => Promise.resolve(false),
    },
  }).createSsoOnly({
    email: `billing-${randomUUID()}@example.com`,
    displayName: null,
    orgId: DEFAULT_ORG_ID,
    orgRole: opts.orgRole ?? 'member',
    workspaceId: DEFAULT_WORKSPACE_ID,
    workspaceRole: role,
  });
  if (!made.ok) throw new Error(made.error.message);
  const minted = mintSessionToken();
  await createSessionRepository(owner.db).create({
    id: `ses_${randomUUID()}`,
    tokenSha256: hashSessionToken(minted.token),
    userId: made.value.userId,
    method: 'oidc',
    expiresAt: new Date(Date.now() + 3_600_000),
    userAgent: null,
  });
  return {
    cookie: `__Host-relay_session=${minted.token}`,
    'x-relay-csrf': '1',
    ...(opts.workspaceHeader ? { [WORKSPACE_HEADER]: DEFAULT_WORKSPACE_ID } : {}),
  };
}
afterAll(async () => {
  await h.close();
  await owner.close();
});

const post = (path: string, body?: unknown, auth: Record<string, string> = ownerSession) =>
  h.app.inject({
    method: 'POST',
    url: path,
    headers: body === undefined ? auth : { ...auth, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });

describe('billing routes (REQ-771 part three)', () => {
  it('REQ-771: an org with no subscription reads none, checks out to Stripe, and has no portal yet', async () => {
    const state = await h.app.inject({ method: 'GET', url: '/billing', headers: ownerSession });
    expect(state.statusCode, state.body).toBe(200);
    expect(BillingState.parse(state.json())).toEqual({
      status: 'none',
      past_due_since: null,
      has_customer: false,
    });
    failNext = true;
    const failed = await post('/billing/checkout', { plan_key: 'team' });
    expect(failed.statusCode, failed.body).toBe(500);
    const checkout = await post('/billing/checkout', { plan_key: 'team' });
    expect(checkout.statusCode, checkout.body).toBe(200);
    expect(BillingRedirect.parse(checkout.json()).url).toBe(
      'https://checkout.stripe.com/c/pay/cs_int',
    );
    // The failed attempt made the customer first; Stripe's key replays it on the retry.
    expect(customers).toEqual(['org_default', 'org_default']);
    expect((await post('/billing/portal')).statusCode).toBe(404);
    expect((await post('/billing/checkout', { plan_key: 'contact' })).statusCode).toBe(400);
    const audit = await owner.tdb.pool.query(
      `SELECT action FROM audit_events WHERE area = 'platform' AND target_id = 'org_default'`,
    );
    expect(audit.rows).toEqual([{ action: 'checkout_started' }]);
  });

  it('REQ-771: a second checkout, at the other interval, expires the session the first opened', async () => {
    const stored = async () =>
      (
        await owner.tdb.pool.query<{ id: string | null }>(
          `SELECT checkout_session_id AS id FROM org_billing WHERE org_id = 'org_default'`,
        )
      ).rows[0]?.id;
    const first = await stored();
    expect(first).toMatch(/^cs_int\d+$/);
    const yearly = await post('/billing/checkout', { plan_key: 'team', interval: 'year' });
    expect(yearly.statusCode, yearly.body).toBe(200);
    expect(expired).toEqual([first]);
    expect(await stored()).toBe(`cs_int${String(sessions)}`);
    // The api role reads the column but can't write it past the function.
    const client = await owner.tdb.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE relay_api');
      await expect(
        client.query(`UPDATE org_billing SET checkout_session_id = NULL`),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it("REQ-771: a paid session goes back only while the stored one is still the caller's own", async () => {
    const client = await owner.tdb.pool.connect();
    const stored = async () =>
      (
        await client.query<{ id: string | null }>(
          `SELECT checkout_session_id AS id FROM org_billing WHERE org_id = 'org_default'`,
        )
      ).rows[0]?.id;
    const putBack = async (paid: string, own: string) =>
      (
        await client.query<{ done: boolean }>('SELECT relay_checkout_put_back($1, $2) AS done', [
          paid,
          own,
        ])
      ).rows[0]?.done;
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE relay_api');
      await client.query("SELECT set_config('relay.workspace_id', 'ws_default', true)");
      // A third tab stored its session after this request's: the paid one must not replace it.
      await client.query("SELECT relay_checkout_opened('cs_mine')");
      await client.query("SELECT relay_checkout_opened('cs_third')");
      expect(await putBack('cs_paid', 'cs_mine')).toBe(false);
      expect(await stored()).toBe('cs_third');
      expect(await putBack('cs_paid', 'cs_third')).toBe(true);
      expect(await stored()).toBe('cs_paid');
      await client.query('RESET ROLE');
      const grants = await client.query<{ role: string; can: boolean }>(
        `SELECT r.rolname AS role,
                has_function_privilege(r.rolname, 'relay_checkout_put_back(text,text)', 'EXECUTE') AS can
           FROM (VALUES ('relay_api'), ('relay_worker'), ('public')) r (rolname) ORDER BY 1`,
      );
      expect(grants.rows).toEqual([
        { role: 'public', can: false },
        { role: 'relay_api', can: true },
        { role: 'relay_worker', can: false },
      ]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('REQ-771: a live subscription refuses a second checkout and opens the portal', async () => {
    await owner.tdb.pool.query(
      `INSERT INTO org_billing (org_id, stripe_customer_id, stripe_subscription_id, status)
       VALUES ('org_default', 'cus_int1', 'sub_int1', 'active')
       ON CONFLICT (org_id) DO UPDATE SET stripe_customer_id = EXCLUDED.stripe_customer_id,
         stripe_subscription_id = EXCLUDED.stripe_subscription_id, status = 'active'`,
    );
    expect((await post('/billing/checkout', { plan_key: 'team' })).statusCode).toBe(400);
    const portal = await post('/billing/portal');
    expect(portal.statusCode, portal.body).toBe(200);
    expect(BillingRedirect.parse(portal.json()).url).toContain('billing.stripe.com');
    const audit = await owner.tdb.pool.query(
      `SELECT action FROM audit_events WHERE area = 'platform' AND action = 'portal_opened'`,
    );
    expect(audit.rowCount).toBe(1);
  });

  it('REQ-771: a live monthly subscription reads both prices, previews the move to yearly and applies it at the previewed time', async () => {
    const prices = await h.app.inject({
      method: 'GET',
      url: '/billing/prices',
      headers: ownerSession,
    });
    expect(prices.statusCode, prices.body).toBe(200);
    expect(BillingPrices.parse(prices.json())).toEqual({
      prices: [
        { plan_key: 'team', interval: 'month', amount: 1900, currency: 'eur' },
        { plan_key: 'team', interval: 'year', amount: 19000, currency: 'eur' },
      ],
      current_interval: 'month',
    });
    expect(
      (await post('/billing/preview', { plan_key: 'team', interval: 'month' })).statusCode,
    ).toBe(400);
    const quote = await post('/billing/preview', { plan_key: 'team', interval: 'year' });
    expect(quote.statusCode, quote.body).toBe(200);
    const preview = BillingPreview.parse(quote.json());
    expect(preview).toMatchObject({ mode: 'change', amount_due: 17500, credit: -1500 });
    const at = preview.proration_date ?? 0;
    const stale = await post('/billing/change', {
      plan_key: 'team',
      interval: 'year',
      proration_date: at - 3600,
    });
    expect(stale.statusCode, stale.body).toBe(400);
    const changed = await post('/billing/change', {
      plan_key: 'team',
      interval: 'year',
      proration_date: at,
    });
    expect(changed.statusCode, changed.body).toBe(204);
    expect(changes).toEqual([
      {
        priceId: 'price_year1',
        key: `relay-change-org_default-sub_int1-price_year1-${String(at)}`,
      },
    ]);
    const audit = await owner.tdb.pool.query(
      `SELECT summary FROM audit_events WHERE area = 'platform' AND action = 'billing_interval_changed'`,
    );
    expect(audit.rows).toEqual([{ summary: { plan_key: 'team', interval: 'year' } }]);
    // Only an owner's session may ask.
    const admin = await member('admin');
    expect(
      (await h.app.inject({ method: 'GET', url: '/billing/prices', headers: admin })).statusCode,
    ).toBe(403);
    expect(
      (await post('/billing/preview', { plan_key: 'team', interval: 'year' }, AUTH)).statusCode,
    ).toBe(403);
    expect(
      (
        await post(
          '/billing/change',
          { plan_key: 'team', interval: 'year', proration_date: at },
          admin,
        )
      ).statusCode,
    ).toBe(403);
  });

  it('REQ-771: an admin session, the demo token and an API key are all refused with 403', async () => {
    const admin = await member('admin');
    expect(
      (await h.app.inject({ method: 'GET', url: '/billing', headers: admin })).statusCode,
    ).toBe(403);
    expect((await post('/billing/portal', undefined, admin)).statusCode).toBe(403);
    expect((await h.app.inject({ method: 'GET', url: '/billing', headers: AUTH })).statusCode).toBe(
      403,
    );
    expect((await post('/billing/checkout', { plan_key: 'team' }, AUTH)).statusCode).toBe(403);
    const key = await h.app.inject({
      method: 'POST',
      url: '/api-keys',
      headers: { ...ownerSession, 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: 'all scopes',
        scopes: ['settings:manage', 'workflows:read'],
      }),
    });
    expect(key.statusCode, key.body).toBe(201);
    const bearer = { authorization: `Bearer ${CreatedApiKey.parse(key.json()).key}` };
    expect((await post('/billing/portal', undefined, bearer)).statusCode).toBe(403);
  });

  it('REQ-771, REQ-733: multi mode lets an org owner read and start billing', async () => {
    setTenancyMode('multi');
    try {
      await owner.tdb.pool.query(
        `UPDATE org_billing
         SET stripe_customer_id = NULL, stripe_subscription_id = NULL, status = 'none'
         WHERE org_id = 'org_default'`,
      );
      const orgOwner = await member('owner', { orgRole: 'owner', workspaceHeader: true });
      const state = await h.app.inject({ method: 'GET', url: '/billing', headers: orgOwner });
      expect(state.statusCode, state.body).toBe(200);
      expect(BillingState.parse(state.json())).toEqual({
        status: 'none',
        past_due_since: null,
        has_customer: false,
      });
      const checkout = await post('/billing/checkout', { plan_key: 'team' }, orgOwner);
      expect(checkout.statusCode, checkout.body).toBe(200);
      expect(BillingRedirect.parse(checkout.json()).url).toContain('checkout.stripe.com');
    } finally {
      setTenancyMode('single');
    }
  });

  it('REQ-771, REQ-733: multi mode refuses workspace owners who are not org owners', async () => {
    setTenancyMode('multi');
    try {
      for (const orgRole of ['admin', 'member'] as const) {
        const headers = await member('owner', { orgRole, workspaceHeader: true });
        const attempts = [
          h.app.inject({ method: 'GET', url: '/billing', headers }),
          h.app.inject({ method: 'GET', url: '/billing/prices', headers }),
          post('/billing/checkout', { plan_key: 'team' }, headers),
          post('/billing/portal', undefined, headers),
          post('/billing/preview', { plan_key: 'team', interval: 'year' }, headers),
          post(
            '/billing/change',
            { plan_key: 'team', interval: 'year', proration_date: Math.floor(Date.now() / 1000) },
            headers,
          ),
        ];
        for (const res of await Promise.all(attempts)) {
          expect(res.statusCode, res.body).toBe(403);
          const error = ErrorBody.parse(res.json()).error;
          expect(error.code).toBe('forbidden');
          // Pins the cause: the org-role gate refused, not some other multi-mode check.
          expect(error.message).toBe('Billing requires a signed-in org owner session');
        }
      }
    } finally {
      setTenancyMode('single');
    }
  });

  it('REQ-771: the routes are absent without a Stripe key', async () => {
    const webhookOnly = Object.fromEntries(
      Object.entries(ENV).filter(
        ([k]) =>
          k !== 'STRIPE_SECRET_KEY' &&
          k !== 'STRIPE_TEAM_PRICE_ID' &&
          k !== 'STRIPE_TEAM_YEARLY_PRICE_ID',
      ),
    );
    const api = await startApi({ database: owner.tdb, purgeLogin: false, env: webhookOnly });
    try {
      expect(
        (await api.app.inject({ method: 'GET', url: '/billing', headers: AUTH })).statusCode,
      ).toBe(404);
    } finally {
      await api.close();
    }
  });
});
