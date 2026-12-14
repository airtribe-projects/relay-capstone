import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import type { Workflow, WorkflowList } from '@relay/contract';
import { useApi } from '../api/api-context.js';
import { getWorkflow, listWorkflows } from '../api/endpoints.js';
import { queryKeys } from './query-keys.js';

/** `enabled: false` holds the read until it is needed, as the palette does until a word is typed. */
export function useWorkflows(options: { enabled?: boolean } = {}): UseQueryResult<WorkflowList> {
  const { client } = useApi();
  return useQuery({
    queryKey: queryKeys.workflows(),
    queryFn: ({ signal }) => listWorkflows(client, signal),
    enabled: options.enabled ?? true,
  });
}

export function useWorkflow(workflowId: string): UseQueryResult<Workflow> {
  const { client } = useApi();
  return useQuery({
    queryKey: queryKeys.workflow(workflowId),
    queryFn: ({ signal }) => getWorkflow(client, workflowId, signal),
  });
}
