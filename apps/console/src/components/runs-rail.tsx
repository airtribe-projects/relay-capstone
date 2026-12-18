import { Dialog } from '@base-ui/react/dialog';
import { useRef, type FocusEvent, type JSX, type ReactNode } from 'react';
import {
  isFiltered,
  RUN_STATUS_FILTERS,
  RUN_TRIGGER_FILTERS,
  TIME_RANGES,
  type RunFilter,
} from '../app/run-filter.js';
import { statusLabel } from '../copy/copy.js';
import type { SavedView } from '../hooks/use-saved-views.js';
import { Button, buttonClass } from './button.js';
import { DIALOG_BACKDROP, SHEET_POPUP } from './dialog-frame.js';
import { FacetGroup } from './facet-group.js';
import { SavedViews } from './saved-views.js';
import { STATUS_SWATCH } from './status-chip.js';

/**
 * Which overlay of the runs list is open and which control in it had focus. A filter change
 * remounts the list, so the route keeps this and the overlay reopens where the person was.
 */
export interface HeldOverlay {
  open: 'sheet' | 'sort' | null;
  focus: string | null;
}
export interface Held {
  value: HeldOverlay;
  set: (next: HeldOverlay) => void;
}

/** The `data-keep` key of the control that took focus, so it can take it again after a remount. */
export function keepFocus(held: Held, open: 'sheet' | 'sort') {
  return (e: FocusEvent<HTMLElement>): void => {
    const key = e.target.closest('[data-keep]')?.getAttribute('data-keep') ?? null;
    if (key !== held.value.focus || held.value.open !== open) held.set({ open, focus: key });
  };
}

/** The control a remounted overlay focuses first: the one last used, else the default. */
export function heldTarget(root: HTMLElement | null, focus: string | null): HTMLElement | true {
  if (root === null || focus === null) return true;
  const found = root.querySelector(`[data-keep=${JSON.stringify(focus)}]`);
  // "Any status" disables itself once ticked, and focus can't land on a disabled control.
  return found instanceof HTMLElement && !found.matches(':disabled') ? found : true;
}

/** The rail's facets, its counts line and the saved views, as the app preview's Runs rail. */
export function RunsFacets(props: {
  /** `column` stacks every facet, as the preview's rail, inside the phone's sheet. */
  layout?: 'side' | 'column';
  filter: RunFilter;
  onChange: (filter: RunFilter) => void;
  production: boolean;
  byStatus: Partial<Record<string, number>> | undefined;
  byTrigger: Partial<Record<string, number>> | undefined;
  countsError: boolean;
  /** The filters as a URL query, for Saved views. */
  query: string;
  views: {
    views: readonly SavedView[];
    save: (view: SavedView) => void;
    remove: (name: string) => void;
    move: (name: string, index: number) => void;
  };
}): JSX.Element {
  const { filter, onChange, byStatus, byTrigger } = props;
  const layout = props.layout ?? 'side';
  return (
    <>
      <FacetGroup
        layout={layout}
        legend="Status"
        anyLabel="Any status"
        // The words the table's chips use (REQ-307), each with its chip's colour square.
        options={RUN_STATUS_FILTERS.map((s) => ({
          value: s,
          label: statusLabel(s),
          count: byStatus?.[s],
          swatch: STATUS_SWATCH[s],
        }))}
        selected={filter.status}
        onChange={(status) => {
          onChange({ ...filter, status });
        }}
      />
      <FacetGroup
        layout={layout}
        legend="Trigger"
        single
        anyLabel="Any"
        options={RUN_TRIGGER_FILTERS.map((t) => ({ value: t, label: t, count: byTrigger?.[t] }))}
        selected={filter.trigger === null ? [] : [filter.trigger]}
        onChange={([trigger]) => {
          onChange({ ...filter, trigger: trigger ?? null });
        }}
      />
      {props.production && (
        <FacetGroup
          layout={layout}
          legend="Retries"
          options={[{ value: 'retrying', label: 'Has a step retrying' }]}
          selected={filter.retrying ? ['retrying'] : []}
          onChange={(picked) => {
            onChange({ ...filter, retrying: picked.includes('retrying') });
          }}
        />
      )}
      {filter.range === null ? (
        // Counts need a range; one press picks the last day instead of a hint alone.
        <p className="m-0 grid justify-items-start gap-1 text-xs text-fg-muted @5xl:px-2">
          Counts need a time range.
          <Button
            variant="ghost"
            className="-ml-2 px-2 text-xs"
            onClick={() => {
              onChange({ ...filter, range: '24h' });
            }}
          >
            Count the last 24 hours
          </Button>
        </p>
      ) : (
        <p className="m-0 text-xs text-fg-muted @5xl:px-2">
          {filter.workflowId !== null
            ? 'Counts cover every workflow, so they are left out here.'
            : props.countsError
              ? 'Counts are unavailable right now.'
              : `Counts: every run created in the ${TIME_RANGES[filter.range].label.toLowerCase()}. Scheduled runs have no count yet.`}
        </p>
      )}
      <SavedViews
        views={props.views.views}
        current={isFiltered(filter) ? props.query : ''}
        hrefOf={(query) => `#/runs${query}`}
        onSave={props.views.save}
        onRemove={props.views.remove}
        onMove={props.views.move}
      />
    </>
  );
}

/**
 * On a phone the facets open in a sheet from a Filters button that counts what is on (RL6,
 * D-3202), as the preview's phone layout takes the rail out of the page.
 */
export function FiltersSheet(props: { held: Held; on: number; children: ReactNode }): JSX.Element {
  const { held } = props;
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Dialog.Root
      open={held.value.open === 'sheet'}
      onOpenChange={(open) => {
        held.set({ open: open ? 'sheet' : null, focus: null });
      }}
    >
      <Dialog.Trigger
        ref={trigger}
        className={buttonClass('secondary', 'justify-self-start @2xl:hidden')}
      >
        <span>Filters</span>
        {props.on > 0 && (
          <span className="font-mono text-xs text-fg-muted tabular-nums">
            <span className="sr-only">,</span> {`${String(props.on)} on`}
          </span>
        )}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className={DIALOG_BACKDROP} />
        <Dialog.Popup
          ref={popup}
          className={SHEET_POPUP}
          initialFocus={() => heldTarget(popup.current, held.value.focus)}
          finalFocus={trigger}
          onFocus={keepFocus(held, 'sheet')}
        >
          <Dialog.Title className="m-0 text-base">Filters</Dialog.Title>
          <div className="grid content-start gap-4">{props.children}</div>
          <Dialog.Close className={buttonClass('primary', 'justify-self-start')}>
            Show runs
          </Dialog.Close>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
