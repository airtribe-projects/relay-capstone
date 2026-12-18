import type { CaptchaAction } from '@relay/contract';
import type { ApiConfig } from '../config.js';

/**
 * What siteverify must report back for a form's token (REQ-724, D-3590, D-3591): that form's
 * action always, and RELAY_PUBLIC_URL's host whenever it is set.
 */
export function captchaChecks(
  turnstile: NonNullable<ApiConfig['signup']['turnstile']>,
  action: CaptchaAction,
): { readonly action: CaptchaAction; readonly hostname?: string } {
  return {
    action,
    ...(turnstile.hostname === null ? {} : { hostname: turnstile.hostname }),
  };
}
