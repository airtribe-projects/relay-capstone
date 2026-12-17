import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import type { WorkflowDefinition } from '@relay/contract';
import { ApiError } from '../api/api-fetch.js';
import { useApi } from '../api/api-context.js';
import type { ApiClient } from '../api/api-fetch.js';
import {
  createWorkflow,
  getWorkflow,
  listVersions,
  publishWorkflow,
  updateWorkflow,
} from '../api/endpoints.js';
import { queryKeys } from '../hooks/query-keys.js';
import type { HandlerRead, StoredHandler, UndoSave } from './undo-model.js';

/** Whether the stored definition differs from the serving version; false where versions aren't served. */
async function draftChanged(
  client: ApiClient,
  handlerId: string,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    return (await listVersions(client, handlerId, null, signal)).draft_changed;
  } catch (err) {
    // Without the versions route there is no live edit either, so the status says it all.
    if (err instanceof ApiError && err.status === 404) return false;
    throw err;
  }
}

/** The source's undo handler (REQ-583), read only when undos can be offered at all. */
export function useUndoHandler(handlerId: string | null): HandlerRead {
  const { client } = useApi();
  const query = useQuery({
    queryKey: queryKeys.undoHandler(handlerId ?? ''),
    enabled: handlerId !== null,
    queryFn: async ({ signal }): Promise<StoredHandler | null> => {
      try {
        const id = handlerId ?? '';
        const workflow = await getWorkflow(client, id, signal);
        const stored = { definition: workflow.definition, revision: workflow.updated_at };
        if (workflow.status !== 'published') return { ...stored, published: false };
        // Under live edit a published handler's definition can be a newer draft than what serves.
        return { ...stored, published: !(await draftChanged(client, id, signal)) };
      } catch (err) {
        // No workflow has the id yet: the first save creates it.
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      }
    },
    retry: false,
  });
  const { isError, data } = query;
  // One object per answer, so what the editor derives from it isn't redone every render.
  return useMemo(
    () =>
      // A refresh that fails after a write keeps the last answer rather than hiding the undos.
      data !== undefined
        ? { kind: 'loaded', workflow: data }
        : isError
          ? { kind: 'failed' }
          : { kind: 'loading' },
    [isError, data],
  );
}

/**
 * The handler's two writes, each refreshing the read so the editor sees what was stored. Each
 * carries the revision it builds on, so a save made elsewhere since the read is refused, not
 * replaced or published unseen; each answers with the revision it left.
 */
export function useUndoHandlerWrites(): {
  save: (
    handlerId: string,
    handler: WorkflowDefinition,
    create: boolean,
    revision: string | null,
  ) => Promise<string>;
  publish: (handlerId: string, revision: string | null) => Promise<string>;
} {
  const { client } = useApi();
  const queryClient = useQueryClient();
  const refresh = (handlerId: string): Promise<void> =>
    queryClient.invalidateQueries({ queryKey: queryKeys.undoHandler(handlerId) });
  return {
    save: async (handlerId, handler, create, revision) => {
      const workflow = create
        ? await createWorkflow(client, handler)
        : await updateWorkflow(client, handlerId, handler, revision ?? undefined);
      await refresh(handlerId);
      return workflow.updated_at;
    },
    publish: async (handlerId, revision) => {
      const workflow = await publishWorkflow(client, handlerId, revision ?? undefined);
      await refresh(handlerId);
      return workflow.updated_at;
    },
  };
}

/**
 * Saves and publishes the handler `save` asks for, before anything that routes failures to it is
 * stored (Describe's Keep); null when done, else why nothing should be stored yet.
 */
export async function writeUndoHandler(
  writes: ReturnType<typeof useUndoHandlerWrites>,
  handlerId: string,
  save: UndoSave,
): Promise<string | null> {
  if (save.kind === 'refused') return save.message;
  if (save.kind === 'unchanged') return null;
  let at = save.revision;
  if (save.write !== 'none') {
    at = await writes.save(handlerId, save.handler, save.write === 'create', at);
  }
  await writes.publish(handlerId, at);
  return null;
}
