import type {
  ConnectionGrantRepository,
  ConnectionTokenRepository,
  UnitOfWork,
  WorkerGrant,
} from '@relay/db';
import { createLocalSecretCipher } from '@relay/clients';
import { connectionGrantRef, UpstreamError, type OpenedConnection } from '@relay/engine';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createOAuth2Tokens } from '../../src/services/oauth2-tokens.js';

const WS = 'ws-1';
const connection: OpenedConnection = {
  type: 'oauth2_authorization_code',
  config: { client_id: 'relay', token_url: 'https://idp.example/token' },
  secrets: { client_secret: 'shh' },
};
const dataKey = Buffer.alloc(32, 1);
const cipher = createLocalSecretCipher(Buffer.alloc(32, 9));

function capture() {
  const lines: Record<string, unknown>[] = [];
  const log = pino(
    { level: 'warn' },
    {
      write(chunk: string) {
        lines.push(z.record(z.string(), z.unknown()).parse(JSON.parse(chunk)));
      },
    },
  );
  return { lines, log };
}

const releaseFailure = new Error('connection terminated');
const tokenFailure = new UpstreamError('upstream_http', 'permanent', 'token endpoint said 400');
const rejects = (): Promise<never> => Promise.reject(tokenFailure);

function tokenUow(): UnitOfWork<{ readonly connectionTokens: ConnectionTokenRepository }> {
  const connectionTokens: ConnectionTokenRepository = {
    read: () => Promise.resolve(null),
    claim: () => Promise.resolve(true),
    store: () => Promise.resolve(false),
    release: () => Promise.reject(releaseFailure),
    expire: () => Promise.resolve(false),
  };
  return { transaction: (fn) => fn({ connectionTokens }) };
}

function grantUow(): UnitOfWork<{ readonly connectionGrants: ConnectionGrantRepository }> {
  const refresh = cipher.seal(dataKey, connectionGrantRef(WS, 'crm', 'refresh'), 'refresh-token');
  const grant: WorkerGrant = {
    status: 'granted',
    clientId: 'relay',
    tokenUrl: 'https://idp.example/token',
    freshAccess: null,
    refresh,
    leaseHeld: false,
  };
  const connectionGrants: ConnectionGrantRepository = {
    consent: () => Promise.resolve({ status: 'none' }),
    now: () => Promise.resolve(new Date()),
    grant: () => Promise.resolve(true),
    disconnect: () => Promise.resolve(false),
    read: () => Promise.resolve(grant),
    claim: () => Promise.resolve({ refresh }),
    store: () => Promise.resolve(false),
    revoke: () => Promise.resolve(false),
    release: () => Promise.reject(releaseFailure),
    expire: () => Promise.resolve(false),
  };
  return { transaction: (fn) => fn({ connectionGrants }) };
}

describe('OAuth2 lease release failures (REQ-466)', () => {
  it('REQ-466: a failed release after a token error is logged and the token error is still the outcome', async () => {
    const { lines, log } = capture();
    const tokens = createOAuth2Tokens({
      leaseSeconds: 30,
      uow: tokenUow(),
      cipher,
      fetchToken: rejects,
      owner: 'w1',
      log,
    });
    const out = await tokens.token(WS, 'crm', 3, connection, dataKey, new AbortController().signal);
    expect(out).toMatchObject({
      ok: false,
      result: { kind: 'failed', class: 'permanent', error: { code: 'connection_token_failed' } },
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: 40,
      connection: 'crm',
      workspace_id: WS,
      err: { message: 'connection terminated' },
    });
  });

  it('REQ-466: a failed grant lease release is logged and the refresh error is still the outcome', async () => {
    const { lines, log } = capture();
    const tokens = createOAuth2Tokens({
      leaseSeconds: 30,
      uow: tokenUow(),
      cipher,
      fetchToken: rejects,
      owner: 'w1',
      log,
      grants: { uow: grantUow(), refresh: rejects },
    });
    const out = await tokens.grantToken(
      WS,
      'crm',
      connection,
      dataKey,
      new AbortController().signal,
    );
    expect(out).toMatchObject({
      ok: false,
      result: { kind: 'failed', class: 'permanent', error: { code: 'connection_token_failed' } },
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: 40,
      connection: 'crm',
      workspace_id: WS,
      err: { message: 'connection terminated' },
    });
  });
});

