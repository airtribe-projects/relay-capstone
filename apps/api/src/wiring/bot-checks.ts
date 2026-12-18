import type { RateLimitBuckets } from '@relay/platform';
import {
  createLoginGuard,
  DEFAULT_LOGIN_CAPTCHA_AFTER,
  type CaptchaGate,
  type LoginGuard,
} from '../lib/bot-check.js';

export interface BotChecks {
  /** Sign-in's per-address checks (REQ-724, D-3591); absent, the defaults with no cap. */
  readonly loginAddress?: { readonly maxAttempts: number | null; readonly captchaAfter: number };
  /** The Turnstile verifiers for sign-in, reset and verify resend, each pinned to its action. */
  readonly botCheck?: {
    readonly failOpen: boolean;
    readonly login: CaptchaGate['verify'];
    readonly passwordReset: CaptchaGate['verify'];
    readonly resendVerification: CaptchaGate['verify'];
  };
}

/** A gate from a verifier, or nothing to spread when the install has no Turnstile pair. */
export function gateOf(
  captcha: { readonly verify: CaptchaGate['verify']; readonly failOpen: boolean } | null,
): { readonly captcha?: CaptchaGate } {
  return captcha === null
    ? {}
    : { captcha: { verify: captcha.verify, failOpen: captcha.failOpen } };
}

export function loginGuardOf(w: BotChecks, buckets: RateLimitBuckets): LoginGuard {
  return createLoginGuard({
    buckets,
    maxAttempts: w.loginAddress?.maxAttempts ?? null,
    captchaAfter: w.loginAddress?.captchaAfter ?? DEFAULT_LOGIN_CAPTCHA_AFTER,
    ...gateOf(
      w.botCheck === undefined ? null : { verify: w.botCheck.login, failOpen: w.botCheck.failOpen },
    ),
  });
}

/** Reset and verify resend ask every time once the pair is set (D-3591). */
export function accessCaptcha(w: BotChecks) {
  const b = w.botCheck;
  if (b === undefined) return {};
  return {
    captcha: {
      passwordReset: { verify: b.passwordReset, failOpen: b.failOpen },
      resendVerification: { verify: b.resendVerification, failOpen: b.failOpen },
    },
  };
}
