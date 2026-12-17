import {
  READ_METHODS,
  stepSpec,
  type Catalog,
  type ExtensionCatalog,
  type WorkflowDefinition,
} from '@relay/engine';

/** What a caller can tell about a workflow from its definition alone (REQ-621). */
export interface WorkflowFacts {
  readonly needsApproval: boolean;
  /** Side-effect node types, sorted, each once. */
  readonly sideEffects: readonly string[];
  readonly aiSteps: number;
}

/** Side effects come from the pack and, when it is loaded, the extension catalog (send_email, say). */
export function workflowFacts(
  def: WorkflowDefinition,
  catalog: Catalog,
  extension?: ExtensionCatalog | null,
): WorkflowFacts {
  const sideEffects = new Set<string>();
  let needsApproval = false;
  let aiSteps = 0;
  for (const node of def.nodes) {
    if (node.type === 'approval') needsApproval = true;
    if (node.type === 'ai') aiSteps += 1;
    // A published definition only holds catalog types, but a row is data: skip what isn't one.
    if (stepSpec(catalog, extension, node.type)?.sideEffect !== true) continue;
    // The engine runs these reads with no key (plan-next-step), so discovery does not list them.
    if (node.type === 'http_request' && node.params?.['method'] === 'GET') continue;
    if (node.type === 'call_operation' && READ_METHODS.has(String(node.params?.['method'])))
      continue;
    sideEffects.add(node.type);
  }
  return { needsApproval, sideEffects: [...sideEffects].sort(), aiSteps };
}

/** The route that starts a run of this trigger type, or null when only the scheduler can. */
export function triggerPath(id: string, type: string): string | null {
  const encoded = encodeURIComponent(id);
  if (type === 'webhook') return `/hooks/${encoded}`;
  if (type === 'manual') return `/workflows/${encoded}/trigger`;
  return null;
}
