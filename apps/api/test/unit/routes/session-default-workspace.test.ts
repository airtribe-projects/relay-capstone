import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { ErrorBody, WORKSPACE_HEADER } from '@relay/contract';
import { buildApi, type RelayFastify, type RouteRegistrar } from '../../../src/app.js';
import { loadApiConfig } from '../../../src/config.js';
import type { ApiKeyVerifier } from '../../../src/lib/api-key.js';
import type { AccessResolver } from '../../../src/lib/permissions.js';
import { hashSessionToken, type SessionVerifier } from '../../../src/lib/session-token.js';
import { currentWorkspaceId, setTenancyMode } from '../../../src/tenancy/request-tenant.js';
import { DatabaseFailureError } from '@relay/engine';

const ALICE = 'a'.repeat(43);
const BASE = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://relay:relay@localhost:5432/relay',
  RELAY_DEMO_TOKEN: 't'.repeat(43),
  RELAY_PROFILE: 'production',
  RELAY_LOCAL_LOGIN: 'true',
  RELAY_DEMO_TOKEN_DISABLED: 'true',
};

const routes: RouteRegistrar = (app) => {
  app.get('/runs', () => ({ workspace: currentWorkspaceId() }));
  app.get('/ops/flags', () => ({ workspace: currentWorkspaceId() }));
};

const isAlice = (hash: Buffer) => hash.equals(hashSessionToken(ALICE));
const baseSessions: SessionVerifier = {
  find: (hash) =>
    Promise.resolve(isAlice(hash) ? { sessionId: 'ses_a', userId: 'usr_alice' } : null),
  touch: () => undefined,
};
const access: AccessResolver = {
  workspaceId: 'ws_default',
  accessOf: () => Promise.resolve({ role: 'viewer', grants: new Map(), caps: new Map() }),
  workflowOf: () => Promise.resolve(null),
};
const noKeys: ApiKeyVerifier = {
  env: 'test',
  servedWorkspaceId: 'ws_default',
  find: () => Promise.resolve(null),
  touch: () => undefined,
};

let app: RelayFastify | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  setTenancyMode('single');
});

function buildMulti(
  defaultWorkspace?: (userId: string) => Promise<string | null>,
  ownerOf: (hash: Buffer) => Promise<string | null> = (hash) =>
    Promise.resolve(isAlice(hash) ? 'usr_alice' : null),
): { api: RelayFastify; asked: string[] } {
  const asked: string[] = [];
  const sessions: SessionVerifier =
    defaultWorkspace === undefined
      ? baseSessions
      : {
          ...baseSessions,
          ownerOf,
          defaultWorkspace: async (userId) => {
            asked.push(userId);
            const workspaceId = await defaultWorkspace(userId);
            return workspaceId === null ? null : { workspaceId, role: 'viewer' };
          },
        };
  app = buildApi(loadApiConfig(BASE), {
    logger: pino({ level: 'silent' }),
    platformRoutes: [routes],
    publicRoutes: [],
    apiKeys: noKeys,
    sessions,
    access,
  });
  return { api: app, asked };
}

const cookie = { cookie: `__Host-relay_session=${ALICE}` };

describe('a signed-in request without a workspace header (REQ-710, REQ-718)', () => {
  it("REQ-718: multi mode serves the session's remembered or only workspace when the header is absent", async () => {
    setTenancyMode('multi');
    const { api, asked } = buildMulti(() => Promise.resolve('ws_default'));
    for (const url of ['/ops/flags', '/runs']) {
      const res = await api.inject({ method: 'GET', url, headers: cookie });
      expect(res.statusCode, res.body).toBe(200);
      expect(JSON.parse(res.body)).toEqual({ workspace: 'ws_default' });
    }
    expect(asked).toEqual(['usr_alice', 'usr_alice']);
  });

  it('REQ-710: with no workspace to fall back to, a missing header is still 400 naming it', async () => {
    setTenancyMode('multi');
    const { api } = buildMulti(() => Promise.resolve(null));
    const res = await api.inject({ method: 'GET', url: '/runs', headers: cookie });
    expect(res.statusCode).toBe(400);
    expect(ErrorBody.parse(JSON.parse(res.body)).error.message).toContain(WORKSPACE_HEADER);
  });

  it('REQ-710: a malformed or empty header is 400 and never falls back', async () => {
    setTenancyMode('multi');
    const { api, asked } = buildMulti(() => Promise.resolve('ws_default'));
    for (const value of ["ws_x' OR 1=1", '']) {
      const res = await api.inject({
        method: 'GET',
        url: '/runs',
        headers: { ...cookie, [WORKSPACE_HEADER]: value },
      });
      expect(res.statusCode).toBe(400);
    }
    expect(asked).toEqual([]);
  });

  it('REQ-718: an ended session with no header is 401, not a header error', async () => {
    setTenancyMode('multi');
    const { api, asked } = buildMulti(() => Promise.resolve('ws_default'));
    const res = await api.inject({
      method: 'GET',
      url: '/runs',
      headers: { cookie: `__Host-relay_session=${'z'.repeat(43)}` },
    });
    expect(res.statusCode).toBe(401);
    expect(asked).toEqual([]);
  });

  it('REQ-718: a lost database while finding the workspace answers 503', async () => {
    setTenancyMode('multi');
    const { api } = buildMulti(
      () => Promise.resolve('ws_default'),
      () => Promise.reject(new DatabaseFailureError('session lookup failed')),
    );
    const res = await api.inject({ method: 'GET', url: '/runs', headers: cookie });
    expect(res.statusCode).toBe(503);
  });

  it('REQ-710: a named workspace wins and the fallback is not asked', async () => {
    setTenancyMode('multi');
    const { api, asked } = buildMulti(() => Promise.resolve('ws_other'));
    const res = await api.inject({
      method: 'GET',
      url: '/runs',
      headers: { ...cookie, [WORKSPACE_HEADER]: 'ws_default' },
    });
    expect(JSON.parse(res.body)).toEqual({ workspace: 'ws_default' });
    expect(asked).toEqual([]);
  });

  it('REQ-710: single mode never asks for a fallback', async () => {
    const { api, asked } = buildMulti(() => Promise.resolve('ws_other'));
    const res = await api.inject({ method: 'GET', url: '/runs', headers: cookie });
    expect(res.statusCode).toBe(200);
    expect(asked).toEqual([]);
  });
});
