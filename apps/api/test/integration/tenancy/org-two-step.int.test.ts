import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OrgTwoStep, SwitcherOrg, WORKSPACE_HEADER } from '@relay/contract';
import { createSessionRepository, DEFAULT_WORKSPACE_ID } from '@relay/db';
import { createArgon2Hasher } from '../../../src/lib/password.js';
import { mintSessionToken, sessionCookie } from '../../../src/lib/session-token.js';
import { setTenancyMode } from '../../../src/tenancy/request-tenant.js';
import { startApi, type ApiHarness } from '../../support/api-harness.js';

// REQ-725 (D-3236): the owner's two-step for members switch on a multi-mode api, through a
// relay_api login, so the owner's functions and their grants are what answer.
const ENV = {
  RELAY_PROFILE: 'production',
  RELAY_TENANCY: 'multi',
  RELAY_DEMO_TOKEN: '',
  RELAY_DEMO_TOKEN_DISABLED: 'true',
  RELAY_LOCAL_LOGIN: 'true',
  // The org SSO routes are gated too, so they are on here as their own tests have them.
  RELAY_ORG_SSO: 'true',
  RELAY_SECRETS: 'true',
  RELAY_SECRETS_KEK: Buffer.alloc(32, 9).toString('base64'),
};
const JSON_TYPE = { 'content-type': 'application/json' };
const PASSWORD = 'correct horse battery staple';
const SLUG = 'two-step-one';
const WS = 'ws_two_step_one';
let owner: ApiHarness;
let h: ApiHarness;
let address = 0;
let apiUrl = '';

interface Person {
  readonly id: string;
  readonly email: string;
  readonly headers: Record<string, string>;
}

async function person(email: string): Promise<Person> {
  const id = `usr_${randomUUID()}`;
  await owner.db.insertInto('users').values({ id, email, email_verified_at: new Date() }).execute();
  const minted = mintSessionToken();
  await createSessionRepository(owner.db).create({
    id: `ses_${randomUUID()}`,
    tokenSha256: minted.tokenSha256,
    userId: id,
    method: 'local',
    expiresAt: new Date(Date.now() + 60_000),
    userAgent: null,
  });
  const cookie = sessionCookie(minted.token, 60).split(';')[0] ?? '';
  return { id, email, headers: { cookie, 'x-relay-csrf': '1' } };
}

const send = (
  headers: Record<string, string>,
  method: 'GET' | 'PUT' | 'POST',
  url: string,
  body?: unknown,
) =>
  h.app.inject({
    method,
    url,
    headers: { ...headers, ...(body === undefined ? {} : JSON_TYPE) },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });

/** Signs in on the password, and reads the workspace's runs with that session. */
async function readRuns(email: string): Promise<{ statusCode: number; body: string }> {
  const res = await h.app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: { 'x-relay-csrf': '1', ...JSON_TYPE },
    payload: JSON.stringify({ email, password: PASSWORD }),
    // Each sign-in from its own address, so no earlier refusal counts toward a lockout.
    remoteAddress: `203.0.113.${String(++address)}`,
  });
  expect(res.statusCode, res.body).toBe(200);
  const raw = res.headers['set-cookie'];
  const cookie = (Array.isArray(raw) ? raw[0] : raw)?.split(';')[0] ?? '';
  return h.app.inject({
    url: '/runs',
    headers: { cookie, 'x-relay-csrf': '1', [WORKSPACE_HEADER]: WS },
  });
}

let ana: Person;
let zed: Person;
let mo: Person;
let al: Person;
let bo: Person;
let stranger: Person;

