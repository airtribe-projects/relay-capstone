import type { FeatureFlagMetadata, FlagsResponse } from '@relay/contract/feature-flags';
import type { JSX } from 'react';

// The flag column, then the four facts; the header row uses the same split.
const FLAG_ROW = 'md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]';
// Shown above each fact on a narrow screen; the header row names them on a wide one.
const FACT_NAME = 'label-caps text-fg-subtle md:sr-only';

const FLAG_SOURCES = { env: 'Environment variable', default: 'Profile default' } as const;

function flagValue(value: boolean): string {
  return value ? 'On' : 'Off';
}

export function FeaturesPage({
  boot,
  registry,
}: {
  boot: FlagsResponse;
  registry: readonly FeatureFlagMetadata[];
}): JSX.Element {
  const reportedFlags = new Map(boot.flags.map((flag) => [flag.name, flag]));

  return (
    <>
      <p className="m-0">
        Defaults shown for the <strong>{boot.profile}</strong> profile. To change a read-only boot
        flag, set the environment variable named in its heading and restart the affected processes.
        For worker-only flags, check the worker configuration for current values and sources.
      </p>
      <div className="grid divide-y divide-border rounded-control border border-border bg-surface">
        {/* One header row on wide screens; each row's own labels stay for screen readers (D-3301). */}
        <div
          aria-hidden="true"
          className={`hidden px-4 py-2 label-caps text-fg-subtle md:grid ${FLAG_ROW}`}
        >
          <span>Flag</span>
          <span className="grid grid-cols-4 gap-x-4">
            <span>Current value</span>
            <span>Source</span>
            <span>Default</span>
            <span>Profiles</span>
          </span>
        </div>
        {registry.map(({ name, description, default: defaultValue, graded }) => {
          const reported = reportedFlags.get(name);
          return (
            <article
              key={name}
              aria-labelledby={`feature-${name}`}
              className={`grid gap-x-4 gap-y-1.5 px-4 py-2.5 ${FLAG_ROW}`}
            >
              <div className="grid min-w-0 gap-0.5">
                <h2
                  id={`feature-${name}`}
                  className="m-0 wrap-anywhere font-mono text-sm font-semibold"
                >
                  {name}
                </h2>
                <p className="m-0 text-xs text-fg-muted">{reported?.description ?? description}</p>
              </div>
              <dl className="m-0 grid grid-cols-2 content-start gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
                <div>
                  <dt className={FACT_NAME}>Current value</dt>
                  <dd className="m-0">
                    {reported ? <OnOff on={reported.value} /> : 'Unavailable'}
                  </dd>
                </div>
                <div>
                  <dt className={FACT_NAME}>Source</dt>
                  <dd className="m-0">
                    {reported ? FLAG_SOURCES[reported.source] : 'Unavailable'}
                  </dd>
                </div>
                <div>
                  <dt className={FACT_NAME}>Default</dt>
                  <dd className="m-0">{flagValue(defaultValue)}</dd>
                </div>
                <div>
                  <dt className={FACT_NAME}>Profiles</dt>
                  <dd className="m-0">
                    {graded === 'settable' ? 'Core and production' : 'Production only'}
                  </dd>
                </div>
              </dl>
            </article>
          );
        })}
      </div>
    </>
  );
}

// The preview's state pill: a dot beside the word, so the state never rests on colour alone.
function OnOff({ on }: { on: boolean }): JSX.Element {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-control border border-border bg-subtle px-1.5 text-xs">
      <span
        aria-hidden="true"
        className={`size-1.5 rounded-control ${on ? 'bg-success-solid' : 'bg-fg-subtle'}`}
      />
      {flagValue(on)}
    </span>
  );
}
