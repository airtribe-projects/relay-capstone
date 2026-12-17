import type {
  ConnectionGrantRepository,
  ConnectionTokenRepository,
  UnitOfWork,
  WorkerGrant,
} from '@relay/db';
import { createLocalSecretCipher } from '@relay/clients';
import {
  connectionGrantRef,
  connectionTokenRef,
  UpstreamError,
  type OpenedConnection,
} from '@relay/engine';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createOAuth2Tokens } from '../../src/services/oauth2-tokens.js';

const WS = 'ws-1';
const log = pino({ level: 'silent' });
const connection: OpenedConnection = {
  type: 'oauth2_client_credentials',
  config: { client_id: 'relay', token_url: 'https://idp.example/token' },
  secrets: { client_secret: 'shh' },
};
const dataKey = Buffer.alloc(32, 1);
const cipher = createLocalSecretCipher(Buffer.alloc(32, 9));
const unused = (): Promise<never> =>
  Promise.reject(new UpstreamError('upstream_http', 'permanent', 'no call'));

/** A token row whose lease another worker holds on the first read and has let go of after. */
function tokenUow(fresh: Buffer | null, calls: string[]) {
  let reads = 0;
  const connectionTokens: ConnectionTokenRepository = {
    read: () => {
      reads += 1;
      calls.push('read');
      return Promise.resolve(
        reads > 1 ? { fresh, leaseHeld: false } : { fresh: null, leaseHeld: true },
      );
    },
    claim: () => {
      calls.push('claim');
      return Promise.resolve(true);
    },
    store: () => Promise.resolve(false),
    release: () => Promise.resolve(),
    expire: () => Promise.resolve(false),
  };
  const uow: UnitOfWork<{ readonly connectionTokens: ConnectionTokenRepository }> = {
    transaction: (fn) => fn({ connectionTokens }),
  };
  return uow;
}

describe('waiting on another worker’s OAuth2 refresh (REQ-466)', () => {
  it('REQ-466: a step cancelled during the poll sleep stops instead of reading again and sending a token', async () => {
    const calls: string[] = [];
    const sealed = cipher.seal(dataKey, connectionTokenRef(WS, 'crm', 3), 'fresh-token');
    const step = new AbortController();
    const tokens = createOAuth2Tokens({
      leaseSeconds: 30,
      uow: tokenUow(sealed, calls),
      cipher,
      fetchToken: unused,
      owner: 'w1',
      log,
      sleep: () => {
        step.abort();
        return Promise.resolve();
      },
    });
    const out = await tokens.token(WS, 'crm', 3, connection, dataKey, step.signal);
    expect(out).toMatchObject({ ok: false, result: { class: 'transient' } });
    expect(calls).toEqual(['read']);
  });

  it('REQ-466: the wait running out during the poll sleep stops before another claim starts a refresh', async () => {
    const calls: string[] = [];
    const tokens = createOAuth2Tokens({
      leaseSeconds: 30,
      uow: tokenUow(null, calls),
      cipher,
      fetchToken: unused,
      owner: 'w1',
      log,
      waitMs: 5,
      sleep: () => new Promise((resolve) => setTimeout(resolve, 20)),
    });
    const out = await tokens.token(WS, 'crm', 3, connection, dataKey, new AbortController().signal);
    expect(out).toMatchObject({
      ok: false,
      result: {
        class: 'transient',
        error: { message: 'connection crm is still getting a token on another worker' },
      },
    });
    expect(calls).toEqual(['read']);
  });

  it('REQ-466: a consent token loop cancelled during the poll sleep stops too', async () => {
    const access = cipher.seal(dataKey, connectionGrantRef(WS, 'crm', 'access'), 'fresh-access');
    let reads = 0;
    const grant = (freshAccess: Buffer | null): WorkerGrant => ({
      status: 'granted',
      clientId: 'relay',
      tokenUrl: 'https://idp.example/token',
      freshAccess,
      refresh: null,
      leaseHeld: freshAccess === null,
    });
    const connectionGrants: ConnectionGrantRepository = {
      consent: () => Promise.resolve({ status: 'none' }),
      now: () => Promise.resolve(new Date()),
      grant: () => Promise.resolve(true),
      disconnect: () => Promise.resolve(false),
      read: () => {
        reads += 1;
        return Promise.resolve(grant(reads > 1 ? access : null));
      },
      claim: () => Promise.resolve(null),
      store: () => Promise.resolve(false),
      revoke: () => Promise.resolve(false),
      release: () => Promise.resolve(),
      expire: () => Promise.resolve(false),
    };
    const step = new AbortController();
    const tokens = createOAuth2Tokens({
      leaseSeconds: 30,
      uow: tokenUow(null, []),
      cipher,
      fetchToken: unused,
      owner: 'w1',
      log,
      sleep: () => {
        step.abort();
        return Promise.resolve();
      },
      grants: { uow: { transaction: (fn) => fn({ connectionGrants }) }, refresh: unused },
    });
    const out = await tokens.grantToken(
      WS,
      'crm',
      { ...connection, type: 'oauth2_authorization_code' },
      dataKey,
      step.signal,
    );
    expect(out).toMatchObject({ ok: false, result: { class: 'transient' } });
    expect(reads).toBe(1);
  });
});
