import { Popover } from '@base-ui/react/popover';
import { useRef, useState, type JSX } from 'react';
import {
  ID_PREFIX,
  runFilterSearch,
  TIME_RANGES,
  toRunSort,
  toTimeRange,
  type RunFilter,
  type TimeRange,
} from '../app/run-filter.js';
import { stringifySearch } from '../app/search.js';
import type { SavedView } from '../hooks/use-saved-views.js';
import { Button, buttonClass } from './button.js';
import { POPOVER } from './card.js';
import { FIELD_CODE, FIELD_INPUT, FILTER_LABEL } from './field.js';
import { FormDialog } from './form-dialog.js';
import { ArrowDown, Funnel, ICON, TriangleAlert } from './icons.js';
import { heldTarget, keepFocus, type Held } from './runs-rail.js';

/** The preview's range switch: the three windows people pick most, the rest stay under Created. */
const SEGMENTS = ['1h', '24h', '7d'] as const satisfies readonly TimeRange[];
const SEGMENT_KEYS: ReadonlySet<TimeRange> = new Set(SEGMENTS);

/** The window as the preview's segmented `1h / 24h / 7d` in the page head (D-3200). */
export function RangeSegments(props: {
  range: TimeRange | null;
  onRange: (range: TimeRange) => void;
}): JSX.Element {
  return (
    <div
      role="group"
      aria-label="Range"
      className="inline-flex shrink-0 overflow-hidden rounded-control border border-border-strong"
    >
      {SEGMENTS.map((key, i) => {
        const on = props.range === key;
        return (
          <button
            key={key}
            type="button"
            aria-pressed={on}
            className={`h-7.5 border-0 px-2.5 font-mono text-xs ${i > 0 ? 'border-l border-border' : ''} ${
              on ? 'bg-primary text-on-primary' : 'bg-transparent text-fg-muted hover:bg-hover'
            }`}
            onClick={() => {
              if (!on) props.onRange(key);
            }}
          >
            {key}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The preview's "Save view" in the page head: names the current filters as a saved view. Off
 * until something is filtered, since an unfiltered list is the page itself.
 */
export function SaveViewButton(props: {
  query: string;
  onSave: (view: SavedView) => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const empty = props.query === '';
  return (
    <>
      <Button
        variant="secondary"
        className="gap-1.5"
        // Focusable while off, so keyboard and screen reader users hear why.
        aria-disabled={empty}
        aria-describedby={empty ? 'save-view-off' : undefined}
        onClick={() => {
          if (empty) return;
          setName('');
          setOpen(true);
        }}
      >
        <Funnel {...ICON} />
        Save view
      </Button>
      {empty && (
        <span id="save-view-off" className="visually-hidden">
          Filter the list first.
        </span>
      )}
      <FormDialog
        open={open}
        title="Save this view"
        description="The filters are kept as a link under Saved views, in this browser."
        submit="Save view"
        submitDisabled={name.trim() === ''}
        submitHint="Name the view first."
        returnFocus
        onCancel={() => {
          setOpen(false);
        }}
        onSubmit={() => {
          if (name.trim() === '') return;
          props.onSave({ name: name.trim(), query: props.query });
          setOpen(false);
        }}
      >
        <label className="grid gap-1 text-sm">
          View name
          <input
            className={FIELD_INPUT}
            value={name}
            maxLength={40}
            onChange={(e) => {
              setName(e.currentTarget.value);
            }}
          />
        </label>
      </FormDialog>
    </>
  );
}

/** A quick view above the list: each sets the status and slow filters (D-2360). */
export interface RunPreset {
  key: string;
  label: string;
  status: readonly RunFilter['status'][number][];
  slow: boolean;
}

function presetMatches(filter: RunFilter, preset: RunPreset): boolean {
  return (
    filter.slow === preset.slow &&
    filter.status.length === preset.status.length &&
    preset.status.every((s) => filter.status.includes(s))
  );
}

/** Failed runs in a window, where the list groups their errors above it (D-2275). */
export function failuresHref(filter: RunFilter): string {
  const failed: RunFilter = {
    ...filter,
    status: ['failed'],
    trigger: null,
    idPrefix: null,
    retrying: false,
    slow: false,
    range: filter.range ?? '24h',
  };
  return `#/runs${stringifySearch({ ...runFilterSearch(failed) })}`;
}

/** The preview's view tabs, then its "Failures grouped by error" link when grouping is on. */
export function RunViews(props: {
  presets: readonly RunPreset[];
  filter: RunFilter;
  onChange: (filter: RunFilter) => void;
  grouping: boolean;
}): JSX.Element {
  const { filter, onChange } = props;
  return (
    <div role="group" aria-label="Views" className="flex flex-wrap items-center gap-1.5">
      {props.presets.map((preset) => {
        const on = presetMatches(filter, preset);
        return (
          <button
            key={preset.key}
            type="button"
            aria-pressed={on}
            className={`h-6.5 rounded-control border px-2.5 text-xs ${on ? 'border-accent bg-accent-subtle text-accent-text' : 'border-border bg-surface text-fg-muted hover:text-fg'}`}
            onClick={() => {
              onChange({
                ...filter,
                // Views are exclusive: Failed after the slow view drops the slow flag.
                status: [...preset.status],
                slow: preset.slow,
                // The duration filter has no index of its own, so it always gets a window.
                range: preset.slow && filter.range === null ? '24h' : filter.range,
              });
            }}
          >
            {preset.label}
          </button>
        );
      })}
      {props.grouping && (
        <a href={failuresHref(filter)} className={buttonClass('ghost', 'gap-1.5 px-2 text-xs')}>
          <TriangleAlert {...ICON} />
          Failures grouped by error
        </a>
      )}
    </div>
  );
}

/** A typed id with no prefix is the short id the table shows, so the search adds `run_`. */
export function toIdPrefix(text: string): string {
  return text.startsWith('run_') ? text : `run_${text}`;
}

/** The box shows the short id the table shows; the prefix is added again on search. */
export function fromIdPrefix(idPrefix: string | null): string {
  return (idPrefix ?? '').replace(/^run_/, '');
}

/**
 * The preview's one id search in the list's head: Enter searches. A short id from the table
 * ("c21f09aa") finds its run, since the prefix is added for it.
 */
export function RunSearch(props: {
  initial: string;
  onSearch: (idPrefix: string | null) => void;
}): JSX.Element {
  const [q, setQ] = useState(props.initial);
  // Checked as sent, prefix included, so the api's 64-character limit holds too.
  const invalid = q !== '' && !ID_PREFIX.test(toIdPrefix(q));
  return (
    <form
      role="search"
      aria-label="Find runs"
      className="order-first grid min-w-0 flex-[999_1_12rem] gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (invalid) return;
        props.onSearch(q === '' ? null : toIdPrefix(q));
      }}
    >
      <label className="visually-hidden" htmlFor="run-q">
        Find a run by id
      </label>
      <input
        id="run-q"
        className={`${FIELD_CODE} h-8 w-full max-w-75 border-border-strong bg-surface`}
        placeholder="Run id, e.g. c21f09aa"
        value={q}
        maxLength={64}
        spellCheck={false}
        enterKeyHint="search"
        aria-invalid={invalid}
        aria-describedby={invalid ? 'run-q-error' : undefined}
        onChange={(e) => {
          setQ(e.currentTarget.value);
        }}
      />
      {invalid && (
        <p id="run-q-error" className="m-0 text-sm text-danger-text">
          Use letters, digits, _ or - only.
        </p>
      )}
    </form>
  );
}

// Each select sizes to its chosen option; the label's grid would otherwise stretch it to the widest.
const MENU_SELECT =
  'justify-self-start font-sans text-sm normal-case tracking-normal text-fg field-sizing-content';

/** Created and Sort behind one small "Sort" menu in the list's head (keep, restyle; D-3201). */
export function SortMenu(props: {
  filter: RunFilter;
  onChange: (filter: RunFilter) => void;
  held: Held;
}): JSX.Element {
  const { filter, onChange, held } = props;
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const on = filter.sort !== 'newest' || (filter.range !== null && !SEGMENT_KEYS.has(filter.range));
  return (
    // Held by the route: a new window remounts the list, and the menu stays open on Created.
    <Popover.Root
      open={held.value.open === 'sort'}
      onOpenChange={(open) => {
        held.set({ open: open ? 'sort' : null, focus: null });
      }}
    >
      <Popover.Trigger ref={trigger} className={buttonClass('ghost', 'gap-1.5 px-2 text-xs')}>
        <ArrowDown {...ICON} />
        Sort
        {/* Spoken only: the name keeps its visible word first (WCAG 2.5.3). */}
        {on && <span className="visually-hidden">, changed</span>}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={4} className="z-20">
          <Popover.Popup
            ref={popup}
            className={`grid gap-3 ${POPOVER}`}
            initialFocus={() => heldTarget(popup.current, held.value.focus)}
            finalFocus={trigger}
            onFocus={keepFocus(held, 'sort')}
          >
            <Popover.Title className="m-0 text-sm font-semibold">Sort and window</Popover.Title>
            <label className={FILTER_LABEL}>
              Created
              <select
                className={MENU_SELECT}
                data-keep="created"
                value={filter.range ?? ''}
                onChange={(e) => {
                  onChange({ ...filter, range: toTimeRange(e.currentTarget.value) });
                }}
              >
                <option value="">Any time</option>
                {Object.entries(TIME_RANGES).map(([key, r]) => (
                  <option key={key} value={key}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
            <label className={FILTER_LABEL}>
              Sort
              <select
                className={MENU_SELECT}
                data-keep="sort"
                value={filter.sort}
                onChange={(e) => {
                  onChange({ ...filter, sort: toRunSort(e.currentTarget.value) });
                }}
              >
                <option value="newest">Newest first</option>
                <option value="longest">Longest first (loaded runs)</option>
              </select>
            </label>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
