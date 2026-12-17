import type { WorkflowDefinition } from '@relay/contract';
import { jsonDiff, type DiffRow } from '../components/json-diff.js';

type Node = WorkflowDefinition['nodes'][number];

// Empty params and no params run the same, and setting then clearing the last param leaves `{}`.
const withoutEmptyParams = (n: Node): Node => {
  if (n.params === undefined || Object.keys(n.params).length > 0) return n;
  const rest = { ...n };
  delete rest.params;
  return rest;
};

// Steps keyed by id, so a diff row names the step rather than its place in the list. A repeated
// id gets its own key, so dropping one copy still reads as a change to save.
const byStep = (d: WorkflowDefinition): Record<string, unknown> => {
  const seen = new Map<string, number>();
  const nodes = d.nodes.map((n): [string, Node] => {
    const count = (seen.get(n.id) ?? 0) + 1;
    seen.set(n.id, count);
    return [count === 1 ? n.id : `${n.id} (copy ${String(count)})`, withoutEmptyParams(n)];
  });
  return { ...d, nodes: Object.fromEntries(nodes) };
};

/**
 * What the draft changes against the definition the server holds. Publish saves the draft only
 * when this has rows, so it is also the test for "the server already holds this draft".
 */
export function draftChanges(saved: WorkflowDefinition, draft: WorkflowDefinition): DiffRow[] {
  return jsonDiff(byStep(saved), byStep(draft)).filter((r) => r.changed);
}
