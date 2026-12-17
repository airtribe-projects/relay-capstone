import {
  memo,
  useContext,
  useId,
  useMemo,
  type JSX,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import type { StepCategory, WorkflowDefinition } from '@relay/contract';
import {
  plainText,
  stepSentence,
  type NarrateWords,
  type StepNames,
} from '@relay/contract/narrate';
import { useStableHandler } from '../hooks/use-stable-handler.js';
import { IntegrationMark } from '../components/integration-mark.js';
import { stepVendor } from '../components/integration-vendor.js';
import { useStepMarkFiles } from './imported-marks.js';
import { CategoryContext, CategoryMark, CategoryTile, categoryLabel } from './categories.js';
import type { EdgeRef } from './edits.js';
import { CircleX, Plus, TriangleAlert } from '../components/icons.js';
import type { IssueCount } from './issues.js';
import { stepRows, type StepRow, type WayOutRow } from './steps-order.js';

// 24 by 24 CSS px at least, for WCAG 2.5.8.
export const TARGET = 'min-h-6 min-w-6';
// Quiet dashed adds, as in builder-preview: the step rows are the content, not the add buttons.
const ADD = `${TARGET} rounded-control border border-dashed border-border-strong bg-transparent px-2 text-xs font-normal text-fg-muted hover:bg-hover hover:text-fg`;
/*
 * The app preview's row "+" (D-3209): shown on hover, on focus anywhere in the row, on the
 * selected row and always on a touch screen, which has no hover.
 */
const ROW_ADD = `${TARGET} inline-flex shrink-0 items-center justify-center gap-0.5 rounded-control border border-dashed border-border-strong bg-surface px-1 text-xs text-fg-muted pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-has-aria-pressed:pointer-events-auto pointer-coarse:pointer-events-auto group-focus-within:opacity-100 group-has-aria-pressed:opacity-100 hover:bg-hover pointer-coarse:opacity-100 hover:text-fg focus-visible:opacity-100`;
// Literal class names, so Tailwind finds them; deeper nesting stops indenting.
const INDENT = ['pl-0', 'pl-4', 'pl-8', 'pl-12', 'pl-16', 'pl-20'] as const;
const KEYS: readonly (readonly [string, string])[] = [
  ['Up, Down', 'Move between steps'],
  ['Home, End', 'First or last step'],
  ['Enter, Space', 'Select the step alone'],
  ['Shift+Enter', 'Add it to the selection, or take it out'],
  ['Delete, Backspace', 'Delete the selection'],
  ['Escape', 'Clear the selection'],
  ['Ctrl+C, Ctrl+V (Cmd on a Mac)', 'Copy the selection, paste after it'],
  ['Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y (Cmd on a Mac)', 'Undo and redo'],
];

function waysText(ways: readonly WayOutRow[], words?: NarrateWords): string {
  return ways
    .map(
      (w) =>
        `${w.label}: ${w.target === null ? 'End' : plainText(words?.step(w.target) ?? w.target)}`,
    )
    .join(', ');
}

export function said(ids: readonly string[]): string {
  return ids.length === 0 ? 'No step selected.' : `Selected ${ids.join(', ')}.`;
}

/**
 * The Steps pane (REQ-317): every step as a row in run order, with the same selection as the
 * canvas and keys for everything the canvas does, so nothing needs a drag (WCAG 2.5.7).
 */
export function StepsList(props: {
  definition: WorkflowDefinition;
  names: Readonly<Record<string, string>>;
  typeNames: StepNames;
  /** The Simple view's words (D-3011): rows then show names only, and summaries say fields in words. */
  words?: NarrateWords;
  trigger: string;
  selected: ReadonlySet<string>;
  onSelect: (ids: readonly string[]) => void;
  onAdd: (edge: EdgeRef) => void;
  onDelete: () => void;
  /** Problems per step id; a row with any shows the preview's warning mark (D-3209). */
  counts?: ReadonlyMap<string, IssueCount>;
}): JSX.Element {
  const { definition, selected, onSelect } = props;
  const titleId = useId();
  const keysId = useId();
  const categoryOf = useContext(CategoryContext);
  const rows = useMemo(() => stepRows(definition), [definition]);
  const firstNever = rows.findIndex((r) => !r.reachable);
  // Run order counts the steps that run; a step that never runs, or a repeated id, has no place.
  const numbers = useMemo(() => {
    let n = 0;
    return rows.map((r) => (r.reachable && !r.repeated ? ++n : 0));
  }, [rows]);

  const choose = (row: StepRow, toggle: boolean): void => {
    if (!toggle) onSelect([row.id]);
    else
      onSelect(
        selected.has(row.id) ? [...selected].filter((id) => id !== row.id) : [...selected, row.id],
      );
  };
  // Rows are memoised, so they get handlers that stay the same and read the latest props.
  const onChoose = useStableHandler(choose);
  const onAdd = useStableHandler(props.onAdd);
  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>): void => {
    const target = e.target;
    if (!(target instanceof HTMLElement) || !target.hasAttribute('data-step-row')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const buttons = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-step-row]')];
    const at = buttons.indexOf(target);
    const move = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: buttons.length - 1 }[e.key];
    if (move !== undefined) {
      const next = buttons[Math.max(0, Math.min(buttons.length - 1, move))];
      next?.focus();
      // Nothing in the pane is sticky, so the nearest edge always leaves the row in view (2.4.11).
      next?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && e.shiftKey) {
      const row = rows.find((r) => String(r.index) === target.dataset['stepRow']);
      if (row !== undefined) choose(row, true);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      // An undone insert can leave a selected id that no step has any more.
      if (rows.some((r) => selected.has(r.id))) props.onDelete();
    } else if (e.key === 'Escape') {
      onSelect([]);
    } else return;
    e.preventDefault();
  };

  return (
    <section
      aria-labelledby={titleId}
      className="grid content-start gap-3 rounded-control border bg-surface px-3 pb-3 @6xl:rounded-none @6xl:border-0 @6xl:px-4"
    >
      <div className="-mx-3 flex min-h-12 items-center gap-2 border-b px-3 py-2.5 @6xl:-mx-4 @6xl:px-4">
        <h2 id={titleId} className="m-0 flex-1 text-sm font-semibold">
          Steps
        </h2>
        <span className="text-xs text-fg-muted">
          {`${String(rows.length)} ${rows.length === 1 ? 'step' : 'steps'}`}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <CategoryMark category="trigger" />
        <span>{props.trigger}</span>
        <button
          type="button"
          className={ADD}
          onClick={() => {
            props.onAdd({ trigger: true });
          }}
        >
          Add a step at the start
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">No steps yet.</p>
      ) : (
        <ul
          aria-describedby={keysId}
          className="m-0 grid list-none gap-2 p-0"
          onKeyDown={onKeyDown}
        >
          {rows.map((row, i) => (
            <StepRowItem
              key={row.index}
              row={row}
              number={numbers[i] ?? 0}
              count={props.counts?.get(row.id)}
              node={definition.nodes[row.index]}
              name={props.names[row.id]}
              selected={selected.has(row.id)}
              neverHeading={i === firstNever}
              titleId={titleId}
              typeNames={props.typeNames}
              words={props.words}
              category={categoryOf?.(row.type) ?? null}
              onChoose={onChoose}
              onAdd={onAdd}
            />
          ))}
        </ul>
      )}
      <details>
        <summary className={`${TARGET} cursor-pointer text-sm`}>Keys</summary>
        <dl id={keysId} className="m-0 mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          {KEYS.map(([key, what]) => (
            <div key={key} className="contents">
              <dt className="font-mono">{key}</dt>
              <dd className="m-0">{what}</dd>
            </div>
          ))}
        </dl>
      </details>
    </section>
  );
}

