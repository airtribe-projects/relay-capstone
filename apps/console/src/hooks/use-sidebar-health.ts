import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useApi } from '../api/api-context.js';
import { getSystemHealth } from '../api/system-health.js';
import { OPTIONAL, useLive } from '../app/live.js';
import { queryKeys } from './query-keys.js';

/** One sample every 30 s, ten kept: the footer's five minutes (D-3131). */
export const QUEUE_SAMPLE_MS = 30_000;

/**
 * `GET /ops/health` for the sidebar's queue footer (REQ-375, D-3131), under its own key: every
 * 30 s while the tab is visible (TanStack's default) and live updates run (WCAG 2.2.2). A refused
 * or failed read stops it for good: single mode's session can't say who is an admin. Resuming
 * live updates reads it at once.
 */
export function useSidebarHealth() {
  const { client } = useApi();
  const live = useLive();
  const health = useQuery({
    queryKey: queryKeys.sidebarHealth(),
    queryFn: ({ signal }) => getSystemHealth(client, signal),
    refetchInterval: (query) =>
      query.state.status === 'error' || live === null || live.paused ? false : QUEUE_SAMPLE_MS,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    meta: OPTIONAL,
  });
  const paused = live?.paused === true;
  const wasPaused = useRef(false);
  const { isError, refetch } = health;
  useEffect(() => {
    if (paused) {
      wasPaused.current = true;
      return;
    }
    if (!wasPaused.current) return;
    wasPaused.current = false;
    // Not POLLED, so the resume itself reads it: a sample later the graph's history would be the
    // depths from before the pause. A refused read stays stopped.
    if (!isError) void refetch();
  }, [paused, isError, refetch]);
  return health;
}
