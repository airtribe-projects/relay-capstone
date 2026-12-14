import { useId, type JSX } from 'react';
import type { WorkflowDefinition } from '@relay/contract';
import { Button } from '../components/button.js';
import { CircleX, TriangleAlert } from '../components/icons.js';
import type { Issue } from './issues.js';
import { stepRows } from './steps-order.js';

// The inspector's small buttons, as in the editor.
const SMALL = 'px-2! py-0.5! text-xs';

/**
 * What the inspector leads to with nothing selected (D-3212): what blocks publish before what
 * only needs a look, and among those the earliest in run order, as "Next problem" walks them.
 * A finding on the workflow itself, not a step, counts too: it is shown, with no step to show.
 */
export function firstProblem(
  definition: WorkflowDefinition,
  issues: readonly Issue[],
): Issue | undefined {
  const order = new Map(stepRows(definition).map((r, i) => [r.id, i]));
  const rank = (i: Issue): number =>
    (i.severity === 'error' ? 0 : 1e6) + (i.node_id === null ? -1 : (order.get(i.node_id) ?? 1e5));
  return [...issues].sort((a, b) => rank(a) - rank(b))[0];
}

/**
 * The inspector with nothing selected (D-3212): the preview always shows something useful here,
 * so it sums up the workflow and leads to the first problem.
 */
export function WorkflowSummary(props: {
  definition: WorkflowDefinition;
  issues: readonly Issue[];
  toFix: number;
  toCheck: number;
  name: (id: string) => string;
  onShow: (id: string) => void;
}): JSX.Element {
  const titleId = useId();
  const steps = props.definition.nodes.length;
  const first = firstProblem(props.definition, props.issues);
  const fix = first?.severity === 'error';
  const at = first?.node_id ?? null;
  // A check can be a moment behind the edits; a step deleted since has nothing to show.
  const shown = at !== null && props.definition.nodes.filter((n) => n.id === at).length === 1;
  return (
    <div className="grid gap-2 text-sm" data-workflow-summary="">
      <p className="m-0">
        {`${String(steps)} ${steps === 1 ? 'step' : 'steps'}`}
        {props.toFix + props.toCheck === 0
          ? ', nothing to fix.'
          : `, ${String(props.toFix)} to fix, ${String(props.toCheck)} to check.`}
      </p>
      {first !== undefined && (
        <section
          aria-labelledby={titleId}
          className={`grid gap-1 rounded-control border px-3 py-2 ${fix ? 'border-danger-text bg-danger-subtle' : 'border-warning-text bg-warning-subtle'}`}
        >
          {/* Said in words and drawn by shape, never by colour alone (WCAG 1.4.1, D-3209). */}
          <h3 id={titleId} className="m-0 flex items-center gap-1.5 text-sm font-medium">
            {fix ? (
              <CircleX aria-hidden="true" className="size-4 shrink-0 text-danger-text" />
            ) : (
              <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-warning-text" />
            )}
            {`First problem, ${fix ? 'to fix' : 'to check'}, ${at === null ? 'on the workflow' : `in ${props.name(at)}`}`}
          </h3>
          <p className="m-0">{first.message}</p>
          {shown && (
            <div>
              <Button
                variant="secondary"
                className={SMALL}
                aria-describedby={titleId}
                onClick={() => {
                  props.onShow(at);
                }}
              >
                Show the step
              </Button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
