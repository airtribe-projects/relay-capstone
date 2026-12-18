import {
  useEffect,
  useId,
  useRef,
  useState,
  type AnimationEvent,
  type JSX,
  type KeyboardEvent,
} from 'react';
import { prefersReducedMotion } from '../motion/reduced.js';
import { niceMax, type Bucket, type Column } from '../app/overview-range.js';
import { plural } from '../app/format.js';
import { buttonClass } from '../components/button.js';

const HOUR = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
});
const DAY = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const DAY_HOUR = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
});

/** The bucket's name in tooltips and the table: "Dec 1, 14:00" or "Dec 1". */
function bucketName(start: number, bucket: Bucket): string {
  return bucket === 'hour' ? DAY_HOUR.format(start) : DAY.format(start);
}

/** The short x-axis label under a column. */
function tickLabel(start: number, bucket: Bucket): string {
  return bucket === 'hour' ? HOUR.format(start) : DAY.format(start);
}

/** Every how many columns the axis is labelled, so labels never collide. */
function tickEvery(count: number): number {
  if (count <= 7) return 1;
  if (count <= 24) return 6;
  return 5;
}

const OTHER_STATUSES = [
  ['succeeded', 'succeeded'],
  ['cancelled', 'cancelled'],
  ['running', 'running'],
  ['queued', 'queued'],
  ['waiting_approval', 'waiting for approval'],
] as const;

/** One column in words, the same for the tooltip and the screen reader. */
function describe(column: Column, bucket: Bucket): string {
  const parts = [plural(column.total, 'run', 'runs'), `${String(column.by_status.failed)} failed`];
  for (const [key, label] of OTHER_STATUSES) {
    if (column.by_status[key] > 0) parts.push(`${String(column.by_status[key])} ${label}`);
  }
  return `${bucketName(column.start, bucket)} UTC: ${parts.join(', ')}`;
}

/** Units of the bars' viewBox: each column is 10 wide and the plot 100 tall. */
const COLUMN = 10;
const BAR = 6;
const PLOT = 100;
/** The gap between the two segments, about 2 px at the plot's height. */
const GAP = 1;
/** A segment that holds runs never draws thinner than this. */
const MIN_SEGMENT = 1;
/** An empty bucket's baseline tick, about 1 px: an hour with no runs reads as zero, not missing. */
const EMPTY_TICK = 0.6;

/** The column with the most failed runs (the earliest on a tie), or null when none failed. */
function peakFailure(columns: readonly Column[]): number | null {
  let peak: number | null = null;
  columns.forEach((c, i) => {
    if (
      c.by_status.failed > 0 &&
      (peak === null || c.by_status.failed > (columns[peak]?.by_status.failed ?? 0))
    )
      peak = i;
  });
  return peak;
}

/**
 * The bars, as one SVG stretched over the plot: attributes rather than inline styles, which the
 * console's CSP forbids (REQ-083). Failed sits on the baseline, filled with the hatch; other
 * runs sit above it after a gap.
 */
/**
 * A bar's stack from the baseline up, in the app preview's order (D-3197, superseding D-2286):
 * succeeded, every other run, waiting for approval, then failed on top, where the eye lands
 * first. Segments with no runs are left out.
 */
const SERIES = ['succeeded', 'other', 'waiting', 'failed'] as const;
type Series = (typeof SERIES)[number];

function segments(c: Column): { series: Series; count: number }[] {
  const waiting = c.by_status.waiting_approval;
  const counts: Record<Series, number> = {
    failed: c.by_status.failed,
    waiting,
    succeeded: c.by_status.succeeded,
    other: c.total - c.by_status.failed - waiting - c.by_status.succeeded,
  };
  return SERIES.filter((series) => counts[series] > 0).map((series) => ({
    series,
    count: counts[series],
  }));
}

/**
 * Each segment's height and the gap between them, all inside the bar's scaled height, so a
 * bucket split over many series never draws taller than a bigger one-series bucket.
 */
