import type { JSX } from 'react';
import type { AiInsights } from '@relay/contract';
import {
  changeText,
  suggestionHref,
  suggestionLinkText,
  suggestionText,
  suggestionTitle,
  weekText,
  type InsightSuggestion,
} from '../app/ai-insights.js';
import { formatMicros } from '../app/ai-request-filter.js';
import { Button } from '../components/button.js';
import { EmptyState } from '../components/empty-state.js';
import { Kpi, KpiStrip } from '../components/kpi-strip.js';
import {
  ChevronRight,
  Flag,
  ICON,
  RotateCw,
  TriangleAlert,
  Zap,
  type LucideIcon,
} from '../components/icons.js';
import { Loading } from '../components/loading.js';
import { Panel, PANEL_LIST, PANEL_PAD } from '../components/panel.js';
import { useAiInsightDigests, useAiInsights } from '../hooks/use-ai-spend.js';
import { CostBar } from './ai-usage-tiles.js';

/** Spend going up is the one to look at, as the preview tones a rise in cost. */
const changeTone = (pct: number | null): string =>
  pct === null || pct === 0 ? 'text-fg-muted' : pct > 0 ? 'text-danger-text' : 'text-success-text';

/** A failed read is a hint gone missing: a line and a retry for that part, no alert. */
function Unavailable(props: { what: string; retry: string; onRetry: () => void }): JSX.Element {
  return (
    <p className="m-0 flex flex-wrap items-center gap-2 text-sm text-fg-muted">
      {props.what} couldn&apos;t load.
      <Button variant="secondary" onClick={props.onRetry}>
        {props.retry}
      </Button>
    </p>
  );
}

/** Each kind's icon and tone, as the preview's insight squares: a spike warns, a saving is accent. */
function markOf(s: InsightSuggestion): { Icon: LucideIcon; tone: string } {
  switch (s.kind) {
    case 'budget_change':
      return {
        Icon: TriangleAlert,
        tone:
          s.status === 'hit'
            ? 'bg-danger-subtle text-danger-text'
            : 'bg-warning-subtle text-warning-text',
      };
    case 'review_anomalies':
      return { Icon: Flag, tone: 'bg-warning-subtle text-warning-text' };
    case 'cap_repair_calls':
      return { Icon: RotateCw, tone: 'bg-accent/15 text-accent' };
    case 'cheaper_model':
      return { Icon: Zap, tone: 'bg-accent/15 text-accent' };
  }
}

/** The preview's insight card: icon square and bold title, the line muted, then "Review". */
function Suggestions(props: { suggestions: AiInsights['suggestions'] }): JSX.Element {
  if (props.suggestions.length === 0)
    return <EmptyState compact title="No suggestions for last week." />;
  return (
    <ul className={PANEL_LIST} aria-label="Suggestions for last week">
      {props.suggestions.map((s, i) => {
        const href = suggestionHref(s);
        const { Icon, tone } = markOf(s);
        return (
          <li key={`${s.kind}:${String(i)}`} className="grid gap-1.5 px-4 py-3">
            <span className="flex items-center gap-2">
              <span className={`grid size-6 shrink-0 place-items-center rounded-control ${tone}`}>
                <Icon {...ICON} />
              </span>
              <b className="text-sm">{suggestionTitle(s)}</b>
            </span>
            <p className="m-0 text-sm text-fg-muted">{suggestionText(s)}</p>
            {href === null ? null : (
              <a href={href} className="inline-flex w-fit items-center gap-0.5 text-sm">
                Review
                {/* The link's own name says where it goes, as a list of links needs. */}
                <span className="visually-hidden">, {suggestionLinkText(s)}</span>
                <ChevronRight {...ICON} />
              </a>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function LastWeek(): JSX.Element {
  const q = useAiInsights();
  if (q.isPending)
    return (
      <div className={PANEL_PAD}>
        <Loading />
      </div>
    );
  if (q.isError)
    return (
      <div className={PANEL_PAD}>
        <Unavailable
          what="Last week's insights"
          retry="Retry last week"
          onRetry={() => void q.refetch()}
        />
      </div>
    );
  const i = q.data;
  return (
    <>
      <div className={`grid gap-3 ${PANEL_PAD}`}>
        <KpiStrip>
          <Kpi
            label={`Spent ${weekText(i.from, i.to)}`}
            detail={changeText(i.change_pct, i.prior_week_micros)}
          >
            {formatMicros(i.week_micros)}
          </Kpi>
        </KpiStrip>
        <p className="m-0 max-w-prose text-sm">{i.summary.text}</p>
      </div>
      <div className="border-t border-border">
        <Suggestions suggestions={i.suggestions} />
      </div>
    </>
  );
}

/** The stored weekly digests (REQ-599 part four), restyled as the preview's tables (D-3215). */
export function PastWeeks(): JSX.Element {
  const q = useAiInsightDigests();
  let body: JSX.Element;
  if (q.isPending)
    body = (
      <div className={PANEL_PAD}>
        <Loading />
      </div>
    );
  else if (q.isError)
    body = (
      <div className={PANEL_PAD}>
        <Unavailable what="Past weeks" retry="Retry past weeks" onRetry={() => void q.refetch()} />
      </div>
    );
  else if (q.data.digests.length === 0)
    body = (
      <p className={`m-0 text-sm text-fg-muted ${PANEL_PAD}`}>
        No weekly digest yet. The first comes after a whole week, Monday to Sunday in UTC.
      </p>
    );
  else {
    const dearest = q.data.digests.reduce(
      (max, d) => (BigInt(d.insights.week_micros) > BigInt(max) ? d.insights.week_micros : max),
      '0',
    );
    body = (
      <div className="overflow-x-auto">
        <table role="table" className="w-full">
          <caption className="visually-hidden">Weekly digests, newest first</caption>
          <thead role="rowgroup">
            <tr role="row">
              {['Week', 'Spent', 'Against the week before', 'Suggestions'].map((h) => (
                <th key={h} role="columnheader" scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {q.data.digests.map((d) => (
              <tr role="row" key={d.id}>
                <td role="cell">{weekText(d.from, d.to)}</td>
                <td role="cell" className="whitespace-nowrap tabular-nums">
                  <CostBar part={d.insights.week_micros} max={dearest} />
                  {formatMicros(d.insights.week_micros)}
                </td>
                <td role="cell" className="tabular-nums">
                  <span className={changeTone(d.insights.change_pct)}>
                    {d.insights.change_pct === null
                      ? 'No spend before'
                      : `${d.insights.change_pct > 0 ? '+' : ''}${String(d.insights.change_pct)}%`}
                  </span>
                </td>
                <td role="cell" className="tabular-nums">
                  {String(d.insights.suggestions.length)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <Panel titleId="ai-past-weeks-title" title="Past weeks, UTC" flush>
      {body}
    </Panel>
  );
}

/**
 * The usage page's insights beside the chart (REQ-599 part four, D-3215): last week's spend, its
 * summary and the suggestion cards. It reads only; each card links to where its setting lives.
 */
export function SpendInsights(): JSX.Element {
  return (
    <Panel titleId="ai-insights-title" title="Insights" flush>
      <LastWeek />
    </Panel>
  );
}
