import { queryOptions, useQuery } from '@tanstack/react-query';
import type { ApprovalStatus } from '@relay/contract';
import type { ApiClient } from '../api/api-fetch.js';
import { listApprovalPage } from '../api/endpoints.js';
import { POLLED, useLive, type Live } from '../app/live.js';
import { useApi } from '../api/api-context.js';
import { focusRefetch, LIST_POLL_MS, pollInterval } from './polling.js';
import { queryKeys } from './query-keys.js';

/**
 * The inbox's first page (REQ-247), as one query the inbox, the overview and the nav count share
 * (D-3130): the pending tab polls every 5 s like v1's list; decided rows only change by someone's
 * decision, so that tab refetches on focus and after a decision, not on a timer.
 */
export function approvalPageQuery(
  client: ApiClient,
  status: ApprovalStatus | null,
  live: Live | null,
) {
  return queryOptions({
    queryKey: queryKeys.approvalInbox(status),
    queryFn: ({ signal }) => listApprovalPage(client, status, null, signal),
    refetchInterval: (query) =>
      status === 'pending' ? pollInterval(LIST_POLL_MS, live, query.state) : false,
    refetchOnWindowFocus: focusRefetch(live),
    refetchOnReconnect: focusRefetch(live),
    // Fresh for one poll, so a page mounting after the nav count's read reuses it.
    ...(status === 'pending' ? { meta: POLLED, staleTime: LIST_POLL_MS } : {}),
  });
}

/**
 * The Approvals nav item's count (D-3130): the pending first page's length, "50+" when more sit
 * behind it, null at 0 or before it is read. Off on a token tab, which keeps v1's calls (REQ-257).
 */
export function usePendingApprovalCount(enabled: boolean): string | null {
  const { client } = useApi();
  const live = useLive();
  const { data } = useQuery({ ...approvalPageQuery(client, 'pending', live), enabled });
  if (!enabled || data === undefined || data.approvals.length === 0) return null;
  return data.next_cursor === null
    ? String(data.approvals.length)
    : `${String(data.approvals.length)}+`;
}