function stack(
  parts: readonly { count: number }[],
  total: number,
  height: number,
): { heights: number[]; gap: number } {
  const n = parts.length;
  const below = parts.slice(0, -1).map((p) => Math.max((p.count / total) * height, MIN_SEGMENT));
  const used = below.reduce((sum, h) => sum + h, 0) + (n - 1) * GAP;
  // Every segment but the top one is its share of the bar; the top one takes what is left.
  if (used + MIN_SEGMENT <= height) return { heights: [...below, height - used], gap: GAP };
  // Too short for the usual gaps and minimum: the gaps shrink first, then the minimum.
  const least = Math.min(MIN_SEGMENT, height / n);
  const gap = n > 1 ? Math.min(GAP, (height - n * least) / (n - 1)) : 0;
  const spare = height - (n - 1) * gap - n * least;
  return { heights: parts.map((p) => least + (spare * p.count) / total), gap };
}

function Bars(props: { columns: readonly Column[]; max: number }): JSX.Element {
  const { columns, max } = props;
  // React's ids hold characters a url(#…) reference can't, so keep only the safe ones.
  const hatch = `hatch-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
      viewBox={`0 0 ${String(columns.length * COLUMN)} ${String(PLOT)}`}
      preserveAspectRatio="none"
    >
      <defs>
        <pattern
          id={hatch}
          patternUnits="userSpaceOnUse"
          width="4"
          height="4"
          patternTransform="rotate(45)"
        >
          {/* A gap a quarter of the tile wide, centred so the tile's edge never clips it. */}
          <rect className="chart-failed-ink" width="4" height="4" />
          <line className="chart-hatch-gap" x1="2" y1="0" x2="2" y2="4" strokeWidth="1.25" />
        </pattern>
      </defs>
      {columns.map((c, i) => {
        const x = i * COLUMN + (COLUMN - BAR) / 2;
        if (c.total === 0)
          return (
            <rect
              key={c.start}
              data-series="empty"
              className="chart-empty"
              x={x}
              y={PLOT - EMPTY_TICK}
              width={BAR}
              height={EMPTY_TICK}
            />
          );
        const height = Math.max((c.total / max) * PLOT, MIN_SEGMENT);
        const parts = segments(c);
        const { heights, gap } = stack(parts, c.total, height);
        let y = PLOT;
        return (
          <g key={c.start}>
            {parts.map((part, at) => {
              const h = heights[at] ?? 0;
              y -= h;
              const rect = (
                <rect
                  key={part.series}
                  data-series={part.series}
                  x={x}
                  y={y}
                  width={BAR}
                  height={h}
                  {...(part.series === 'failed'
                    ? { fill: `url(#${hatch})` }
                    : { className: `chart-${part.series}` })}
                />
              );
              y -= gap;
              return rect;
            })}
          </g>
        );
      })}
    </svg>
  );
}

/**
 * Runs created per bucket, as stacked columns (REQ-248, D-412): failed at the baseline,
 * hatched, and every other run above it. Drawn with SVG and HTML rather than a chart library,
 * so it adds no dependency (uPlot was the plan's pick) and scales with its container. Each column is one stop in a roving
 * tab order: arrow keys, Home and End move between them, and the focused or hovered column
 * shows its numbers above the plot; Escape hides them. The same numbers are in a table below it.
 */
