import { z } from 'zod';
import { parseDenyEntry } from './ssrf-guard.js';

/**
 * REQ-764: RELAY_SSRF_DENY, read the same way by every process that sends to a URL a user picks.
 * Host names, addresses or CIDRs outbound calls never reach, allowlisted or not, such as the
 * host's own public address. Applies in both modes.
 */
export const SSRF_DENY_ENV_SHAPE = {
  RELAY_SSRF_DENY: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== ''),
    )
    .refine(
      (entries) => entries.every((entry) => parseDenyEntry(entry) !== undefined),
      'must be comma-separated host names, addresses or CIDRs, e.g. db.internal,203.0.113.9,10.8.0.0/16',
    ),
};

// Metadata endpoints by name. Their addresses are link-local or reserved and already blocked;
// refusing the names too keeps a resolver that maps them elsewhere from mattering.
export const METADATA_HOSTS: readonly string[] = [
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
];

/**
 * REQ-764: what the guard always refuses. Operator entries apply in both modes; in multi mode the
 * hosts of the deployment's own services join them, since a tenant's request must never reach the
 * database, the mock world, the model gateway, the mail relay or the trace collector.
 */
export function ssrfDenylist(
  tenancy: 'single' | 'multi',
  extra: readonly string[],
  serviceUrls: readonly (string | undefined)[],
): readonly string[] {
  const entries = extra.map((entry) => entry.toLowerCase());
  if (tenancy === 'multi') {
    entries.push(...METADATA_HOSTS);
    for (const raw of serviceUrls) {
      const host = raw === undefined ? undefined : URL.parse(raw)?.hostname;
      // A libpq URL can name several hosts (db1,db2); each one is denied on its own.
      for (const one of (host ?? '').split(',')) {
        const name = one.trim().toLowerCase();
        // A wildcard bind (0.0.0.0, ::) names no host to deny; the ranges already cover it.
        if (name !== '' && name !== '0.0.0.0' && name !== '[::]') entries.push(name);
      }
    }
  }
  return [...new Set(entries)].sort();
}
