import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalKeyWrapper, dataKeyAad, kekId, open, secretAad } from '@relay/clients';
import { Connection, ConnectionList, ErrorBody, TriggerResponse } from '@relay/contract';
import {
  createAuditRepository,
  createUnitOfWork,
  createUserRepository,
  DEFAULT_ORG_ID,
  DEFAULT_WORKSPACE_ID,
  type WorkspaceRole,
} from '@relay/db';
import { createArgon2Hasher } from '../../../src/lib/password.js';
import { createLogger } from '../../../src/observability/logger.js';
import { TOTP_STEP_SECONDS, totpAt } from '../../../src/lib/totp.js';
import { createUserAdminService } from '../../../src/services/user-admin-service.js';
import { AUTH, startApi, type ApiHarness } from '../../support/api-harness.js';
import { base32Decode } from '../../support/base32.js';

// REQ-460 part four: the org's connections, managed by its owners and admins from any of its
// workspaces, sealed under the org key and audited in the acting workspace's trail.

const KEK = Buffer.alloc(32, 7);
const TOKEN = 'tok_org_never-print-this-one';
const ENV = {
  RELAY_PROFILE: 'production',
  RELAY_LOCAL_LOGIN: 'true',
  RELAY_SECRETS: 'true',
  RELAY_CONNECTIONS: 'true',
  RELAY_SECRETS_KEK: KEK.toString('base64'),
};
const errorOf = (body: string) => ErrorBody.parse(JSON.parse(body)).error;

let h: ApiHarness;
const logLines: string[] = [];
beforeAll(async () => {
  h = await startApi({
    env: ENV,
    logger: createLogger({ level: 'trace' }, { write: (line: string) => logLines.push(line) }),
  });
});
afterAll(async () => h.close());

let signIns = 0;
async function signIn(
  role: WorkspaceRole,
  orgRole: 'owner' | 'admin' | 'member',
  where: { orgId: string; workspaceId: string } = {
    orgId: DEFAULT_ORG_ID,
    workspaceId: DEFAULT_WORKSPACE_ID,
  },
) {
  const password = 'correct horse battery staple';
  signIns += 1;
  const email = `org-conn-${role}-${orgRole}-${String(signIns)}@example.com`;
  const users = createUserAdminService({
    uow: createUnitOfWork(h.db, (ex) => ({
      users: createUserRepository(ex),
      audit: createAuditRepository(ex),
    })),
    hasher: createArgon2Hasher(),
  });
  const created = await users.create({
    email,
    password,
    displayName: null,
    orgId: where.orgId,
    orgRole,
    workspaceId: where.workspaceId,
    workspaceRole: role,
  });
  if (!created.ok) throw new Error(created.error.message);
  const step = Math.floor(Date.now() / 1_000 / TOTP_STEP_SECONDS);
  const code = totpAt(base32Decode(created.value.totpSecretBase32), step);
  const login = await h.app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: { 'x-relay-csrf': '1' },
    payload: { email, password, code },
  });
  expect(login.statusCode, login.body).toBe(200);
  const cookie = String(login.headers['set-cookie']).split(';')[0] ?? '';
  return { id: created.value.userId, headers: { cookie, 'x-relay-csrf': '1' } };
}

const bearer = (over: Record<string, unknown> = {}) => ({
  type: 'bearer',
  config: {},
  secrets: { token: TOKEN },
  allowed_origins: ['https://API.Example.com'],
  ...over,
});

const put = (headers: Record<string, string>, name: string, body: unknown) =>
  h.app.inject({
    method: 'PUT',
    url: `/org/connections/${name}`,
    headers: { ...headers, 'content-type': 'application/json' },
    payload: JSON.stringify(body),
  });

async function auditFor(name: string) {
  const res = await h.tdb.pool.query<{
    workspace_id: string;
    area: string;
    action: string;
    target_type: string;
    summary: Record<string, unknown>;
  }>(
    `SELECT workspace_id, area, action, target_type, summary FROM audit_events
      WHERE target_type = 'org_connection' AND target_id = $1 ORDER BY id`,
    [name],
  );
  return res.rows;
}

