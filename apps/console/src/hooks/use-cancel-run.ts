import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Run } from '@relay/contract';
import { useApi } from '../api/api-context.js';
import { cancelRun } from '../api/endpoints.js';
import { isConflict } from './use-approvals.js';
import { queryKeys } from './query-keys.js';

export type CancelOutcome =
  | { kind: 'cancelled' }
  | { kind: 'requested' }
  | { kind: 'already_finished' }
  | { kind: 'failed'; error: unknown };

/** Sent once (mutations never retry); every outcome refreshes runs and approvals (REQ-035, REQ-036). */
export function useCancelRun(runId: string, onOutcome: (o: CancelOutcome) => void) {
  const { client } = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => cancelRun(client, runId),
    onSuccess: (res) => {
      // The answer is the run's new state, so the page agrees with the note even if the refetch fails.
      queryClient.setQueryData<Run>(queryKeys.run(runId), (run) => {
        if (run === undefined) return run;
        const next = {
          ...run,
          status: res.body.status,
          cancel_requested_at: res.body.cancel_requested_at,
        };
        if (res.status !== 200 || run.finished_at !== null) return next;
        // A 200 ended the run just now; without an end the summary would keep counting it up.
        const now = Date.now();
        const started = run.started_at === null ? Number.NaN : Date.parse(run.started_at);
        return {
          ...next,
          finished_at: new Date(now).toISOString(),
          duration_ms: Number.isNaN(started) ? null : Math.max(0, now - started),
        };
      });
      onOutcome(res.status === 202 ? { kind: 'requested' } : { kind: 'cancelled' });
    },
    onError: (error) => {
      onOutcome(isConflict(error) ? { kind: 'already_finished' } : { kind: 'failed', error });
    },
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.runs() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.approvals() }),
      ]);
    },
  });
}
