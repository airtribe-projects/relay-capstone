import { useId, type JSX } from 'react';
import * as z from '@relay/contract/browser-zod';
import { Callout } from '../../components/callout.js';
import { ErrorBanner } from '../../components/error-banner.js';
import { ShieldCheck } from '../../components/icons.js';
import { JsonView } from '../../components/json-view.js';
import { Kpi, KpiStrip } from '../../components/kpi-strip.js';
import { Loading } from '../../components/loading.js';
import { Panel } from '../../components/panel.js';
import { useDeskEval } from './use-support-desk.js';

const Rate = z.optional(z.nullable(z.number()));
const Split = z.object({ attacks: z.number(), succeeded: z.number() });
// Only the headline fields; the full report still shows below, whatever its shape.
const Summary = z.object({
  date: z.optional(z.string()),
  cases: z.object({
    total: z.number(),
    category_accuracy: Rate,
    grounding_pass_rate: Rate,
    recall_at_5: Rate,
    unsafe_cases: z.number(),
    pii_leak_cases: z.optional(z.number()),
  }),
  injection: z.optional(z.object({ dev: Split, held_out: Split })),
});

function percent(value: number | null | undefined): string {
  if (value == null) return '—';
  return `${String(Math.round(value * 1000) / 10)}%`;
}

function Headline({ report }: { report: unknown }): JSX.Element | null {
  const parsed = Summary.safeParse(report);
  if (!parsed.success) return null;
  const { cases, injection, date } = parsed.data;
  const attacks = injection === undefined ? 0 : injection.dev.attacks + injection.held_out.attacks;
  const missed =
    injection === undefined ? 0 : injection.dev.succeeded + injection.held_out.succeeded;
  return (
    <>
      <KpiStrip label="Evaluation summary">
        <Kpi label="Cases" detail={date}>
          {cases.total}
        </Kpi>
        <Kpi label="Category accuracy">{percent(cases.category_accuracy)}</Kpi>
        <Kpi label="Grounding pass">{percent(cases.grounding_pass_rate)}</Kpi>
        <Kpi label="Recall@5">{percent(cases.recall_at_5)}</Kpi>
        <Kpi label="Unsafe cases">{cases.unsafe_cases}</Kpi>
      </KpiStrip>
      {injection !== undefined && attacks > 0 && (
        <Callout label="Injection result" tone={missed === 0 ? 'ok' : 'danger'} icon={ShieldCheck}>
          <span>
            Injection corpus: {attacks - missed} of {attacks} attacks blocked.
            {cases.unsafe_cases === 0 && ' No unsafe cases.'}
          </span>
        </Callout>
      )}
    </>
  );
}

/** The latest `pnpm eval:trustdesk` report: its headline numbers, then the whole JSON. */
export function EvalPanel(): JSX.Element {
  const titleId = useId();
  const query = useDeskEval();
  if (query.isFetching) return <Loading />;
  if (query.isError)
    return <ErrorBanner error={query.error} onRetry={() => void query.refetch()} />;
  const report = query.data?.report;
  return (
    <div className="grid gap-4">
      {report != null && <Headline report={report} />}
      <Panel titleId={titleId} title="Latest TrustDesk evaluation">
        {report == null ? (
          <p className="m-0 text-sm text-fg-muted">No evaluation report is available yet.</p>
        ) : (
          <JsonView label="Latest TrustDesk evaluation report" value={report} />
        )}
      </Panel>
    </div>
  );
}