beforeAll(async () => {
  setTenancyMode('multi');
  owner = await startApi({ env: ENV });
  ana = await person('ana@example.com');
  zed = await person('zed@example.com');
  mo = await person('mo@example.com');
  al = await person('al@example.com');
  bo = await person('bo@example.com');
  stranger = await person('stranger@example.com');
  const login = `relay_o2s_${randomBytes(5).toString('hex')}`;
  const secret = randomBytes(16).toString('hex');
  await owner.tdb.pool.query(`CREATE ROLE ${login} LOGIN PASSWORD '${secret}' IN ROLE relay_api`);
  const url = new URL(owner.tdb.url);
  url.username = login;
  url.password = secret;
  apiUrl = url.toString();
  h = await startApi({
    database: owner.tdb,
    purgeLogin: false,
    env: { ...ENV, DATABASE_URL: apiUrl },
  });
  // Ana owns the org, Zed is an admin and Mo a plain member; Zed and Mo have a password and no
  // TOTP, and share a workspace, so the org's rule is what decides whether they may act.
  const made = await send(ana.headers, 'POST', '/orgs', { name: SLUG, slug: SLUG });
  expect(made.statusCode, made.body).toBe(201);
  const orgId = SwitcherOrg.parse(JSON.parse(made.body)).id;
  await owner.db
    .insertInto('org_memberships')
    .values([
      { user_id: zed.id, org_id: orgId, role: 'admin' },
      { user_id: mo.id, org_id: orgId, role: 'member' },
      { user_id: al.id, org_id: orgId, role: 'admin' },
      { user_id: bo.id, org_id: orgId, role: 'member' },
    ])
    .execute();
  await owner.db.insertInto('workspaces').values({ id: WS, org_id: orgId, name: WS }).execute();
  await owner.db
    .insertInto('workspace_memberships')
    .values([
      { workspace_id: WS, user_id: zed.id, role: 'admin' },
      { workspace_id: WS, user_id: mo.id, role: 'editor' },
    ])
    .execute();
  const hash = await createArgon2Hasher().hash(PASSWORD);
  await owner.db
    .insertInto('user_credentials')
    .values([
      { user_id: zed.id, password_hash: hash, totp_secret: null },
      { user_id: mo.id, password_hash: hash, totp_secret: null },
      // Al (admin) and Bo (member) have TOTP on, so the org routes answer them on their role
      // alone (D-3421).
      { user_id: al.id, password_hash: hash, totp_secret: randomBytes(20) },
      { user_id: bo.id, password_hash: hash, totp_secret: randomBytes(20) },
    ])
    .execute();
});
afterAll(async () => {
  setTenancyMode('single');
  await h.close();
  await owner.close();
});

