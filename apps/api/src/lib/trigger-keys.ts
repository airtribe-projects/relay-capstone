import { createHash } from 'node:crypto';
import { VENDOR_SCHEMES } from './vendor-signatures.js';

/**
 * A caller's Idempotency-Key (REQ-229): visible ASCII, no spaces, so a repeated header arrives
 * joined with ", " and is refused, not merged.
 */
export const IDEMPOTENCY_KEY_SHAPE = /^[\x21-\x7e]{1,255}$/;

const RERUN_PREFIX = 'rerun:';

/**
 * The prefixes of trigger keys Relay derives itself (REQ-469, REQ-224, REQ-468): a vendor's
 * delivery or event id, a Standard Webhooks `webhook-id`, an inbound email's message id, a re-run's
 * key under its source run (REQ-230). A caller's own Idempotency-Key may not start with one, or it
 * could claim a key a real delivery will use later and have that delivery replay into its run
 * whatever the body.
 */
export const DERIVED_KEY_PREFIXES: readonly string[] = [
  ...VENDOR_SCHEMES.map((v) => `${v}:`),
  'webhook-id:',
  'email:',
  RERUN_PREFIX,
];

/** The reserved prefix a key starts with, or null. Case-sensitive, as the claim's lookup is. */
export function derivedKeyPrefix(key: string): string | null {
  return DERIVED_KEY_PREFIXES.find((p) => key.startsWith(p)) ?? null;
}

/**
 * A re-run's Idempotency-Key as stored (REQ-230): under its source run, so the same key on another
 * run starts that run's own re-run. Hashed, so a 255-character key still fits the column.
 */
export function rerunKey(sourceRunId: string, key: string): string {
  return `${RERUN_PREFIX}${sourceRunId}:${createHash('sha256').update(key).digest('hex')}`;
}
