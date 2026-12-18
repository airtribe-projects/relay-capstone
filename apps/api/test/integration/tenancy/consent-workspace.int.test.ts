import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConnectionConsentStart, WORKSPACE_HEADER } from '@relay/contract';
import { createSessionRepository } from '@relay/db';
import { mintSessionToken, sessionCookie } from '../../../src/lib/session-token.js';
import type { CodeExchange } from '../../../src/services/connection-consent-service.js';
import { setTenancyMode } from '../../../src/tenancy/request-tenant.js';
import { startApi, type ApiHarness } from '../../support/api-harness.js';

// REQ-466 part two on a multi-mode api: the provider's redirect carries no workspace header, so
// the consent lands in the workspace that started it, never in the one the user used last.
const KEK = Buffer.alloc(32, 9);
const PUBLIC = 'https://relay.example.test';
const ENV = {
  RELAY_PROFILE: 'production',
  RELAY_TENANCY: 'multi',
  RELAY_DEMO_TOKEN: '',
  RELAY_DEMO_TOKEN_DISABLED: 'true',
  RELAY_LOCAL_LOGIN: 'true',
  RELAY_SECRETS: 'true',
  RELAY_CONNECTIONS: 'true',
  RELAY_SECRETS_KEK: KEK.toString('base64'),
  RELAY_PUBLIC_URL: PUBLIC,
};
const ORG = 'org_cw';
const A = 'ws_cw_a';
const B = 'ws_cw_b';
const CONFIG = {
  authorize_url: 'https://auth.example.test/oauth/authorize',
  token_url: 'https://auth.example.test/oauth/token',
  client_id: 'relay',
};

let h: ApiHarness;
let userId: string;
let session: Record<string, string>;
const exchanged: Parameters<CodeExchange>[] = [];

const put = (ws: string, name: string) =>
  h.app.inject({
    method: 'PUT',
    url: `/connections/${name}`,
    headers: { ...session, [WORKSPACE_HEADER]: ws, 'content-type': 'application/json' },
    payload: JSON.stringify({
      type: 'oauth2_authorization_code',
      config: CONFIG,
      secrets: { client_secret: 'cs' },
      allowed_origins: ['https://graph.example.test'],
    }),
  });

async function start(ws: string, name: string) {
  const res = await h.app.inject({
    method: 'POST',
    url: `/connections/${name}/consent`,
    headers: { ...session, [WORKSPACE_HEADER]: ws },
  });
  expect(res.statusCode, res.body).toBe(200);
  const setCookie = res.headers['set-cookie'];
  const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie) ?? '';
  const url = new URL(ConnectionConsentStart.parse(JSON.parse(res.body)).authorize_url);
  return { state: url.searchParams.get('state') ?? '', cookie: cookie.split(';')[0] ?? '' };
}

/** The provider's redirect: the browser's cookies and no workspace header. */
const callback = (cookie: string, state: string, headers: Record<string, string> = {}) =>
  h.app.inject({
    method: 'GET',
    url: `/connections/oauth/callback?code=c&state=${state}`,
    headers: { ...session, ...headers, cookie: `${session['cookie'] ?? ''}; ${cookie}` },
  });

async function grants(name: string) {
  const res = await h.tdb.pool.query<{ workspace_id: string; status: string }>(
    `SELECT workspace_id, status FROM connection_grants WHERE name = $1 ORDER BY workspace_id`,
    [name],
  );
  return res.rows;
}

const useLast = (ws: string) =>
  h.tdb.pool.query(`UPDATE users SET last_workspace_id = $1 WHERE id = $2`, [ws, userId]);

beforeAll(async () => {
  setTenancyMode('multi');
  h = await startApi({
    env: ENV,
    connectionCodeExchange: (...args) => {
      exchanged.push(args);
      return Promise.resolve({
        kind: 'tokens',
        accessToken: 'at',
        expiresInSeconds: 3_600,
        refreshToken: 'rt',
      });
    },
  });
  await h.db.insertInto('organizations').values({ id: ORG, name: ORG }).execute();
  await h.db
    .insertInto('workspaces')
    .values([A, B].map((w) => ({ id: w, org_id: ORG, name: w })))
    .execute();
  userId = `usr_${randomUUID()}`;
  await h.db
    .insertInto('users')
    .values({ id: userId, email: `${userId}@example.com`, email_verified_at: new Date() })
    .execute();
  await h.db
    .insertInto('org_memberships')
    .values({ user_id: userId, org_id: ORG, role: 'owner' })
    .execute();
  await h.db
    .insertInto('workspace_memberships')
    .values([A, B].map((w) => ({ workspace_id: w, user_id: userId, role: 'admin' as const })))
    .execute();
  const minted = mintSessionToken();
  await createSessionRepository(h.db).create({
    id: `ses_${randomUUID()}`,
    tokenSha256: minted.tokenSha256,
    userId,
    method: 'local',
    expiresAt: new Date(Date.now() + 600_000),
    userAgent: null,
  });
  session = { cookie: sessionCookie(minted.token, 600).split(';')[0] ?? '', 'x-relay-csrf': '1' };
});
afterAll(async () => {
  setTenancyMode('single');
  await h.close();
});

describe('OAuth2 consent across workspaces (REQ-466 part two, multi mode)', () => {
  it('REQ-466: a headerless callback stores the grant in the workspace that started the consent, not the last used one', async () => {
    for (const ws of [A, B]) expect((await put(ws, 'MAIL')).statusCode).toBe(201);
    const flow = await start(A, 'MAIL');
    // Another tab makes B the remembered workspace while the person is at the provider.
    await useLast(B);
    const res = await callback(flow.cookie, flow.state);
    expect(res.headers.location).toBe(
      `${PUBLIC}/console/#/integrations?connection=MAIL&consent=granted`,
    );
    expect(await grants('MAIL')).toEqual([{ workspace_id: A, status: 'granted' }]);
  });

  it('REQ-466: a callback that names another workspace than the one that started the consent stores nothing and calls no provider', async () => {
    for (const ws of [A, B]) expect((await put(ws, 'CRM')).statusCode).toBe(201);
    const flow = await start(A, 'CRM');
    exchanged.length = 0;
    const res = await callback(flow.cookie, flow.state, { [WORKSPACE_HEADER]: B });
    expect(res.headers.location).toContain('consent=consent_state_mismatch');
    expect(exchanged).toEqual([]);
    expect(await grants('CRM')).toEqual([]);
  });

  // Last: it removes the user from A.
  it('REQ-466: a callback from someone removed from the starting workspace redirects to the console and clears the flow', async () => {
    expect((await put(A, 'DOCS')).statusCode).toBe(201);
    const flow = await start(A, 'DOCS');
    await h.tdb.pool.query(
      `DELETE FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2`,
      [A, userId],
    );
    exchanged.length = 0;
    const res = await callback(flow.cookie, flow.state);
    expect(res.statusCode, res.body).toBe(302);
    expect(res.headers.location).toBe(
      `${PUBLIC}/console/#/integrations?consent=consent_state_mismatch`,
    );
    expect(String(res.headers['set-cookie'])).toContain(
      '__Host-relay_oauth_consent=; Path=/; Max-Age=0',
    );
    expect(exchanged).toEqual([]);
    expect(await grants('DOCS')).toEqual([]);
  });
});
