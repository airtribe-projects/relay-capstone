import type { JSX } from 'react';

const ITEMS = [
  ['chart-succeeded', 'Succeeded'],
  ['chart-failed', 'Failed'],
  ['chart-waiting', 'Needs approval'],
  ['chart-other', 'Other runs'],
] as const;

/**
 * The runs chart's legend for its panel head, as in the app preview (D-3197): a solid 8 px
 * swatch per series in the muted small type. Outside the lazy chart chunk, so the head is
 * whole before the chart loads.
 */
export function RunsLegend(): JSX.Element {
  return (
    <ul
      data-legend=""
      className="m-0 flex list-none flex-wrap gap-x-3.5 gap-y-1 p-0 text-xs text-fg-muted"
    >
      {ITEMS.map(([swatch, name]) => (
        <li key={name} className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className={`inline-block size-2 rounded-control ${swatch}`} />
          {name}
        </li>
      ))}
    </ul>
  );
}
