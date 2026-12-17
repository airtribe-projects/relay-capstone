import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '@relay/contract';
import {
  createOidcController,
  SAML_FLOW_COOKIES,
} from '../../../src/controllers/oidc-controller.js';
import { hashSessionToken } from '../../../src/lib/session-token.js';
import type { LoginService } from '../../../src/services/login-service.js';
import type { OidcLoginService } from '../../../src/services/oidc-login-service.js';

const FLOW_CLEARED = '__Host-relay_oidc=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax';

describe('OIDC controller', () => {
  it('REQ-211: a failure the service throws, such as a lost database, still redirects and clears the flow cookie', async () => {
    const lines: string[] = [];
    const log = pino({ level: 'info' }, { write: (l: string) => lines.push(l) });
    const service: OidcLoginService = {
      start: () => Promise.reject(new Error('unused')),
      finish: () => Promise.reject(new Error('connection terminated')),
    };
    const res = await createOidcController(service).callback(
      'code=a&state=b',
      undefined,
      null,
      log,
    );
    expect(res).toEqual({
      status: 302,
      body: null,
      headers: {
        'cache-control': 'no-store',
        location: '/console/#/sign-in?error=sso_unavailable',
        'set-cookie': [FLOW_CLEARED],
      },
    });
    expect(lines.some((l) => l.includes('oidc sign-in failed'))).toBe(true);
  });

  it('REQ-737: a SAML sign-in ends the session the browser held at start, though the IdP POST drops the Lax cookie', async () => {
    const log = pino({ level: 'silent' });
    const flow = {
      state: 's'.repeat(43),
      nonceSeed: 'n'.repeat(43),
      codeVerifier: 'v'.repeat(43),
      maxAgeSeconds: 600,
    };
    const held = 'h'.repeat(43);
    const service: OidcLoginService = {
      start: () => Promise.resolve({ ok: true, url: new URL('https://idp.test/sso'), flow }),
      finish: () =>
        Promise.resolve({
          ok: true,
          linked: false,
          signedIn: {
            token: 'n'.repeat(43),
            sessionId: 'ses_new',
            session: {
              id: 'ses_new',
              user: { id: 'usr_1', email: 'a@b.test', displayName: 'A' },
              method: 'oidc',
              createdAt: new Date(0),
              expiresAt: new Date(3_600_000),
              idleSeconds: 1_800,
            },
          },
        }),
    };
    const ended: unknown[] = [];
    const sessions: Pick<LoginService, 'logout'> = {
      logout: (token) => {
        ended.push(token);
        return Promise.resolve({ ok: true, value: { sessionId: 'ses_old', userId: 'usr_0' } });
      },
    };
    const c = createOidcController(service, () => 1_000, sessions, SAML_FLOW_COOKIES);
    // Start is a same-site navigation, so the Lax session cookie is there.
    const started = await c.start(log, `${SESSION_COOKIE}=${held}`);
    const set = started.headers?.['set-cookie'] ?? [];
    const sent = (Array.isArray(set) ? set : [set]).map((v) => v.split(';')[0]).join('; ');
    expect(sent).not.toContain(held);
    // The IdP's cross-site POST carries only the SameSite=None cookies.
    const done = await c.callback('SAMLResponse=x&RelayState=y', sent, null, log);
    expect(done.headers?.location).toBe('/console/');
    expect(ended).toEqual([{ tokenSha256: hashSessionToken(held) }]);
  });
});