const sameWays = (a: readonly WayOutRow[], b: readonly WayOutRow[]): boolean =>
  a.length === b.length &&
  a.every((w, i) => {
    const v = b[i];
    return v !== undefined && w.port === v.port && w.label === v.label && w.target === v.target;
  });

interface RowProps {
  readonly row: StepRow;
  readonly number: number;
  readonly count: IssueCount | undefined;
  readonly node: WorkflowDefinition['nodes'][number] | undefined;
  readonly name: string | undefined;
  readonly selected: boolean;
  readonly neverHeading: boolean;
  readonly titleId: string;
  readonly typeNames: StepNames;
  readonly words: NarrateWords | undefined;
  readonly category: StepCategory | null;
  readonly onChoose: (row: StepRow, toggle: boolean) => void;
  readonly onAdd: (edge: EdgeRef) => void;
}

// An edit replaces only the node it changes, so a key press in one step's settings redraws that
// row, not all 200 (D-1902). Rows are rebuilt on every edit, so they compare by their fields.
const sameRowProps = (a: RowProps, b: RowProps): boolean =>
  a.number === b.number &&
  a.count?.fix === b.count?.fix &&
  a.count?.check === b.count?.check &&
  a.node === b.node &&
  a.name === b.name &&
  a.selected === b.selected &&
  a.neverHeading === b.neverHeading &&
  a.titleId === b.titleId &&
  a.typeNames === b.typeNames &&
  a.words === b.words &&
  a.category === b.category &&
  a.onChoose === b.onChoose &&
  a.onAdd === b.onAdd &&
  a.row.index === b.row.index &&
  a.row.id === b.row.id &&
  a.row.type === b.row.type &&
  a.row.depth === b.row.depth &&
  a.row.branch === b.row.branch &&
  a.row.reachable === b.row.reachable &&
  a.row.repeated === b.row.repeated &&
  sameWays(a.row.ways, b.row.ways);

