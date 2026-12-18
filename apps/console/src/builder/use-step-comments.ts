import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { StepThread, StepThreadList } from '@relay/contract';
import { useApi } from '../api/api-context.js';
import { addStepComment, listStepComments, setStepThreadResolved } from '../api/endpoints.js';
import { queryKeys } from '../hooks/query-keys.js';
import { stepCommentsEnabled, useBootFlags } from '../hooks/use-profile.js';

// Writes in the order they were sent, and per thread the newest one installed. Kept per client,
// not per panel, since a write sent before the panel closed can answer after it reopens.
let sent = 0;
const installed = new WeakMap<QueryClient, Map<string, number>>();

/** Review threads on one step (REQ-331), and the writes that change them. */
export function useStepComments(workflowId: string, nodeId: string) {
  const { client } = useApi();
  const queryClient = useQueryClient();
  const enabled = stepCommentsEnabled(useBootFlags());
  const key = queryKeys.stepComments(workflowId, nodeId);
  const threads = useQuery({
    queryKey: key,
    enabled,
    retry: false,
    queryFn: ({ signal }) => listStepComments(client, workflowId, nodeId, signal),
  });
  // Each write answers the whole thread, so the list updates without a second read. The key
  // comes from the thread, not the step shown now: the selection may have moved since it was sent.
  const put = async (thread: StepThread, order: { seq: number }): Promise<void> => {
    const threadKey = queryKeys.stepComments(workflowId, thread.node_id);
    const newest = installed.get(queryClient) ?? new Map<string, number>();
    installed.set(queryClient, newest);
    if ((newest.get(thread.id) ?? 0) > order.seq) {
      // A newer write already answered for this thread; a fresh read settles both.
      await queryClient.invalidateQueries({ queryKey: threadKey });
      return;
    }
    newest.set(thread.id, order.seq);
    // A list read that began before the write would otherwise land on top of it.
    await queryClient.cancelQueries({ queryKey: threadKey });
    if (queryClient.getQueryData(threadKey) === undefined) {
      // A cancelled first load has nothing to merge into and would sit pending; read afresh.
      await queryClient.invalidateQueries({ queryKey: threadKey });
      return;
    }
    queryClient.setQueryData<StepThreadList>(threadKey, (old) => {
      if (old === undefined) return old;
      const rest = old.threads.filter((t) => t.id !== thread.id);
      const threads = [...rest, thread].sort((a, b) =>
        a.created_at === b.created_at
          ? a.id.localeCompare(b.id)
          : a.created_at.localeCompare(b.created_at),
      );
      return { threads };
    });
  };
  const add = useMutation({
    mutationFn: (c: { body: string; threadId?: string }) =>
      addStepComment(client, workflowId, {
        node_id: nodeId,
        body: c.body,
        ...(c.threadId === undefined ? {} : { thread_id: c.threadId }),
      }),
    onMutate: () => ({ seq: ++sent }),
    onSuccess: (thread, _vars, order) => put(thread, order),
  });
  const resolve = useMutation({
    mutationFn: (c: { threadId: string; resolved: boolean }) =>
      setStepThreadResolved(client, workflowId, c.threadId, c.resolved),
    onMutate: () => ({ seq: ++sent }),
    onSuccess: (thread, _vars, order) => put(thread, order),
  });
  return { enabled, threads, add, resolve };
}