describe('org two-step for members routes (REQ-725, D-3236)', () => {
  it('REQ-725: any member reads the switch and a non-member hears the org is missing', async () => {
    for (const who of [ana, al, bo]) {
      const res = await send(who.headers, 'GET', `/orgs/${SLUG}/two-step`);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(OrgTwoStep.parse(JSON.parse(res.body))).toEqual({ requireMemberTotp: true });
    }
    const missing = await send(stranger.headers, 'GET', `/orgs/${SLUG}/two-step`);
    expect(missing.statusCode).toBe(404);
    expect(JSON.parse(missing.body)).toMatchObject({ error: { code: 'not_found' } });
    const signedOut = await send({ 'x-relay-csrf': '1' }, 'GET', `/orgs/${SLUG}/two-step`);
    expect(signedOut.statusCode).toBe(401);
  });

  it('REQ-725: an admin or member is refused the change, a stranger hears 404, and the body is strict', async () => {
    const off = { requireMemberTotp: false };
    for (const who of [al, bo]) {
      const res = await send(who.headers, 'PUT', `/orgs/${SLUG}/two-step`, off);
      expect(res.statusCode, res.body).toBe(403);
      expect(JSON.parse(res.body)).toMatchObject({ error: { code: 'forbidden' } });
    }
    expect((await send(stranger.headers, 'PUT', `/orgs/${SLUG}/two-step`, off)).statusCode).toBe(
      404,
    );
    const noCsrf = await send(
      { cookie: ana.headers['cookie'] ?? '' },
      'PUT',
      `/orgs/${SLUG}/two-step`,
      off,
    );
    expect(noCsrf.statusCode).toBe(403);
    const extra = await send(ana.headers, 'PUT', `/orgs/${SLUG}/two-step`, { ...off, more: 1 });
    expect(extra.statusCode).toBe(400);
    const read = await send(bo.headers, 'GET', `/orgs/${SLUG}/two-step`);
    expect(JSON.parse(read.body)).toEqual({ requireMemberTotp: true });
  });

  it('REQ-725: the owner turns it off (204) and a member without TOTP can then act', async () => {
    const before = await readRuns(mo.email);
    expect(before.statusCode, before.body).toBe(403);
    expect(JSON.parse(before.body)).toMatchObject({ error: { code: 'totp_enrolment_required' } });
    const res = await send(ana.headers, 'PUT', `/orgs/${SLUG}/two-step`, {
      requireMemberTotp: false,
    });
    expect(res.statusCode, res.body).toBe(204);
    expect(res.body).toBe('');
    const read = await send(mo.headers, 'GET', `/orgs/${SLUG}/two-step`);
    expect(JSON.parse(read.body)).toEqual({ requireMemberTotp: false });
    const after = await readRuns(mo.email);
    expect(after.statusCode, after.body).toBe(200);
  });

  it("REQ-725: a workspace's require-TOTP-for-admins rule still blocks an admin once the switch is off", async () => {
    // Off, whatever an earlier test left, so this one runs alone too.
    const off = await send(ana.headers, 'PUT', `/orgs/${SLUG}/two-step`, {
      requireMemberTotp: false,
    });
    expect(off.statusCode, off.body).toBe(204);
    // Before the admin rule is set, the switch alone lets the admin in.
    expect((await readRuns(zed.email)).statusCode).toBe(200);
    await owner.db
      .insertInto('workspace_settings')
      .values({
        workspace_id: WS,
        key: 'require_totp_for_admins',
        value: JSON.stringify(1),
        version: 1,
        changed_by: 'test',
      })
      .execute();
    // A fresh api, so no earlier read has the workspace setting cached.
    const fresh = await startApi({
      database: owner.tdb,
      purgeLogin: false,
      env: { ...ENV, DATABASE_URL: apiUrl },
    });
    const was = h;
    h = fresh;
    try {
      const blocked = await readRuns(zed.email);
      expect(blocked.statusCode, blocked.body).toBe(403);
      // The admin rule's own refusal, not the shared-org one.
      expect(JSON.parse(blocked.body)).toMatchObject({ error: { code: 'forbidden' } });
      expect(blocked.body).toContain('Admins and owners must enrol');
      expect((await readRuns(mo.email)).statusCode).toBe(200);
    } finally {
      h = was;
      await fresh.close();
    }
  });
});

describe('org routes and an owner without two-step (REQ-725, D-3421)', () => {
  const GATED = 'two-step-gated';
  let ola: Person;
  let pat: Person;

  beforeAll(async () => {
    // Ola owns the org and Pat is a plain member; both sign in on a password with no TOTP, so
    // the org being shared is what puts the two-step rule on them.
    ola = await person('ola@example.com');
    pat = await person('pat@example.com');
    const made = await send(ola.headers, 'POST', '/orgs', { name: GATED, slug: GATED });
    expect(made.statusCode, made.body).toBe(201);
    const orgId = SwitcherOrg.parse(JSON.parse(made.body)).id;
    await owner.db
      .insertInto('org_memberships')
      .values({ user_id: pat.id, org_id: orgId, role: 'member' })
      .execute();
    const hash = await createArgon2Hasher().hash(PASSWORD);
    await owner.db
      .insertInto('user_credentials')
      .values([
        { user_id: ola.id, password_hash: hash, totp_secret: null },
        { user_id: pat.id, password_hash: hash, totp_secret: null },
      ])
      .execute();
  });

  it('REQ-725: an unenrolled owner gets the enrolment answer on the org admin routes', async () => {
    const tries: [method: 'GET' | 'PUT' | 'POST', url: string, body?: unknown][] = [
      ['GET', `/orgs/${GATED}/members`],
      ['PUT', `/orgs/${GATED}/two-step`, { requireMemberTotp: false }],
      ['GET', `/orgs/${GATED}/access`],
      ['POST', `/orgs/${GATED}/transfer`, { user_id: pat.id }],
      ['GET', `/orgs/${GATED}/sso`],
    ];
    for (const [method, url, body] of tries) {
      const res = await send(ola.headers, method, url, body);
      expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(403);
      expect(JSON.parse(res.body)).toMatchObject({ error: { code: 'totp_enrolment_required' } });
    }
    const org = await owner.db
      .selectFrom('organizations')
      .select(['require_member_totp'])
      .where('slug', '=', GATED)
      .executeTakeFirstOrThrow();
    expect(org.require_member_totp).toBe(true);
    const members = await owner.db
      .selectFrom('org_memberships')
      .select(['user_id', 'role'])
      .where('user_id', '=', ola.id)
      .execute();
    expect(members).toEqual([{ user_id: ola.id, role: 'owner' }]);
  });

  it('REQ-725: an unenrolled member still lists their orgs, opens their account and can leave', async () => {
    expect((await send(pat.headers, 'GET', '/me/orgs')).statusCode).toBe(200);
    expect((await send(pat.headers, 'GET', '/account')).statusCode).toBe(200);
    const preview = await send(pat.headers, 'GET', `/orgs/${GATED}/members/${pat.id}/removal`);
    expect(preview.statusCode, preview.body).toBe(200);
    const leave = await h.app.inject({
      method: 'DELETE',
      url: `/orgs/${GATED}/members/${pat.id}`,
      headers: pat.headers,
    });
    expect(leave.statusCode, leave.body).toBe(200);
    // With Pat gone the org is no longer shared, so the owner's own routes answer again.
    const list = await send(ola.headers, 'GET', `/orgs/${GATED}/members`);
    expect(list.statusCode, list.body).toBe(200);
  });
});

