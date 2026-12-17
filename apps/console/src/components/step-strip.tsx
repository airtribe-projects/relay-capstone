import type { JSX } from 'react';

/** Where a stepped flow is, as numbered tabs whose underline fills as each step opens (D-2386, D-2488); a list, since steps are discrete. */
export function StepStrip({
  label,
  steps,
  at,
}: {
  label: string;
  steps: readonly string[];
  at: number;
}): JSX.Element {
  return (
    <ol
      aria-label={label}
      className="m-0 grid list-none grid-cols-2 border-b border-border p-0 sm:grid-cols-4"
    >
      {steps.map((name, index) => (
        <li
          key={name}
          aria-current={index === at ? 'step' : undefined}
          data-done={index < at ? '' : undefined}
          className={`relative px-3 pt-2.5 pb-3 text-xs ${index === at ? 'font-medium text-fg' : 'text-fg-muted'}`}
        >
          <span className="sr-only">Step </span>
          <span className="font-mono">{index + 1}</span>
          <span className="sr-only"> of {steps.length}:</span> {name}
          {index <= at && (
            <span
              aria-hidden="true"
              className={`absolute inset-x-0 bottom-0 h-0.5 ${index === at ? 'step-fill bg-accent' : 'bg-accent/40'}`}
            />
          )}
        </li>
      ))}
    </ol>
  );
}
