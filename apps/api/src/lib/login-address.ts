import { z } from 'zod';

const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

/**
 * Sign-in tries per client address in 15 minutes (REQ-724, D-3591), with RELAY_RATE_LIMITS on,
 * and how many come before sign-in asks for the Turnstile check (0 asks every time).
 */
export const LOGIN_ADDRESS_ENV_SHAPE = {
  RELAY_LOGIN_ADDRESS_MAX_ATTEMPTS: int(1, 100_000).default(50),
  RELAY_LOGIN_CAPTCHA_AFTER: int(0, 1_000).default(3),
};

type LoginAddressEnv = {
  readonly RELAY_LOGIN_ADDRESS_MAX_ATTEMPTS: number;
  readonly RELAY_LOGIN_CAPTCHA_AFTER: number;
};

/** Sign-in's per-address checks; the cap is null with RELAY_RATE_LIMITS off. */
export interface LoginAddressPolicy {
  readonly maxAttempts: number | null;
  readonly captchaAfter: number;
}

export function loginAddressIssues(env: LoginAddressEnv, ctx: z.RefinementCtx): void {
  if (env.RELAY_LOGIN_CAPTCHA_AFTER < env.RELAY_LOGIN_ADDRESS_MAX_ATTEMPTS) return;
  ctx.addIssue({
    code: 'custom',
    path: ['RELAY_LOGIN_CAPTCHA_AFTER'],
    message: 'must be below RELAY_LOGIN_ADDRESS_MAX_ATTEMPTS, or sign-in never asks for the check',
  });
}

export function loginAddressPolicy(
  env: LoginAddressEnv,
  rateLimitsOn: boolean,
): LoginAddressPolicy {
  return {
    maxAttempts: rateLimitsOn ? env.RELAY_LOGIN_ADDRESS_MAX_ATTEMPTS : null,
    captchaAfter: env.RELAY_LOGIN_CAPTCHA_AFTER,
  };
}
