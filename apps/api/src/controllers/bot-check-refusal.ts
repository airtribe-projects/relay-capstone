import type { ErrorBody } from '@relay/contract';
import type { BotCheckRefusal } from '../lib/bot-check.js';
import { toErrorResult, type HttpResult } from './http-result.js';

/** The api's answer to a refused bot check, shared by sign-in, reset and resend (D-3591). */
export function botCheckRefusal(verdict: BotCheckRefusal): HttpResult<ErrorBody> {
  switch (verdict.reason) {
    case 'rate_limited':
      return toErrorResult({
        code: 'rate_limited',
        message: 'Too many attempts from this network. Try again later.',
        retryAfterSeconds: verdict.retryAfterSeconds,
      });
    case 'captcha_required':
      return toErrorResult({
        code: 'captcha_required',
        message: 'Complete the security check and try again',
      });
    case 'captcha_unavailable':
      return toErrorResult({
        code: 'captcha_unavailable',
        message: 'The security check is unavailable right now. Try again shortly.',
      });
  }
}