describe('/org/connections (production profile, RELAY_CONNECTIONS on)', () => {
  it('REQ-460: an org admin stores version 1 sealed under the org key, bound to the org, and nothing carries the credential', async () => {
    const admin = await signIn('admin', 'admin');
    const res = await put(admin.headers, 'Crm', bearer());
    expect(res.statusCode, res.body).toBe(201);
    const made = Connection.parse(JSON.parse(res.body));
    expect(made).toMatchObject({
      name: 'Crm',
      type: 'bearer',
      status: 'unchecked',
      current_version: 1,
      allowed_origins: ['https://api.example.com:443'],
      versions: [{ version: 1, secrets_from_version: 1 }],
    });
    expect(res.body).not.toContain(TOKEN);
    const row = (
      await h.tdb.pool.query<{ ciphertext: Buffer; kek_id: string; wrapped_key: Buffer }>(
        `SELECT v.ciphertext, k.kek_id, k.wrapped_key
           FROM org_connection_versions v JOIN org_keys k USING (org_id)
          WHERE v.org_id = $1 AND v.name = 'Crm' AND v.version = 1`,
        [DEFAULT_ORG_ID],
      )
    ).rows[0];
    if (row === undefined) throw new Error('no stored version');
    const wrapper = createLocalKeyWrapper(KEK);
    const key = await wrapper.unwrap(row.wrapped_key, row.kek_id, dataKeyAad(DEFAULT_ORG_ID));
    expect(
      JSON.parse(
        open(key, row.ciphertext, secretAad(DEFAULT_ORG_ID, 'connection:Crm', 1)).toString(),
      ),
    ).toEqual({ token: TOKEN });
    // Not as the workspace's connection of that name.
    expect(() =>
      open(key, row.ciphertext, secretAad(DEFAULT_WORKSPACE_ID, 'connection:Crm', 1)),
    ).toThrow();
    // Nothing is in the workspace's own connections.
    expect((await h.tdb.pool.query(`SELECT 1 FROM connections WHERE name = 'Crm'`)).rowCount).toBe(
      0,
    );
    expect(await auditFor('Crm')).toEqual([
      {
        workspace_id: DEFAULT_WORKSPACE_ID,
        area: 'secrets',
        action: 'org_connection_version_added',
        target_type: 'org_connection',
        summary: {
          org_id: DEFAULT_ORG_ID,
          version: 1,
          type: 'bearer',
          allowed_origins: ['https://api.example.com:443'],
          idempotency: 'unknown',
          secrets_changed: true,
          org_key: { change: 'created', after: { kek_id: kekId(KEK) } },
        },
      },
    ]);
    expect(logLines.join('\n')).not.toContain(TOKEN);
  });

  it('REQ-460: a put without secrets keeps the current credentials; a new type needs its own', async () => {
    const owner = await signIn('owner', 'owner');
    const narrowed = await put(owner.headers, 'Crm', {
      type: 'bearer',
      config: {},
      allowed_origins: ['https://api.example.com', 'https://eu.example.com'],
      idempotency: 'honoured',
    });
    expect(narrowed.statusCode, narrowed.body).toBe(201);
    expect(Connection.parse(JSON.parse(narrowed.body))).toMatchObject({
      current_version: 2,
      idempotency: 'honoured',
      versions: [
        { version: 2, secrets_from_version: 1 },
        { version: 1, secrets_from_version: 1 },
      ],
    });
    const retype = await put(owner.headers, 'Crm', {
      type: 'api_key',
      config: { header: 'X-Api-Key' },
      allowed_origins: ['https://api.example.com'],
    });
    expect(retype.statusCode).toBe(422);
    expect(errorOf(retype.body).code).toBe('connection_secrets_required');
    expect((await auditFor('Crm')).map((r) => r.summary['secrets_changed'])).toEqual([true, false]);
  });

  it('REQ-460: the static types only, with part one schema checks', async () => {
    const admin = await signIn('admin', 'owner');
    const oauth = await put(admin.headers, 'Oauthy', {
      type: 'oauth2_client_credentials',
      config: { token_url: 'https://auth.example.com/token', client_id: 'x' },
      secrets: { client_secret: 's' },
      allowed_origins: ['https://api.example.com'],
    });
    expect(oauth.statusCode).toBe(400);
    const badHeader = await put(admin.headers, 'Keyed', {
      type: 'api_key',
      config: { header: 'Host' },
      secrets: { key: 'k' },
      allowed_origins: ['https://api.example.com'],
    });
    expect(badHeader.statusCode).toBe(400);
    const badOrigin = await put(
      admin.headers,
      'Keyed',
      bearer({ allowed_origins: ['https://x/a'] }),
    );
    expect(badOrigin.statusCode).toBe(400);
  });

  it('REQ-460: members, workspace admins who are not org admins, API keys and the demo token are refused', async () => {
    const wsAdmin = await signIn('admin', 'member');
    const member = await signIn('editor', 'member');
    for (const headers of [wsAdmin.headers, member.headers, AUTH]) {
      const list = await h.app.inject({ method: 'GET', url: '/org/connections', headers });
      expect(list.statusCode).toBe(403);
      expect((await put(headers, 'Nope', bearer())).statusCode).toBe(403);
    }
    const key = await h.app.inject({
      method: 'GET',
      url: '/org/connections',
      headers: { authorization: 'Bearer rly_live_abcdefghijklmnopqrstuvwxyz0123456789' },
    });
    expect(key.statusCode).toBe(401);
    expect(
      (await h.tdb.pool.query(`SELECT 1 FROM org_connections WHERE name = 'Nope'`)).rowCount,
    ).toBe(0);
  });

  it('REQ-460: disable and enable change the org connection once each, audited', async () => {
    const admin = await signIn('admin', 'admin');
    const toggle = (verb: string) =>
      h.app.inject({ method: 'POST', url: `/org/connections/Crm/${verb}`, headers: admin.headers });
    expect(Connection.parse(JSON.parse((await toggle('disable')).body)).status).toBe('disabled');
    expect((await toggle('disable')).statusCode).toBe(200);
    expect(Connection.parse(JSON.parse((await toggle('enable')).body)).status).toBe('unchecked');
    const actions = (await auditFor('Crm')).map((r) => r.action);
    expect(actions.filter((a) => a !== 'org_connection_version_added')).toEqual([
      'org_connection_disabled',
      'org_connection_enabled',
    ]);
    const list = await h.app.inject({
      method: 'GET',
      url: '/org/connections',
      headers: admin.headers,
    });
    expect(ConnectionList.parse(JSON.parse(list.body)).connections.map((c) => c.name)).toEqual([
      'Crm',
    ]);
  });
  it('REQ-460: a trigger pins the org version, and a workspace connection of the same name wins, even disabled', async () => {
    const admin = await signIn('admin', 'owner');
    const call = (path: string, body?: unknown, method: 'POST' | 'PUT' = 'POST') =>
      h.app.inject({
        method,
        url: path,
        headers: body === undefined ? AUTH : { ...AUTH, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
      });
    const pinsOf = async (body: string) => {
      const res = await h.tdb.pool.query<{
        connection_pins: unknown;
        org_connection_pins: unknown;
        required_features: unknown;
      }>('SELECT connection_pins, org_connection_pins, required_features FROM runs WHERE id = $1', [
        TriggerResponse.parse(JSON.parse(body)).run_id,
      ]);
      return res.rows[0];
    };
    const wf = {
      id: 'wf_org_ledger',
      name: 'Calls the org ledger',
      trigger: { type: 'manual' },
      entry: 'call',
      limits: { max_steps: 5 },
      nodes: [
        {
          id: 'call',
          type: 'http_request',
          params: {
            method: 'POST',
            url: 'https://api.example.com/ledger',
            headers: { Authorization: { $connection: 'Ledger' } },
            body: {},
          },
          next: null,
        },
      ],
    };
    expect((await call('/workflows', wf)).statusCode).toBe(201);
    expect((await call('/workflows/wf_org_ledger/publish')).statusCode).toBe(200);
    expect((await put(admin.headers, 'Ledger', bearer())).statusCode).toBe(201);
    expect((await put(admin.headers, 'Ledger', bearer({ secrets: undefined }))).statusCode).toBe(
      201,
    );

    const org = await call('/workflows/wf_org_ledger/trigger', { input: {} });
    expect(org.statusCode, org.body).toBe(202);
    const orgPins = await pinsOf(org.body);
    expect(orgPins?.connection_pins).toEqual({});
    expect(orgPins?.org_connection_pins).toEqual({ Ledger: 2 });
    expect(orgPins?.required_features).toEqual(
      expect.arrayContaining(['connection_refs', 'org_connection_refs']),
    );

    expect((await call('/connections/Ledger', bearer(), 'PUT')).statusCode).toBe(201);
    const local = await call('/workflows/wf_org_ledger/trigger', { input: {} });
    expect(local.statusCode, local.body).toBe(202);
    const localPins = await pinsOf(local.body);
    expect(localPins?.connection_pins).toEqual({ Ledger: 1 });
    expect(localPins?.org_connection_pins).toEqual({});

    // A disabled workspace connection still shadows the org's: the trigger refuses.
    expect((await call('/connections/Ledger/disable')).statusCode).toBe(200);
    const off = await call('/workflows/wf_org_ledger/trigger', { input: {} });
    expect(off.statusCode).toBe(422);
    expect(errorOf(off.body)).toMatchObject({ code: 'connection_missing' });
  });
});

describe('/org/connections with RELAY_CONNECTIONS off', () => {
  it('REQ-460: the routes are not registered', async () => {
    const off = await startApi({ env: { RELAY_PROFILE: 'production' } });
    try {
      const res = await off.app.inject({ method: 'GET', url: '/org/connections', headers: AUTH });
      expect(res.statusCode).toBe(404);
    } finally {
      await off.close();
    }
  });
});
