import { createHash } from 'node:crypto';
import { newToken, pkceChallenge } from './tokens.js';
import { z } from 'zod';
import { cookieFrom } from './session-token.js';

// An OAuth2 connection consent in flight (REQ-466 part two, D-1345), kept like sign-in's (D-289):
// the state, PKCE verifier, connection name, version, workspace and starter travel in a short-lived
// `__Host-` cookie from start to callback, so any api instance can finish what another started,
// with no table to clean up. The callback's `state` must equal the cookie's, so a cross-site page
// can't plant a code from its own account on this connection; the workspace is the one the
// provider's headerless redirect acts in, and only the person who started it can finish it (D-3435).

export const CONSENT_FLOW_COOKIE = '__Host-relay_oauth_consent';
/** Long enough to consent at the provider, short enough that a stale tab can't finish. */
export const CONSENT_FLOW_SECONDS = 600;
/** Where the provider sends the browser back. */
export const CONSENT_CALLBACK_PATH = '/connections/oauth/callback';

export interface ConsentFlow {
  readonly state: string;
  readonly codeVerifier: string;
  readonly name: string;
  readonly version: number;
  /** The workspace that started the consent; the grant is stored there and nowhere else. */
  readonly workspaceId: string;
  /** Digest of the user who started it, so a teammate later in the same browser can't finish it. */
  readonly starter: string;
}

const randomPart = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const flowValue = z.tuple([
  randomPart,
  randomPart,
  z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/),
  z
    .string()
    .regex(/^[1-9][0-9]{0,8}$/)
    .transform(Number),
  z
    .string()
    .regex(/^[0-9]{10}$/)
    .transform(Number),
  z.string().regex(/^ws_[A-Za-z0-9_-]{1,64}$/),
  randomPart,
]);

const random43 = () => newToken();

/** The cookie's stand-in for a user id: fixed length and dot-free, and not the id itself. */
export function consentStarter(userId: string): string {
  return createHash('sha256').update('relay-oauth-consent:').update(userId).digest('base64url');
}

/** A new flow for one connection version: random state and a PKCE verifier (RFC 7636). */
export function newConsentFlow(
  name: string,
  version: number,
  workspaceId: string,
  userId: string,
): ConsentFlow {
  return {
    state: random43(),
    codeVerifier: random43(),
    name,
    version,
    workspaceId,
    starter: consentStarter(userId),
  };
}

/** The S256 challenge the provider gets in place of the verifier. */
export function codeChallenge(verifier: string): string {
  return pkceChallenge(verifier);
}

export function consentFlowCookie(flow: ConsentFlow, nowMs: number): string {
  const issued = String(Math.floor(nowMs / 1_000));
  const value = `${flow.state}.${flow.codeVerifier}.${flow.name}.${String(flow.version)}.${issued}.${flow.workspaceId}.${flow.starter}`;
  return `${CONSENT_FLOW_COOKIE}=${value}; Path=/; Max-Age=${String(CONSENT_FLOW_SECONDS)}; Secure; HttpOnly; SameSite=Lax`;
}

export function clearedConsentFlowCookie(): string {
  return `${CONSENT_FLOW_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`;
}

/**
 * The flow a Cookie header carries, or null when it is missing, doubled, malformed or older
 * than CONSENT_FLOW_SECONDS. The age is checked here too, since a browser's Max-Age is advice.
 */
export function consentFlowFrom(
  cookieHeader: string | undefined,
  nowMs: number,
): ConsentFlow | null {
  const parsed = flowValue.safeParse(cookieFrom(cookieHeader, CONSENT_FLOW_COOKIE)?.split('.'));
  if (!parsed.success) return null;
  const [state, codeVerifier, name, version, issued, workspaceId, starter] = parsed.data;
  const age = nowMs / 1_000 - issued;
  // Written so a NaN age fails too; a minute of clock skew either way is allowed.
  if (!(age >= -60 && age <= CONSENT_FLOW_SECONDS)) return null;
  return { state, codeVerifier, name, version, workspaceId, starter };
}