describe('OAuth2 token calls inside the lease (REQ-466)', () => {
  /** A claim that takes `claimMs` on a clock the tokens read; releases are counted. */
  function slowClaims(claimMs: number) {
    let clock = 1_000_000;
    const released: string[] = [];
    const connectionTokens: ConnectionTokenRepository = {
      read: () => Promise.resolve(null),
      claim: () => ((clock += claimMs), Promise.resolve(true)),
      store: () => Promise.resolve(true),
      release: () => (released.push('token'), Promise.resolve()),
      expire: () => Promise.resolve(false),
    };
    const refresh = cipher.seal(dataKey, connectionGrantRef(WS, 'crm', 'refresh'), 'r');
    const connectionGrants: ConnectionGrantRepository = {
      consent: () => Promise.resolve({ status: 'none' }),
      now: () => Promise.resolve(new Date(clock)),
      grant: () => Promise.resolve(true),
      disconnect: () => Promise.resolve(false),
      read: () =>
        Promise.resolve({
          status: 'granted',
          clientId: 'relay',
          tokenUrl: 'https://idp.example/token',
          freshAccess: null,
          refresh,
          leaseHeld: false,
        }),
      claim: () => ((clock += claimMs), Promise.resolve({ refresh })),
      store: () => Promise.resolve(true),
      revoke: () => Promise.resolve(false),
      release: () => (released.push('grant'), Promise.resolve()),
      expire: () => Promise.resolve(false),
    };
    const tokenUow: UnitOfWork<{ readonly connectionTokens: ConnectionTokenRepository }> = {
      transaction: (fn) => fn({ connectionTokens }),
    };
    const grantUow: UnitOfWork<{ readonly connectionGrants: ConnectionGrantRepository }> = {
      transaction: (fn) => fn({ connectionGrants }),
    };
    return { released, now: () => clock, tokenUow, grantUow };
  }

  it('REQ-466: a claim that leaves too little of the lease gives it back without calling the token endpoint', async () => {
    const c = slowClaims(26_000);
    let calls = 0;
    const call = () => ((calls += 1), Promise.reject(tokenFailure));
    const tokens = createOAuth2Tokens({
      leaseSeconds: 30,
      uow: c.tokenUow,
      cipher,
      fetchToken: call,
      owner: 'w1',
      log: capture().log,
      now: c.now,
      grants: { uow: c.grantUow, refresh: call },
    });
    const signal = new AbortController().signal;
    const out = await tokens.token(WS, 'crm', 3, connection, dataKey, signal);
    const grant = await tokens.grantToken(WS, 'crm', connection, dataKey, signal);
    for (const o of [out, grant])
      expect(o).toMatchObject({ ok: false, result: { kind: 'failed', class: 'transient' } });
    expect(calls).toBe(0);
    expect(c.released).toEqual(['token', 'grant']);
  });

  it('REQ-466: the token call is cut off when the lease it runs under is about to end', async () => {
    // 24.8 s of a 30 s lease spent claiming: 200 ms remain inside the 5 s margin.
    const c = slowClaims(24_800);
    const hang = (signal: AbortSignal) =>
      new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new UpstreamError('upstream_timeout', 'transient', 'upstream call aborted'));
        });
      });
    const tokens = createOAuth2Tokens({
      leaseSeconds: 30,
      uow: c.tokenUow,
      cipher,
      fetchToken: (_config, _secret, signal) => hang(signal),
      owner: 'w1',
      log: capture().log,
      now: c.now,
      grants: { uow: c.grantUow, refresh: (_c, _s, _r, signal) => hang(signal) },
    });
    const signal = new AbortController().signal;
    const started = Date.now();
    const out = await tokens.token(WS, 'crm', 3, connection, dataKey, signal);
    const grant = await tokens.grantToken(WS, 'crm', connection, dataKey, signal);
    expect(Date.now() - started).toBeLessThan(2_000);
    for (const o of [out, grant])
      expect(o).toMatchObject({ ok: false, result: { kind: 'failed', class: 'transient' } });
    expect(c.released).toEqual(['token', 'grant']);
  });
});