export function RunsChart(props: {
  columns: readonly Column[];
  bucket: Bucket;
  /** Says what the chart covers, e.g. "Runs created in the last 24 hours, per hour". */
  label: string;
  /** How it arrives (REQ-357): bars grow on the page's first reveal, a new range fades in. */
  entrance?: 'grow' | 'fade';
}): JSX.Element {
  const { columns, bucket, label, entrance } = props;
  // The entrance class goes once it has played, so a bar a later poll adds just appears. Motion
  // cut, or no bar to grow, means nothing would play, so it never goes on.
  const skipped = (): boolean =>
    prefersReducedMotion() || (entrance === 'grow' && columns.every((c) => c.total === 0));
  const [entered, setEntered] = useState(skipped);
  // A new entrance plays on its own terms, never on the last one's end (#1345).
  const [enteredFor, setEnteredFor] = useState(entrance);
  if (enteredFor !== entrance) {
    setEnteredFor(entrance);
    setEntered(skipped());
  }
  // The animation's own end, not a timer, so a late frame never cuts the last step (#723).
  const ended = (e: AnimationEvent<HTMLElement>): void => {
    if (e.animationName === `chart-${entrance ?? ''}`) setEntered(true);
  };
  // A cut-short entrance (Motion set to Reduced, the chart hidden) fires animationcancel, not
  // animationend, and React has no handler for it; left on, the class would replay later (#1345).
  const figureRef = useRef<HTMLElement>(null);
  const playing = entrance !== undefined && !entered;
  useEffect(() => {
    const at = figureRef.current;
    if (!playing || at === null) return;
    const cancelled = (e: Event): void => {
      const name: unknown = Reflect.get(e, 'animationName');
      if (name === `chart-${entrance}`) setEntered(true);
    };
    at.addEventListener('animationcancel', cancelled);
    return () => {
      at.removeEventListener('animationcancel', cancelled);
    };
  }, [playing, entrance]);
  // Kept as bucket starts, not indexes, so a refresh that drops the oldest bucket moves nothing.
  const [activeStart, setActiveStart] = useState<number | null>(null);
  const [shownStart, setShownStart] = useState<number | null>(null);
  const max = niceMax(Math.max(0, ...columns.map((c) => c.total)));
  const every = tickEvery(columns.length);
  // A tab stop whose bucket left the range moves to the next bucket still in it, else the last.
  const after = activeStart === null ? -1 : columns.findIndex((c) => c.start >= activeStart);
  const current = after === -1 ? columns.length - 1 : after;
  const shownAt = shownStart === null ? -1 : columns.findIndex((c) => c.start === shownStart);
  const shown = shownAt === -1 ? null : shownAt;
  const setActive = (index: number): void => {
    setActiveStart(columns[index]?.start ?? null);
  };
  const setShown = (index: number | null): void => {
    setShownStart(index === null ? null : (columns[index]?.start ?? null));
  };

  const move = (e: KeyboardEvent<HTMLElement>, index: number): void => {
    // Escape hides the numbers without moving focus (WCAG 1.4.13).
    if (e.key === 'Escape') {
      setShown(null);
      return;
    }
    const next =
      e.key === 'ArrowRight'
        ? Math.min(index + 1, columns.length - 1)
        : e.key === 'ArrowLeft'
          ? Math.max(index - 1, 0)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? columns.length - 1
              : null;
    if (next === null) return;
    e.preventDefault();
    setActive(next);
    setShown(next);
    const list = e.currentTarget.parentElement;
    const target = list?.children.item(next);
    if (target instanceof HTMLElement) target.focus();
  };

  const half = max / 2;
  const peak = peakFailure(columns);
  const peakColumn = peak === null ? undefined : columns[peak];
  return (
    <figure
      ref={figureRef}
      className={`m-0 grid gap-2${playing ? ` chart-enter-${entrance}` : ''}`}
      onAnimationEnd={ended}
    >
      {/* The panel's head shows the title and legend; the caption says them to screen readers. */}
      <figcaption className="visually-hidden">
        {label}.
        {peakColumn !== undefined && (
          <span data-peak-summary="">
            {' '}
            Most failures: {peakColumn.by_status.failed} at {bucketName(peakColumn.start, bucket)}{' '}
            UTC
          </span>
        )}
      </figcaption>
      {/*
       * The hovered or focused column's numbers, in a line above the plot so they never cover
       * a bar (WCAG 1.4.13). Screen readers get the same words from the column itself.
       */}
      <p aria-hidden="true" data-tooltip="" className="m-0 min-h-5 text-sm tabular-nums">
        {shown !== null && columns[shown] !== undefined ? (
          describe(columns[shown], bucket)
        ) : (
          <span className="text-fg-muted">Point at or focus a column for its numbers.</span>
        )}
      </p>
      {/* Room above the plot for the peak's mark, so it never sits on the numbers line. */}
      <div className="grid grid-cols-[auto_1fr] gap-x-2 pt-5">
        {/* The y-axis: top, middle when it's a whole number, and zero. */}
        <div
          aria-hidden="true"
          className="flex h-48 flex-col justify-between text-right text-xs text-fg-muted tabular-nums"
        >
          <span className="-translate-y-1/2">{max}</span>
          <span>{Number.isInteger(half) ? half : ''}</span>
          <span className="translate-y-1/2">0</span>
        </div>
        <div className="relative h-48 border-b border-border-strong">
          <div aria-hidden="true" className="absolute inset-x-0 top-0 border-t border-border" />
          <div aria-hidden="true" className="absolute inset-x-0 top-1/2 border-t border-border" />
          {/* The hit targets: a full-height column each, under the bars, so hover tints behind them. */}
          <ol
            aria-label={label}
            className="absolute inset-0 m-0 flex list-none p-0"
            onMouseLeave={() => {
              setShown(null);
            }}
          >
            {columns.map((c, i) => (
              <li
                key={c.start}
                tabIndex={i === current ? 0 : -1}
                className="min-w-0 flex-1 rounded-control hover:bg-subtle focus-visible:bg-subtle"
                onMouseEnter={() => {
                  setShown(i);
                }}
                onFocus={() => {
                  setActive(i);
                  setShown(i);
                }}
                onBlur={() => {
                  setShown(null);
                }}
                onKeyDown={(e) => {
                  move(e, i);
                }}
              >
                <span className="visually-hidden">{describe(c, bucket)}</span>
              </li>
            ))}
          </ol>
          <Bars columns={columns} max={max} />
          {/* The peak's mark sits at the top of its column, so it never covers a bar; the caption says it in words. */}
          {peak !== null && (
            <div aria-hidden="true" className="pointer-events-none absolute inset-0 flex">
              {columns.map((c, i) => (
                <span key={c.start} className="relative min-w-0 flex-1">
                  {i === peak && (
                    // The preview's annotation: a short tick above the column and the words beside
                    // it, turned to the left in the chart's last third so it stays inside.
                    <span
                      data-peak=""
                      className={`absolute top-0 -translate-y-full border-danger-solid pb-0.5 text-xs font-medium whitespace-nowrap text-danger-text tabular-nums ${
                        i > (columns.length * 2) / 3
                          ? 'right-1/2 border-r pr-1.5'
                          : 'left-1/2 border-l pl-1.5'
                      }`}
                    >
                      {plural(c.by_status.failed, 'failure', 'failures')} at{' '}
                      {tickLabel(c.start, bucket)}
                    </span>
                  )}
                </span>
              ))}
            </div>
          )}
        </div>
        <span />
        <div aria-hidden="true" className="flex gap-0.5 text-xs text-fg-muted">
          {columns.map((c, i) => (
            <span key={c.start} className="min-w-0 flex-1 overflow-visible whitespace-nowrap">
              {i % every === 0 ? tickLabel(c.start, bucket) : ''}
            </span>
          ))}
        </div>
      </div>
      <p className="m-0 text-xs text-fg-muted">Times in UTC.</p>
      <details>
        {/* The console's own table toggle, kept and set as a ghost button (D-3197). */}
        <summary className={buttonClass('ghost', 'w-fit text-sm')}>
          Show the numbers as a table
        </summary>
        <div className="table-scroll" role="region" aria-label="Run counts" tabIndex={0}>
          <table className="mt-2">
            <caption className="visually-hidden">{label}, times in UTC</caption>
            <thead>
              <tr>
                <th scope="col">{bucket === 'hour' ? 'Hour' : 'Day'}</th>
                <th scope="col">Runs</th>
                <th scope="col">Failed</th>
                {OTHER_STATUSES.map(([key, name]) => (
                  <th key={key} scope="col">
                    {name[0]?.toUpperCase()}
                    {name.slice(1)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {columns.map((c) => (
                <tr key={c.start}>
                  <th scope="row" className="font-normal">
                    {bucketName(c.start, bucket)}
                  </th>
                  <td className="tabular-nums">{c.total}</td>
                  <td className="tabular-nums">{c.by_status.failed}</td>
                  {OTHER_STATUSES.map(([key]) => (
                    <td key={key} className="tabular-nums">
                      {c.by_status[key]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
