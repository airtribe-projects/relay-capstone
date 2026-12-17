import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useApi } from '../api/api-context.js';
import { askOperator, keepOperatorAnswer, keptOperatorAnswer } from '../api/operator-probe.js';
import { useSessionStamp } from '../app/use-signed-in.js';
import { multiTenancyEnabled, useCachedBootFlags } from './use-profile.js';
import { queryKeys } from './query-keys.js';

/**
 * Whether the shell shows the Operator link (REQ-780, D-2237). Only a signed-in session on a
 * multi-mode install asks, once per session; single mode and token tabs never call the route.
 * The answer is fetched into the cache and read from it with no observer, like the shell's other
 * nav flags, so a cleared cache (sign-out, a refused token) stays empty. With no observer it
 * would be garbage-collected after five minutes and asked again, so it is never collected, and
 * workspace resets leave operator keys alone. Kept apart from the operator pages' hooks so their
 * code stays in the pages' lazy chunk.
 *
 * The answer is also kept in this tab's sessionStorage for the sign-in that got it (D-3253), so a
 * reload doesn't ask again: for everyone but an operator the probe is a 404, which the browser
 * logs as a failed load. A new sign-in asks again, and sign-out forgets it.
 */
export function useOperatorNav(signedIn: boolean): boolean {
  const { client } = useApi();
  const queryClient = useQueryClient();
  const boot = useCachedBootFlags();
  const want = signedIn && multiTenancyEnabled(boot);
  const stamp = useSessionStamp();
  const subscribe = useCallback(
    (onChange: () => void) => queryClient.getQueryCache().subscribe(onChange),
    [queryClient],
  );
  const known = useSyncExternalStore(subscribe, () =>
    queryClient.getQueryData<boolean>(queryKeys.isOperator()),
  );
  useEffect(() => {
    if (!want || known !== undefined) return;
    const kept = stamp === null ? null : keptOperatorAnswer(stamp);
    queryClient
      .query({
        queryKey: queryKeys.isOperator(),
        queryFn: async ({ signal }) => {
          if (kept !== null) return kept;
          const answer = await askOperator(client, signal);
          // Only a settled yes or no is kept; a failed probe is asked again on the next load.
          if (stamp !== null && answer !== null && !signal.aborted)
            keepOperatorAnswer(stamp, answer);
          return answer ?? false;
        },
        staleTime: Infinity,
        gcTime: Infinity,
        retry: false,
      })
      .catch(() => undefined);
  }, [want, known, stamp, queryClient, client]);
  return want && known === true;
}