describe("org routes and the admins' rule (REQ-725, D-3421)", () => {
  const SOLO = 'two-step-solo';
  let quin: Person;
  let soloWs = '';

  /** A fresh api, so no earlier read has a workspace setting cached. */
  async function asFreshApi<T>(fn: () => Promise<T>): Promise<T> {
    const fresh = await startApi({
      database: owner.tdb,
      purgeLogin: false,
      env: { ...ENV, DATABASE_URL: apiUrl },
    });
    const was = h;
    h = fresh;
    try {
      return await fn();
    } finally {
      h = was;
      await fresh.close();
    }
  }

  const adminRuleOn = (workspaceId: string) =>
    owner.db
      .insertInto('workspace_settings')
      .values({
        workspace_id: workspaceId,
        key: 'require_totp_for_admins',
        value: JSON.stringify(1),
        version: 1,
        changed_by: 'test',
      })
      .execute();

  beforeAll(async () => {
    // Quin owns an org alone, on a password with no TOTP, so the shared-org rule never applies.
    quin = await person('quin@example.com');
    const made = await send(quin.headers, 'POST', '/orgs', { name: SOLO, slug: SOLO });
    expect(made.statusCode, made.body).toBe(201);
    const orgId = SwitcherOrg.parse(JSON.parse(made.body)).id;
    soloWs = (
      await owner.db
        .selectFrom('workspaces')
        .select('id')
        .where('org_id', '=', orgId)
        .executeTakeFirstOrThrow()
    ).id;
    await owner.db
      .insertInto('user_credentials')
      .values({
        user_id: quin.id,
        password_hash: await createArgon2Hasher().hash(PASSWORD),
        totp_secret: null,
      })
      .execute();
  });
  afterAll(async () => {
    await owner.db
      .deleteFrom('workspace_settings')
      .where('workspace_id', '=', DEFAULT_WORKSPACE_ID)
      .where('key', '=', 'require_totp_for_admins')
      .execute();
  });

  it("REQ-725: the default workspace's admin rule does not refuse another org's owner", async () => {
    await adminRuleOn(DEFAULT_WORKSPACE_ID);
    const res = await asFreshApi(() => send(quin.headers, 'GET', `/orgs/${SOLO}/members`));
    expect(res.statusCode, res.body).toBe(200);
  });

  it("REQ-725: the admin rule on in one of the org's workspaces refuses its unenrolled owner", async () => {
    await adminRuleOn(soloWs);
    const res = await asFreshApi(() => send(quin.headers, 'GET', `/orgs/${SOLO}/members`));
    expect(res.statusCode, res.body).toBe(403);
    expect(JSON.parse(res.body)).toMatchObject({ error: { code: 'forbidden' } });
    expect(res.body).toContain('Admins and owners must enrol');
  });
});
