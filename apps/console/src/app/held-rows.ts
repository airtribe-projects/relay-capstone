import { useState } from 'react';

interface Row {
  run_id: string;
}

/**
 * ADR-0005 rule 4 for a polled list (REQ-352): rows already on screen keep their order, rows
 * that arrive on the polled page wait to be shown, and rows from Load more join at the end.
 */
export function holdRows<R extends Row>(
  rows: readonly R[],
  held: readonly string[] | null,
  polled: ReadonlySet<string>,
): { visible: R[]; fresh: number } {
  if (held === null) return { visible: [...rows], fresh: 0 };
  const byId = new Map(rows.map((row) => [row.run_id, row]));
  const heldIds = new Set(held);
  const visible: R[] = [];
  for (const id of held) {
    const row = byId.get(id);
    if (row !== undefined) visible.push(row);
  }
  let fresh = 0;
  for (const row of rows) {
    if (heldIds.has(row.run_id)) continue;
    if (polled.has(row.run_id)) fresh += 1;
    else visible.push(row);
  }
  return { visible, fresh };
}

interface Hold {
  readonly mode: string;
  readonly ids: readonly string[];
  /** Rows first seen on the polled page, waiting behind the pill until reveal. */
  readonly waiting: ReadonlySet<string>;
  /** Rows first seen past it (Load more), shown at the end. */
  readonly loaded: ReadonlySet<string>;
}

/**
 * `holdRows` with its held order; a new `mode` (the sort) starts the hold again. A row keeps
 * the way it first came in, so a later poll that pushes it off the first page, or pulls a
 * loaded row onto it, doesn't show or hide it.
 */
export function useHeldRows<R extends Row>(
  rows: readonly R[],
  polled: readonly R[] | undefined,
  mode: string,
): { visible: R[]; fresh: number; reveal: () => void } {
  const [held, setHeld] = useState<Hold | null>(null);
  const holdAll = (): Hold => ({
    mode,
    ids: rows.map((r) => r.run_id),
    waiting: new Set(),
    loaded: new Set(),
  });
  let current = held?.mode === mode ? held : null;
  // The first rows set the order; adjusting state while rendering skips a frame of wrong order.
  if (current === null && rows.length > 0) setHeld(holdAll());
  if (current !== null) {
    const { waiting, loaded } = current;
    const known = new Set(current.ids);
    const onPoll = new Set((polled ?? []).map((r) => r.run_id));
    const unseen = rows
      .map((r) => r.run_id)
      .filter((id) => !known.has(id) && !waiting.has(id) && !loaded.has(id));
    if (unseen.length > 0) {
      current = {
        ...current,
        waiting: new Set([...waiting, ...unseen.filter((id) => onPoll.has(id))]),
        loaded: new Set([...loaded, ...unseen.filter((id) => !onPoll.has(id))]),
      };
      setHeld(current);
    }
  }
  const { visible, fresh } = holdRows(rows, current?.ids ?? null, current?.waiting ?? new Set());
  return {
    visible,
    fresh,
    reveal: () => {
      setHeld(holdAll());
    },
  };
}
