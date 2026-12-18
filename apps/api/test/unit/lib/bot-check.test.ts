import type { BucketScope, RateHit } from '@relay/platform';
import { describe, expect, it } from 'vitest';
import {
  captchaVerifiers,
  createLoginGuard,
  passCaptcha,
  type CaptchaGate,
} from '../../../src/lib/bot-check.js';

function fakeBuckets() {
  const counts = new Map<string, number>();
  const hits: string[] = [];
  return {
    hits,
    buckets: {
      hit: (scope: BucketScope, id: string, windowSeconds: number): Promise<RateHit> => {
        const key = `${scope}:${id}`;
        hits.push(`${key}/${String(windowSeconds)}`);
        counts.set(key, (counts.get(key) ?? 0) + 1);
        return Promise.resolve({ hits: counts.get(key) ?? 0, windowLeftSeconds: 600 });
      },
    },
  };
}

function gate(answer: 'ok' | 'invalid' | 'unavailable', failOpen = false) {
  const seen: { token: string; ip: string | null }[] = [];
  const g: CaptchaGate = {
    failOpen,
    verify: (token, ip) => {
      seen.push({ token, ip });
      return Promise.resolve(answer === 'ok' ? { ok: true } : { ok: false, reason: answer });
    },
  };
  return { gate: g, seen };
}

describe('bot check', () => {
  it('REQ-724: a form that always asks refuses a missing or rejected token without spending it', async () => {
    const pass = gate('ok');
    expect(await passCaptcha(pass.gate, null, '198.51.100.1')).toEqual({
      ok: false,
      reason: 'captcha_required',
    });
    expect(await passCaptcha(pass.gate, '', '198.51.100.1')).toMatchObject({
      reason: 'captcha_required',
    });
    expect(pass.seen).toEqual([]);
    expect(await passCaptcha(pass.gate, 'tok', '198.51.100.1')).toEqual({ ok: true });
    expect(pass.seen).toEqual([{ token: 'tok', ip: '198.51.100.1' }]);
    // A rejected token is the visitor's to retry, so fail open never waves it through.
    expect(await passCaptcha(gate('invalid', true).gate, 'tok', '198.51.100.1')).toEqual({
      ok: false,
      reason: 'captcha_required',
    });
  });

  it('REQ-724: Cloudflare down fails closed unless the install opts to fail open', async () => {
    expect(await passCaptcha(gate('unavailable').gate, 'tok', '198.51.100.1')).toEqual({
      ok: false,
      reason: 'captcha_unavailable',
    });
    expect(await passCaptcha(gate('unavailable', true).gate, 'tok', '198.51.100.1')).toEqual({
      ok: true,
    });
  });

  it('REQ-724: sign-in counts tries per address over 15 minutes and refuses past the cap', async () => {
    const { buckets, hits } = fakeBuckets();
    const check = createLoginGuard({ buckets, maxAttempts: 2, captchaAfter: 10 });
    const at = (ip: string) => check({ ip, captchaToken: null });
    expect(await at('198.51.100.1')).toEqual({ ok: true });
    expect(await at('198.51.100.1')).toEqual({ ok: true });
    expect(await at('198.51.100.1')).toEqual({
      ok: false,
      reason: 'rate_limited',
      retryAfterSeconds: 600,
    });
    // Another address has its own count, and an IPv6 host counts as its /64.
    expect(await at('198.51.100.2')).toEqual({ ok: true });
    await at('2001:db8:1:2::1');
    await at('2001:db8:1:2:ffff::9');
    expect(await at('2001:db8:1:2::7')).toMatchObject({ reason: 'rate_limited' });
    expect(hits[0]).toBe('login_ip:198.51.100.1/900');
  });

  it('REQ-724: sign-in asks for the bot check only after a run of tries from one address', async () => {
    const { buckets } = fakeBuckets();
    const pass = gate('ok');
    const check = createLoginGuard({
      buckets,
      maxAttempts: 50,
      captchaAfter: 2,
      captcha: pass.gate,
    });
    expect(await check({ ip: '198.51.100.1', captchaToken: null })).toEqual({ ok: true });
    expect(await check({ ip: '198.51.100.1', captchaToken: null })).toEqual({ ok: true });
    expect(pass.seen).toEqual([]);
    expect(await check({ ip: '198.51.100.1', captchaToken: null })).toEqual({
      ok: false,
      reason: 'captcha_required',
    });
    expect(await check({ ip: '198.51.100.1', captchaToken: 'tok' })).toEqual({ ok: true });
    expect(pass.seen).toEqual([{ token: 'tok', ip: '198.51.100.1' }]);
    // Past the cap the answer is 429 before any call out.
    const capped = createLoginGuard({
      buckets,
      maxAttempts: 4,
      captchaAfter: 2,
      captcha: pass.gate,
    });
    expect(await capped({ ip: '198.51.100.1', captchaToken: 'tok' })).toMatchObject({
      reason: 'rate_limited',
    });
    expect(pass.seen).toHaveLength(1);
  });

  it('REQ-724: with request limits off and no Turnstile pair, sign-in counts nothing', async () => {
    const { buckets, hits } = fakeBuckets();
    const check = createLoginGuard({ buckets, maxAttempts: null, captchaAfter: 0 });
    expect(await check({ ip: '198.51.100.1', captchaToken: null })).toEqual({ ok: true });
    expect(hits).toEqual([]);
    // Turnstile alone still counts, so it knows when to ask; 0 asks every time.
    const always = createLoginGuard({
      buckets,
      maxAttempts: null,
      captchaAfter: 0,
      captcha: gate('ok').gate,
    });
    expect(await always({ ip: '198.51.100.1', captchaToken: null })).toMatchObject({
      reason: 'captcha_required',
    });
  });

  it('REQ-724: each form gets a verifier pinned to its own action', () => {
    expect(captchaVerifiers((action) => action)).toEqual({
      signup: 'signup',
      login: 'login',
      passwordReset: 'password_reset',
      resendVerification: 'resend_verification',
    });
  });
});
