import { useId, useMemo, type JSX } from 'react';
import type { WorkflowDefinition } from '@relay/contract';
import {
  narrate,
  plainText,
  type NarratedStep,
  type NarrateWords,
  type StepNames,
} from '@relay/contract/narrate';

function Steps(props: { steps: readonly NarratedStep[]; words?: NarrateWords }): JSX.Element {
  const { words } = props;
  return (
    <ol className="m-0 grid list-decimal gap-1 pl-5">
      {props.steps.map((s, i) => (
        // The list is rebuilt whole on every change, so the position is a stable key.
        <li key={i}>
          {s.node_id !== null &&
            (words === undefined ? (
              <code className="font-mono text-xs">{plainText(s.node_id)}</code>
            ) : (
              <span className="font-medium">{plainText(words.step(s.node_id))}</span>
            ))}
          {s.node_id !== null && ' '}
          {s.text}
          {s.branches?.map((b) => (
            <div key={b.label} className="mt-1">
              <span className="font-medium">{`${b.label}:`}</span>
              <Steps steps={b.steps} {...(words === undefined ? {} : { words })} />
            </div>
          ))}
        </li>
      ))}
    </ol>
  );
}

/** What a workflow does, in plain English (REQ-327), for the builder, gallery and publish dialog. */
export function Narration(props: {
  definition: WorkflowDefinition;
  names?: StepNames;
  /** The Simple view's step and field words (D-3011); ids and keys stay as is without them. */
  words?: NarrateWords;
  heading?: string;
  /** 3 inside a dialog whose title is already the h2. */
  level?: 2 | 3;
}): JSX.Element {
  const id = useId();
  const n = useMemo(
    () => narrate(props.definition, props.names, props.words),
    [props.definition, props.names, props.words],
  );
  return (
    <section aria-labelledby={id} className="grid gap-2 rounded-control border p-3 text-sm">
      {props.level === 3 ? (
        <h3 id={id} className="m-0 text-base">
          {props.heading ?? 'What this workflow does'}
        </h3>
      ) : (
        <h2 id={id} className="m-0 text-base">
          {props.heading ?? 'What this workflow does'}
        </h2>
      )}
      <p className="m-0">{n.start}</p>
      <Steps steps={n.steps} {...(props.words === undefined ? {} : { words: props.words })} />
      {n.notes.map((note) => (
        <p key={note} className="m-0 text-fg-muted">
          {note}
        </p>
      ))}
    </section>
  );
}
