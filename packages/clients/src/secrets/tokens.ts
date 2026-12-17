import { createHash, randomBytes } from 'node:crypto';

/** Random bytes as base64url, after an optional prefix. 32 bytes make 43 characters. */
export function newToken(bytes = 32, prefix = ''): string {
  return prefix + randomBytes(bytes).toString('base64url');
}

/**
 * A webhook trigger's bearer `trigger.secret`: `whsec_` and 24 random bytes as base64url. It is
 * not a Standard Webhooks signing secret, whose key `signingKey` reads as standard base64.
 */
export function newWebhookSecret(): string {
  return newToken(24, 'whsec_');
}

/** The S256 code challenge for a PKCE verifier (RFC 7636 section 4.2). */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}
