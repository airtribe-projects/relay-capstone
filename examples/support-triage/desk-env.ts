import * as z from '@relay/contract/browser-zod';
import { credentialSafeUrl } from '../secure-url.js';

// An upstream origin: the bridge forwards the caller's cookie or bearer to it.
const Origin = z.string().check(
  z.refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return (
      credentialSafeUrl(value) &&
      url.username === '' &&
      url.password === '' &&
      url.pathname === '/' &&
      url.search === '' &&
      url.hash === ''
    );
  }, 'must be an https origin, or http on loopback'),
);

/** The support desk bridge's environment (REQ-548). */
export const DeskEnv = z.object({
  RELAY_API_URL: z._default(Origin, 'http://127.0.0.1:8080'),
  TRUSTDESK_URL: z._default(Origin, 'http://127.0.0.1:8095'),
  TRUSTDESK_DESK_PORT: z._default(z.coerce.number().check(z.int(), z.gte(1), z.lte(65535)), 8096),
  TRUSTDESK_DESK_READ_TOKEN: z.optional(z.string().check(z.regex(/^\S+$/))),
  TRUSTDESK_EVAL_REPORT: z.optional(z.string().check(z.minLength(1))),
});
