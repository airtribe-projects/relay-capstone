import { randomBytes } from 'node:crypto';
import { DomainError } from '@relay/engine';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * `wf_` and a ULID: 48 bits of milliseconds then 80 random bits, Crockford base32. Sortable by
 * creation and unguessable, so a webhook path needs no tenant in it (REQ-705, REQ-766).
 */
export function newWorkflowId(now: number = Date.now(), random: Buffer = randomBytes(10)): string {
  // Anything else encodes to a wrong-length or wrapped id rather than a ULID.
  if (!Number.isInteger(now) || now < 0 || now >= 2 ** 48 || random.length !== 10) {
    throw new DomainError('invalid_argument', 'a ULID takes a 48-bit time and ten random bytes');
  }
  let time = '';
  let t = now;
  for (let i = 0; i < 10; i += 1) {
    time = (CROCKFORD[t % 32] ?? '0') + time;
    t = Math.floor(t / 32);
  }
  let rand = '';
  let bits = 0;
  let acc = 0;
  for (const byte of random) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      rand += CROCKFORD[(acc >> bits) & 31] ?? '0';
    }
    acc &= (1 << bits) - 1;
  }
  return `wf_${time}${rand}`;
}

/** A new org or workspace id: the prefix and a ULID, as workflow ids are (REQ-730). */
export function newTenantId(prefix: 'org' | 'ws'): string {
  return `${prefix}_${newWorkflowId().slice('wf_'.length)}`;
}