const StepRowItem = memo(function StepRowItem(props: RowProps): JSX.Element {
  const { row, node, titleId } = props;
  const id = plainText(row.id);
  const name = props.name;
  // Built once: the pane clamps it to two lines and the title holds the whole of it.
  const said = row.repeated
    ? ''
    : `${node === undefined ? '' : stepSentence(node, props.typeNames, props.words)} ${waysText(row.ways, props.words)}.`;
  const plain = props.words !== undefined;
  const fix = props.count?.fix ?? 0;
  const check = props.count?.check ?? 0;
  const problems = [
    ...(fix > 0 ? [`${String(fix)} to fix`] : []),
    ...(check > 0 ? [`${String(check)} to check`] : []),
  ].join(', ');
  return (
    <li className={`grid gap-1 ${INDENT[Math.min(row.depth, INDENT.length - 1)] ?? ''}`}>
      {props.neverHeading && <h3 className="m-0 mt-1 text-sm">Never runs</h3>}
      {row.branch !== null && (
        <span className="text-xs font-medium text-fg-muted">{`If ${row.branch.toLowerCase()}:`}</span>
      )}
      {row.repeated ? (
        <p className="m-0 text-sm">
          <code className="font-mono">{id}</code>
          {` repeats an id another step has. Publish refuses this; delete or rename one.`}
        </p>
      ) : (
        <>
          <div className="group flex items-center gap-1">
            <button
              type="button"
              data-step-row={String(row.index)}
              aria-pressed={props.selected}
              aria-describedby={`${titleId}-${String(row.index)}`}
              className={`${TARGET} flex min-w-0 flex-1 items-center gap-2.5 rounded-control border border-transparent bg-transparent px-2 py-1.5 text-left text-sm text-fg hover:bg-hover aria-pressed:border-accent aria-pressed:bg-subtle`}
              onClick={(e: MouseEvent) => {
                props.onChoose(row, e.shiftKey);
              }}
            >
              {/*
               * The app preview's row (D-2356): tile, then the step over its category and type.
               * The category comes first in the DOM, so the row's name still reads "category id
               * type"; the grid places it on the second line.
               */}
              {/* The preview's run-order number; the row's place is already its position. */}
              <span
                aria-hidden="true"
                className="w-4 shrink-0 text-right font-mono text-2xs text-fg-muted"
              >
                {props.number > 0 ? props.number : null}
              </span>
              <CategoryTile category={props.category} />
              <span className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-1">
                <span className="row-start-2 text-xs text-fg-muted">
                  {categoryLabel(props.category)}
                </span>
                <span className="col-span-2 row-start-1 flex min-w-0 items-center gap-1.5">
                  <RowMark type={row.type} params={node?.params} />
                  {name !== undefined && name !== '' && (
                    <span className="truncate font-medium">{plainText(name)}</span>
                  )}
                  {!plain && <code className="truncate font-mono">{id}</code>}
                </span>
                {!plain && (
                  <span className="row-start-2 truncate text-xs text-fg-muted">
                    <span aria-hidden="true">· </span>
                    {plainText(row.type)}
                  </span>
                )}
              </span>
              {problems !== '' && (
                // A shape per kind as well as a colour (WCAG 1.4.1): a cross to fix, a triangle to check.
                <span title={problems} className="ml-auto inline-flex shrink-0">
                  {fix > 0 ? (
                    <CircleX aria-hidden="true" className="size-4 text-danger-text" />
                  ) : (
                    <TriangleAlert aria-hidden="true" className="size-4 text-warning-text" />
                  )}
                </span>
              )}
            </button>
            {row.ways.map((way) => (
              <button
                key={way.port}
                type="button"
                className={ROW_ADD}
                onClick={() => {
                  props.onAdd({ from: row.id, port: way.port });
                }}
              >
                <Plus aria-hidden="true" className="size-3.5" />
                {/* The name reads "Add step on No of route"; only the way out shows. */}
                {way.port === 'next' ? (
                  <span className="sr-only">{`Add step after ${id}`}</span>
                ) : (
                  <>
                    <span className="sr-only">Add step on</span> {way.label}{' '}
                    <span className="sr-only">of {id}</span>
                  </>
                )}
              </button>
            ))}
          </div>
          {/*
           * The preview's list shows names only; the sentence stays the row's description, and
           * "In plain words" below says the whole flow (D-3209).
           */}
          <p id={`${titleId}-${String(row.index)}`} className="sr-only">
            {said}
            {problems === '' ? '' : ` ${problems}.`}
          </p>
        </>
      )}
    </li>
  );
}, sameRowProps);

function RowMark(props: { type: string; params: unknown }): JSX.Element | null {
  const vendor = stepVendor(props.type, props.params);
  const files = useStepMarkFiles(props.type, vendor);
  return vendor === null ? null : <IntegrationMark name={vendor} files={files} />;
}
