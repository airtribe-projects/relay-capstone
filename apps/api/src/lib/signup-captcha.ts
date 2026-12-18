import { SIGNUP_CAPTCHA_ACTION } from '@relay/contract';
import type { ApiConfig } from '../config.js';

/**
 * What siteverify must report back for a sign-up token (REQ-724, D-3590): the `signup` action
 * always, and RELAY_PUBLIC_URL's host whenever it is set.
 */
export function signupCaptchaChecks(turnstile: NonNullable<ApiConfig['signup']['turnstile']>): {
  readonly action: string;
  readonly hostname?: string;
} {
  return {
    action: SIGNUP_CAPTCHA_ACTION,
    ...(turnstile.hostname === null ? {} : { hostname: turnstile.hostname }),
  };
}
