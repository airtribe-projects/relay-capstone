import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Connection, ConnectionList, WORKSPACE_HEADER } from '@relay/contract';
import { createSessionRepository } from '@relay/db';
import { mintSessionToken, sessionCookie } from '../../../src/lib/session-token.js';
import { setTenancyMode } from '../../../src/tenancy/request-tenant.js';
import { startApi, type ApiHarness } from '../../support/api-harness.js';

// REQ-460 part four on a multi-mode api through a relay_api login: each org's admins see and
// change only their own org's connections, from any of its workspaces, and RLS is what holds it.
const KEK = Buffer.alloc(32, 5);
const ENV = {
  RELAY_PROFILE: 'production',
  RELAY_TENANCY: 'multi',
  RELAY_DEMO_TOKEN: '',
  RELAY_DEMO_TOKEN_DISABLED: 'true',
  RELAY_LOCAL_LOGIN: 'true',
  RELAY_SECRETS: 'true',
  RELAY_CONNECTIONS: 'true',
  RELAY_SECRETS_KEK: KEK.toString('base64'),
};
const TENANTS = [
  { org: 'org_oc_a', workspaces: ['ws_oc_a1', 'ws_oc_a2'] },
  { org: 'org_oc_b', workspaces: ['ws_oc_b1'] },
] as const;

let owner: ApiHarness;
let h: ApiHarness;
const admins: Record<string, Record<string, string>> = {};

/** A session for a new user who owns `org` and administers each of `workspaces`. */
async function orgAdmin(org: string, workspaces: readonly string[]) {
  const id = `usr_${randomUUID()}`;
  await owner.db
    .insertInto('users')
    .values({ id, email: `${id}@example.com`, email_verified_at: new Date() })
    .execute();
  await owner.db
    .insertInto('org_memberships')
    .values({ user_id: id, org_id: org, role: 'owner' })
    .execute();
  await owner.db
    .insertInto('workspace_memberships')
    .values(workspaces.map((w) => ({ workspace_id: w, user_id: id, role: 'admin' as const })))
    .execute();
  const minted = mintSessionToken();
  await createSessionRepository(owner.db).create({
    id: `ses_${randomUUID()}`,
    tokenSha256: minted.tokenSha256,
    userId: id,
    method: 'local',
    expiresAt: new Date(Date.now() + 600_000),
    userAgent: null,
  });
  return { cookie: sessionCookie(minted.token, 600).split(';')[0] ?? '', 'x-relay-csrf': '1' };
}

const call = (ws: string, method: 'GET' | 'PUT', url: string, body?: unknown) => {
  const headers = { ...(admins[ws] ?? {}), [WORKSPACE_HEADER]: ws };
  return h.app.inject({
    method,
    url,
    headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
};

const bearer = (origin: string) => ({
  type: 'bearer',
  config: {},
  secrets: { token: `tok-${origin}` },
  allowed_origins: [origin],
});

beforeAll(async () => {
  setTenancyMode('multi');
  owner = await startApi({ env: ENV });
  for (const t of TENANTS) {
    await owner.db.insertInto('organizations').values({ id: t.org, name: t.org }).execute();
    await owner.db
      .insertInto('workspaces')
      .values(t.workspaces.map((w) => ({ id: w, org_id: t.org, name: w })))
      .execute();
    const headers = await orgAdmin(t.org, t.workspaces);
    for (const w of t.workspaces) admins[w] = headers;
  }
  const login = `relay_oc_${randomBytes(5).toString('hex')}`;
  const secret = randomBytes(16).toString('hex');
  await owner.tdb.pool.query(`CREATE ROLE ${login} LOGIN PASSWORD '${secret}' IN ROLE relay_api`);
  const url = new URL(owner.tdb.url);
  url.username = login;
  url.password = secret;
  h = await startApi({
    database: owner.tdb,
    purgeLogin: false,
    env: { ...ENV, DATABASE_URL: url.toString() },
  });
});
afterAll(async () => {
  setTenancyMode('single');
  await h.close();
  await owner.close();
});

describe('org connections across orgs (REQ-460 part four, relay_api login)', () => {
  it("REQ-460: an org's connection is shared by its workspaces and invisible to another org", async () => {
    const a = await call('ws_oc_a1', 'PUT', '/org/connections/Shared', bearer('https://a.example'));
    expect(a.statusCode, a.body).toBe(201);
    // The other workspace of the same org sees it and adds the next version.
    const fromA2 = await call('ws_oc_a2', 'GET', '/org/connections/Shared');
    expect(fromA2.statusCode, fromA2.body).toBe(200);
    expect(Connection.parse(JSON.parse(fromA2.body)).allowed_origins).toEqual([
      'https://a.example:443',
    ]);
    const v2 = await call('ws_oc_a2', 'PUT', '/org/connections/Shared', {
      type: 'bearer',
      config: {},
      allowed_origins: ['https://a2.example'],
    });
    expect(Connection.parse(JSON.parse(v2.body))).toMatchObject({
      current_version: 2,
      versions: [{ secrets_from_version: 1 }, { secrets_from_version: 1 }],
    });
    // Org B sees none of it, and its own put of the same name is its own first version.
    const list = await call('ws_oc_b1', 'GET', '/org/connections');
    expect(ConnectionList.parse(JSON.parse(list.body)).connections).toEqual([]);
    expect((await call('ws_oc_b1', 'GET', '/org/connections/Shared')).statusCode).toBe(404);
    const b = await call('ws_oc_b1', 'PUT', '/org/connections/Shared', bearer('https://b.example'));
    expect(Connection.parse(JSON.parse(b.body))).toMatchObject({
      current_version: 1,
      allowed_origins: ['https://b.example:443'],
    });
    const rows = await owner.tdb.pool.query<{ org_id: string; n: number }>(
      `SELECT org_id, count(*)::int AS n FROM org_connection_versions GROUP BY 1 ORDER BY 1`,
    );
    expect(rows.rows).toEqual([
      { org_id: 'org_oc_a', n: 2 },
      { org_id: 'org_oc_b', n: 1 },
    ]);
    // Each org has its own key, and each write's audit row sits in the acting workspace.
    const keys = await owner.tdb.pool.query<{ org_id: string }>(
      'SELECT org_id FROM org_keys ORDER BY 1',
    );
    expect(keys.rows.map((r) => r.org_id)).toEqual(['org_oc_a', 'org_oc_b']);
    const audit = await owner.tdb.pool.query<{ workspace_id: string; v: number }>(
      `SELECT workspace_id, (summary->>'version')::int AS v FROM audit_events
        WHERE action = 'org_connection_version_added' ORDER BY id`,
    );
    expect(audit.rows).toEqual([
      { workspace_id: 'ws_oc_a1', v: 1 },
      { workspace_id: 'ws_oc_a2', v: 2 },
      { workspace_id: 'ws_oc_b1', v: 1 },
    ]);
  });
});
