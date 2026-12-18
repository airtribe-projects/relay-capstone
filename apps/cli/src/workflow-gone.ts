import type { RelayClient } from '@relay/sdk';
import { apiFailure } from './common.js';

/**
 * After a 404 on one of a workflow's routes: returns when the workflow is still there, so the
 * route itself is missing (graded, or the feature is off), and throws the workflow's own failure
 * when it was deleted meanwhile, which must never read as a server without the feature.
 */
export async function routeMissing(client: RelayClient, workflowId: string): Promise<void> {
  const wf = await client.GET('/workflows/{workflowId}', { params: { path: { workflowId } } });
  if (wf.data === undefined) throw apiFailure(wf.response.status, wf.error);
}
