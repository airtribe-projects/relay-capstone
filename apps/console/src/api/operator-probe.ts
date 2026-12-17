import type { OperatorOrgList } from '@relay/contract';
import { ApiError, type ApiClient } from './api-fetch.js';

/**
 * Whether this session is a platform operator (D-2237): one list read of a single org. A 404 is
 * "no", like the api's answer to everyone else; a 403 is an operator held by the two-step rule,
 * who still gets the pages so they can say why. Anything else is "no" too: the link is a hint and
 * the pages show their own errors. Apart from api/operator.ts so the shell's first load stays
 * clear of the operator pages' chunk.
 */
export async function probeOperator(client: ApiClient, signal: AbortSignal): Promise<boolean> {
  return (await askOperator(client, signal)) ?? false;
}

/**
 * The same probe, with null when the answer isn't settled (a network error, a 5xx, a 429 or an
 * abort), so only a real yes or no is kept for the sign-in (D-3253) and a reload asks again.
 */
export async function askOperator(client: ApiClient, signal: AbortSignal): Promise<boolean | null> {
  try {
    await client.request<OperatorOrgList>('/operator/orgs?limit=1', { signal });
    return true;
  } catch (error) {
    if (!(error instanceof ApiError)) return null;
    if (error.status === 403) return true;
    return error.status === 404 ? false : null;
  }
}

const KEPT = 'relay.operator-probe';

/** The answer this tab got for this sign-in, or null if it hasn't asked (or storage is off). */
export function keptOperatorAnswer(stamp: string): boolean | null {
  try {
    const raw = window.sessionStorage.getItem(KEPT);
    if (raw === null) return null;
    const [who, answer] = raw.split(' ');
    return who === stamp && (answer === 'yes' || answer === 'no') ? answer === 'yes' : null;
  } catch {
    return null;
  }
}

/** One entry, replaced by the next sign-in's, so nothing piles up. */
export function keepOperatorAnswer(stamp: string, operator: boolean): void {
  try {
    window.sessionStorage.setItem(KEPT, `${stamp} ${operator ? 'yes' : 'no'}`);
  } catch {
    // Storage full or blocked: the next load asks again, as before.
  }
}

/** At sign-out, so the next person at the browser can't read who was an operator. */
export function forgetOperatorAnswer(): void {
  try {
    window.sessionStorage.removeItem(KEPT);
  } catch {
    // Nothing kept.
  }
}
