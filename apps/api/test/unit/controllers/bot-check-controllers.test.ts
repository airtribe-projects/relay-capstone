import type { SignInOptions } from '@relay/contract';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createAccessController } from '../../../src/controllers/access-controller.js';
import { createAuthController } from '../../../src/controllers/auth-controller.js';
import type { AccountEmailService } from '../../../src/services/account-email-service.js';
import type { BotCheckVerdict, CaptchaGate } from '../../../src/lib/bot-check.js';
import type { LoginService } from '../../../src/services/login-service.js';

const request = { ip: '198.51.100.7', userAgent: null, log: pino({ level: 'silent' }) };

function loginService() {
  const seen: unknown[] = [];
  const service: LoginService = {
    login: (attempt) => {
      seen.push(attempt);
      return Promise.resolve({
        ok: false,
        error: { code: 'unauthorized', message: 'Wrong email, password or code' },
        accountRef: 'ref',
        notes: [],
      });
    },
    current: () => Promise.resolve({ ok: false, error: { code: 'unauthorized', message: 'no' } }),
    logout: () => Promise.resolve({ ok: true, value: null }),
  };
  return { service, seen };
}

describe('sign-in bot check (REQ-724, D-3591)', () => {
  it('REQ-724: a refused address check answers before the password is looked at', async () => {
    const cases: [BotCheckVerdict, number, string][] = [
      [{ ok: false, reason: 'captcha_required' }, 400, 'captcha_required'],
      [{ ok: false, reason: 'captcha_unavailable' }, 503, 'captcha_unavailable'],
      [{ ok: false, reason: 'rate_limited', retryAfterSeconds: 120 }, 429, 'rate_limited'],
    ];
    for (const [verdict, status, code] of cases) {
      const { service, seen } = loginService();
      const asked: unknown[] = [];
      const events: unknown[] = [];
      const controller = createAuthController(
        service,
        { local: true, oidc: false },
        {
          events: { record: (_req, event, fields) => events.push([event, fields.reason]) },
          loginGuard: (input) => {
            asked.push(input);
            return Promise.resolve(verdict);
          },
        },
      );
      const res = await controller.login(
        { email: 'ana@example.com', password: 'pw', code: '123456', captcha_token: 'tok' },
        request,
      );
      expect(res.status).toBe(status);
      expect(res.body).toMatchObject({ error: { code } });
      expect(seen).toEqual([]);
      expect(asked).toEqual([{ ip: '198.51.100.7', captchaToken: 'tok' }]);
      expect(events).toEqual([['login_throttled', `address_${code}`]]);
      if (code === 'rate_limited') expect(res.headers?.['retry-after']).toBe('120');
    }
  });

  it('REQ-724: a passed check hands the credentials on without the token', async () => {
    const { service, seen } = loginService();
    const controller = createAuthController(
      service,
      { local: true, oidc: false },
      { loginGuard: () => Promise.resolve({ ok: true }) },
    );
    await controller.login(
      { email: 'ana@example.com', password: 'pw', code: '123456', captcha_token: 'tok' },
      request,
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toHaveProperty('captcha_token');
    expect(seen[0]).toMatchObject({ email: 'ana@example.com', password: 'pw', code: '123456' });
  });
});

describe('reset and resend bot check (REQ-724, D-3591)', () => {
  function email() {
    const sent: string[] = [];
    const service: AccountEmailService = {
      requestReset: (address) => {
        sent.push(`reset:${address}`);
        return Promise.resolve({ ok: true, value: null });
      },
      confirmReset: () => Promise.resolve({ ok: true, value: null }),
      verifyEmail: () => Promise.resolve({ ok: true, value: null }),
      resendVerification: (address) => {
        sent.push(`resend:${address}`);
        return Promise.resolve();
      },
    };
    return { service, sent };
  }
  const gate = (answer: 'ok' | 'invalid'): CaptchaGate => ({
    failOpen: false,
    verify: () =>
      Promise.resolve(answer === 'ok' ? { ok: true } : { ok: false, reason: 'invalid' }),
  });
  const options: SignInOptions = {
    tenancy: 'multi',
    local: true,
    oidc: false,
    providers: [],
    signup: true,
    password_reset: true,
    captcha_site_key: '0x4AAAAexample',
    terms_version: '2026-12-01',
  };

  it('REQ-724: with a site key, both email forms need a solved check and send nothing without it', async () => {
    const { service, sent } = email();
    const controller = createAccessController({
      options,
      email: service,
      passwordReset: true,
      captcha: { passwordReset: gate('ok'), resendVerification: gate('invalid') },
    });
    const missing = { ip: '198.51.100.7', captchaToken: null };
    expect((await controller.requestPasswordReset('a@example.com', missing)).body).toMatchObject({
      error: { code: 'captcha_required' },
    });
    expect(
      (await controller.resendVerification('a@example.com', { ...missing, captchaToken: 'bad' }))
        .status,
    ).toBe(400);
    expect(sent).toEqual([]);
    const solved = { ip: '198.51.100.7', captchaToken: 'tok' };
    expect((await controller.requestPasswordReset('a@example.com', solved)).status).toBe(202);
    expect(sent).toEqual(['reset:a@example.com']);
  });

  it('REQ-724: without a Turnstile pair the forms work as before', async () => {
    const { service, sent } = email();
    const controller = createAccessController({
      options: { ...options, captcha_site_key: null },
      email: service,
      passwordReset: true,
    });
    const none = { ip: '198.51.100.7', captchaToken: null };
    expect((await controller.requestPasswordReset('a@example.com', none)).status).toBe(202);
    expect((await controller.resendVerification('a@example.com', none)).status).toBe(202);
    expect(sent).toEqual(['reset:a@example.com', 'resend:a@example.com']);
  });
});
