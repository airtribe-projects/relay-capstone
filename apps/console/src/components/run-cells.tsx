import type { JSX } from 'react';

/* Cells of the runs list drawn as the app preview's run table (D-3200). */

/** The preview's 8-character run id: the part after `run_` people compare by (D-3200). */
export function shortRunId(id: string): string {
  return id.replace(/^run_/, '').slice(0, 8);
}

/** How far the run got: a thin bar of its succeeded steps, the count in its title. */
export function StepProgress(props: {
  total: number;
  succeeded: number;
  failed: boolean;
}): JSX.Element {
  const { total, succeeded } = props;
  const share = total === 0 ? 0 : (succeeded / total) * 100;
  return (
    <span
      className="inline-flex items-center gap-2"
      title={`${String(succeeded)} of ${String(total)} steps succeeded`}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 100 4"
        preserveAspectRatio="none"
        className="h-1.5 w-20 shrink-0"
      >
        <rect x="0" y="0" width="100" height="4" className="fill-subtle" />
        <rect
          x="0"
          y="0"
          width={share}
          height="4"
          className={props.failed ? 'fill-danger-solid' : 'fill-fg'}
        />
      </svg>
      {/* The bar's length is the cue, as in the preview; the count is for screen readers. */}
      <span className="visually-hidden">{`${String(succeeded)} of ${String(total)} steps succeeded`}</span>
    </span>
  );
}
