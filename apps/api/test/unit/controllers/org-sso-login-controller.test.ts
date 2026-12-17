import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '@relay/contract';
import { createOrgSsoLoginController } from '../../../src/controllers/org-sso-login-controller.js';
import { hashSessionToken } from '../../../src/lib/session-token.js';
import type { LoginService } from '../../../src/services/login-service.js';
import type { OrgSsoLoginService } from '../../../src/services/org-sso-login-service.js';

const FLOW = {
  state: 's'.repeat(43),
  nonceSeed: 'n'.repeat(43),
  codeVerifier: 'v'.repeat(43),
  maxAgeSeconds: 60,
};
const log = pino({ level: 'silent' });

function controller(now: () => number) {
  let starts = 0;
  const service: OrgSsoLoginService = {
    start: () => {
      starts += 1;
      return Promise.resolve({
        ok: true,
        url: new URL('https://idp.acme.test/a'),
        orgId: 'org_a',
        flow: FLOW,
        protocol: 'oidc',
      });
    },
    finish: () => Promise.reject(new Error('not used')),
  };
  return {
    c: createOrgSsoLoginController(
      service,
      { logout: () => Promise.reject(new Error('no prior session here')) },
      now,
    ),
    starts: () => starts,
  };
}

describe('org SSO sign-in starts (REQ-736)', () => {
  it('REQ-736: an IPv6 /64 shares one limit of 20 starts a minute', async () => {
    let now = 1_000;
    const t = controller(() => now);
    for (let i = 1; i <= 20; i += 1) {
      const res = await t.c.start('a@acme.test', `2001:db8:0:1::${i.toString(16)}`, log);
      expect(res.headers?.location).toBe('https://idp.acme.test/a');
    }
    const over = await t.c.start('a@acme.test', '2001:db8:0:1:ffff::9', log);
    expect(over.headers?.location).toBe('/console/#/sign-in?error=sso_unavailable');
    expect(t.starts()).toBe(20);
    // Another /64 has its own count, and the window ends after a minute.
    expect((await t.c.start('a@acme.test', '2001:db8:0:2::1', log)).headers?.location).toBe(
      'https://idp.acme.test/a',
    );
    now += 60_001;
    expect((await t.c.start('a@acme.test', '2001:db8:0:1::1', log)).headers?.location).toBe(
      'https://idp.acme.test/a',
    );
  });
});

describe('org SSO sign-in start failure (REQ-736)', () => {
  it('REQ-736: a lookup that throws redirects to sign-in with sso_unavailable', async () => {
    const service: OrgSsoLoginService = {
      start: () => Promise.reject(new Error('database down')),
      finish: () => Promise.reject(new Error('not used')),
    };
    const c = createOrgSsoLoginController(
      service,
      { logout: () => Promise.reject(new Error('no prior session here')) },
      () => 1_000,
    );
    const res = await c.start('a@acme.test', '203.0.113.9', log);
    expect(res.headers?.location).toBe('/console/#/sign-in?error=sso_unavailable');
  });
});

describe('org SAML sign-in (REQ-737 part two)', () => {
  it('REQ-737: the session the browser held at start ends, though the IdP POST drops the Lax cookie', async () => {
    const held = 'h'.repeat(43);
    const service: OrgSsoLoginService = {
      start: () =>
        Promise.resolve({
          ok: true,
          url: new URL('https://idp.acme.test/saml'),
          orgId: 'org_a',
          flow: FLOW,
          protocol: 'saml',
        }),
      finish: () =>
        Promise.resolve({
          ok: true,
          orgId: 'org_a',
          linked: false,
          joined: false,
          created: false,
          signedIn: {
            token: 'n'.repeat(43),
            sessionId: 'ses_new',
            session: {
              id: 'ses_new',
              user: { id: 'usr_1', email: 'a@acme.test', displayName: null },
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
    const c = createOrgSsoLoginController(service, sessions, () => 1_000);
    const started = await c.start('a@acme.test', '203.0.113.5', log, `${SESSION_COOKIE}=${held}`);
    const set = started.headers?.['set-cookie'] ?? [];
    const sent = (Array.isArray(set) ? set : [set]).map((v) => v.split(';')[0]).join('; ');
    expect(sent).not.toContain(held);
    const done = await c.acs('SAMLResponse=x&RelayState=y', sent, null, log);
    expect(done.headers?.location).toBe('/console/');
    expect(ended).toEqual([{ tokenSha256: hashSessionToken(held) }]);
  });
});
