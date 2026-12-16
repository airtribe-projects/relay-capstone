import { useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query';
import type { Workflow, WorkflowDefinition } from '@relay/contract';
import { useApi } from '../api/api-context.js';
import { updateWorkflow } from '../api/endpoints.js';
import { queryKeys } from '../hooks/query-keys.js';

/** What the builder saves, and the `updated_at` it read the workflow at (REQ-323). */
export interface DraftSave {
  readonly definition: WorkflowDefinition;
  readonly revision: string;
}

/**
 * Saves the builder's edit as the workflow's draft and puts the stored workflow in the cache.
 * A save elsewhere since `revision` makes it a 409 rather than overwrite that change.
 */
export function useSaveDraft(workflowId: string): UseMutationResult<Workflow, unknown, DraftSave> {
  const { client } = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ definition, revision }: DraftSave) =>
      updateWorkflow(client, workflowId, definition, revision),
    onSuccess: (workflow) => {
      queryClient.setQueryData(queryKeys.workflow(workflowId), workflow);
    },
  });
}
