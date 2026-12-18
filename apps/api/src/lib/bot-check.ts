import type { CaptchaAction } from '@relay/contract';
import type { RateLimitBuckets } from '@relay/platform';
import { addressBucket } from './rate-limiter.js';

/** One form's Turnstile check: a verifier pinned to that form's action (REQ-724, D-3590). */
export interface CaptchaGate {
  verify(
    token: string,
    remoteIp: string | null,
  ): Promise<
    { readonly ok: true } | { readonly ok: false; readonly reason: 'invalid' | 'unavailable' }
  >;
  /** Let the form through while Cloudflare is down, rather than turn everyone away. */
  readonly failOpen: boolean;
}

export type BotCheckRefusal =
  | { readonly ok: false; readonly reason: 'rate_limited'; readonly retryAfterSeconds: number }
  /** The token is missing or Cloudflare refused it: show the check and try again. */
  | { readonly ok: false; readonly reason: 'captcha_required' }
  /** Cloudflare didn't answer and the install fails closed. */
  | { readonly ok: false; readonly reason: 'captcha_unavailable' };

export type BotCheckVerdict = { readonly ok: true } | BotCheckRefusal;

/**
 * The check alone, for forms that ask every time (password reset, verify resend). A missing
 * token costs no call out; an invalid one never counts as an outage, so fail open can't pass it.
 */
export async function passCaptcha(
  gate: CaptchaGate,
  token: string | null,
  ip: string,
): Promise<BotCheckVerdict> {
  if (token === null || token === '') return { ok: false, reason: 'captcha_required' };
  const verdict = await gate.verify(token, ip);
  if (verdict.ok) return { ok: true };
  if (verdict.reason === 'invalid') return { ok: false, reason: 'captcha_required' };
  return gate.failOpen ? { ok: true } : { ok: false, reason: 'captcha_unavailable' };
}

/** Tries from one address before sign-in asks for the check, when config gives none (D-3591). */
export const DEFAULT_LOGIN_CAPTCHA_AFTER = 3;

/**
 * One verifier per form, each pinned to that form's action, so a token solved on one form can't
 * open another (D-3591). Kept here, not inline in main, so the mapping has a test.
 */
export function captchaVerifiers<V>(make: (action: CaptchaAction) => V) {
  return {
    signup: make('signup'),
    login: make('login'),
    passwordReset: make('password_reset'),
    resendVerification: make('resend_verification'),
  } as const;
}

// The repository's sweep keeps login buckets 2 h; a longer window here must raise that too.
export const LOGIN_ADDRESS_WINDOW_SECONDS = 900;

export interface LoginGuardDeps {
  readonly buckets: Pick<RateLimitBuckets, 'hit'>;
  /** Tries one address (IPv6 as its /64) may make per window; null when request limits are off. */
  readonly maxAttempts: number | null;
  /** Tries from an address before sign-in asks for the bot check; 0 asks every time. */
  readonly captchaAfter: number;
  /** Absent without a Turnstile pair: sign-in never asks. */
  readonly captcha?: CaptchaGate;
}

/**
 * Local sign-in's per-address checks (REQ-724, D-3591), before the per-account throttle and the
 * password: one script trying a common password against many accounts never trips an account's
 * lock, so the address is counted too. Every try counts, refused or not. Real people rarely pass
 * a few tries in 15 minutes, so they don't see the check; an address that keeps going has to solve
 * it each time, and past the cap it gets 429.
 */
export function createLoginGuard(deps: LoginGuardDeps) {
  return async function check(input: {
    readonly ip: string;
    readonly captchaToken: string | null;
  }): Promise<BotCheckVerdict> {
    if (deps.maxAttempts === null && deps.captcha === undefined) return { ok: true };
    const hit = await deps.buckets.hit(
      'login_ip',
      addressBucket(input.ip),
      LOGIN_ADDRESS_WINDOW_SECONDS,
    );
    if (deps.maxAttempts !== null && hit.hits > deps.maxAttempts)
      return { ok: false, reason: 'rate_limited', retryAfterSeconds: hit.windowLeftSeconds };
    if (deps.captcha !== undefined && hit.hits > deps.captchaAfter)
      return passCaptcha(deps.captcha, input.captchaToken, input.ip);
    return { ok: true };
  };
}

export type LoginGuard = ReturnType<typeof createLoginGuard>;
