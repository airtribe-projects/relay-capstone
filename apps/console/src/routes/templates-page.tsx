import { FeatureOff } from '../components/feature-off.js';
import { Dialog } from '@base-ui/react/dialog';
import { useId, useState, type JSX } from 'react';
import type { TemplateSummary } from '@relay/contract';
import {
  NO_FILTER,
  chainOrder,
  groupTemplates,
  triggerChip,
  matchesFilter,
  stepTypesOf,
  triggerOptions,
  unavailableReason,
  type CatalogTypes,
  type TemplateFilter,
} from '../app/templates.js';
import { Badge } from '../components/badge.js';
import { DIALOG_BACKDROP, SHEET_POPUP } from '../components/dialog-frame.js';
import { Button, buttonClass } from '../components/button.js';
import { filterChipClass } from '../components/card.js';
import {
  Box,
  CircleCheck,
  Clock,
  Hand,
  ICON,
  Search,
  Sparkles,
  Zap,
  type LucideIcon,
} from '../components/icons.js';
import { NODE_TYPE_ICONS } from '../components/node-type-icon.js';
import { EmptyState } from '../components/empty-state.js';
import { ErrorBanner } from '../components/error-banner.js';
import { Loading } from '../components/loading.js';
import { aiProviderMissing } from '../app/ai-setup.js';
import { useRouteChoices } from '../hooks/use-ai-settings.js';
import { useCatalog } from '../hooks/use-catalog.js';
import { useFailureRoutingOn } from '../hooks/use-failure-groups.js';
import {
  aiGatewayEnabled,
  templatesEnabled,
  useBootFlags,
  useBootFlagsQuery,
} from '../hooks/use-profile.js';
import { useTemplate, useTemplates } from '../hooks/use-templates.js';
import { hrefFor } from '../app/router.js';
import { plural } from '../app/format.js';
import { Narration } from '../narrator/narration.js';
import { PageHeader } from '../components/page-header.js';
import { TryIt } from './template-try-it.js';

const SMALL = 'px-2! py-0.5! text-xs';
// Not FIELD_INPUT: its w-full would beat each control's own width in the inline toolbar.
const CONTROL =
  'h-7.5 rounded-control border border-border-strong bg-surface px-2 py-1 text-sm text-fg';
/** Most tiles a card's step chain draws, trigger and "+N" included, so it fits a 14rem card. */
const CHAIN_MAX = 6;
const TRIGGER_ICONS: Readonly<Record<string, LucideIcon>> = {
  webhook: Zap,
  manual: Hand,
  schedule: Clock,
};

/** `#/templates`: the template gallery (REQ-342). */
export function TemplatesPage(): JSX.Element {
  const flags = useBootFlagsQuery();
  // Same query the gallery reads, so the eyebrow's count costs no extra request.
  const list = useTemplates(flags.data !== undefined && templatesEnabled(flags.data));
  const count = list.data?.templates.length;
  return (
    <section aria-labelledby="templates-title" className="grid min-w-0 content-start gap-4">
      <PageHeader
        titleId="templates-title"
        title="Start from a template"
        eyebrow={
          count === undefined
            ? 'Templates · Tested on sample data'
            : `${plural(count, 'template')} · Tested on sample data`
        }
        actions={
          <a
            href={hrefFor({ name: 'describe' })}
            className={buttonClass('secondary', 'gap-1.5 no-underline')}
          >
            <Sparkles {...ICON} />
            Describe it instead
          </a>
        }
      />
      {flags.isPending ? (
        <Loading />
      ) : flags.isError ? (
        <ErrorBanner error={flags.error} onRetry={() => void flags.refetch()} />
      ) : templatesEnabled(flags.data) ? (
        <Gallery />
      ) : (
        <FeatureOff
          name="Templates"
          what="Ready-made workflows you can preview, try on sample data and copy into a draft."
        >
          Templates are off. They need the production profile with RELAY_TEMPLATES on.
        </FeatureOff>
      )}
    </section>
  );
}

function Gallery(): JSX.Element {
  const list = useTemplates();
  const catalog = useCatalog();
  const boot = useBootFlags();
  // Routes are served only with the gateway and provider connections on; elsewhere AI steps use
  // the worker's own model, which the deployment sets, so there is nothing to warn about.
  const routesOn =
    aiGatewayEnabled(boot) &&
    boot?.flags.some(({ name, value }) => name === 'RELAY_PROVIDER_CONNECTIONS' && value) === true;
  const choices = useRouteChoices(routesOn);
  const needsAi = routesOn && aiProviderMissing(choices.fallback.data, choices.routes.data);
  const [filter, setFilterState] = useState<TemplateFilter>(NO_FILTER);
  // Counts trigger and step filter changes, so the grid cross-fades once per pick (D-2277); typing
  // in the search box filters in place.
  const [swaps, setSwaps] = useState(0);
  const setFilter = (next: TemplateFilter): void => {
    if (next.trigger !== filter.trigger || next.uses !== filter.uses) setSwaps((n) => n + 1);
    setFilterState(next);
  };
  const [open, setOpen] = useState<TemplateSummary | null>(null);
  const searchId = useId();
  if (list.isPending || catalog.isPending) return <Loading />;
  if (list.isError) return <ErrorBanner error={list.error} onRetry={() => void list.refetch()} />;
  const all = list.data.templates;
  if (all.length === 0) {
    return (
      <EmptyState title="No templates">
        <p>This deployment ships no templates.</p>
      </EmptyState>
    );
  }
  const shown = all.filter((t) => matchesFilter(t, filter));
  return (
    <>
      {catalog.isError && (
        <p className="m-0 flex flex-wrap items-center gap-2 text-sm text-warning-text">
          Couldn&apos;t read this deployment&apos;s steps, so the cards don&apos;t say which
          templates it can run.
          <Button variant="secondary" className={SMALL} onClick={() => void catalog.refetch()}>
            Check again
          </Button>
        </p>
      )}
      <Filters
        filter={filter}
        searchId={searchId}
        triggers={triggerOptions(all)}
        stepTypes={stepTypesOf(all)}
        onChange={setFilter}
        count={shown.length}
      />
      {shown.length === 0 ? (
        <EmptyState
          title="No matching templates"
          action={
            <Button
              variant="secondary"
              onClick={() => {
                setFilter(NO_FILTER);
                // The button goes away with the empty state, so focus lands on the search box.
                document.getElementById(searchId)?.focus();
              }}
            >
              Clear filters
            </Button>
          }
        >
          <p>Nothing matches these filters.</p>
        </EmptyState>
      ) : (
        <div
          key={swaps}
          data-template-grid=""
          className={swaps === 0 ? 'grid gap-3' : 'grid-swap grid gap-3'}
        >
          {groupTemplates(shown).map((group) => (
            <Category
              key={group.title}
              title={group.title}
              showcase={group.showcase}
              templates={group.templates}
              catalog={catalog.isError ? null : catalog.data}
              needsAi={needsAi}
              onPreview={setOpen}
            />
          ))}
        </div>
      )}
      {open !== null && (
        <Preview
          summary={open}
          onClose={() => {
            setOpen(null);
          }}
        />
      )}
    </>
  );
}

function Filters(props: {
  filter: TemplateFilter;
  searchId: string;
  triggers: readonly { trigger: string; title: string }[];
  stepTypes: readonly string[];
  count: number;
  onChange: (next: TemplateFilter) => void;
}): JSX.Element {
  const { filter, onChange } = props;
  const chips = [{ trigger: '', label: 'All' }].concat(
    props.triggers.map((c) => ({ trigger: c.trigger, label: triggerChip(c.trigger) })),
  );
  return (
    <div role="search" aria-label="Filter templates" className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label="Starts" className="flex flex-wrap items-center gap-1.5">
        {chips.map((c) => {
          const on = filter.trigger === c.trigger;
          return (
            <button
              key={c.trigger}
              type="button"
              aria-pressed={on}
              className={filterChipClass(on)}
              onClick={() => {
                if (!on) onChange({ ...filter, trigger: c.trigger });
              }}
            >
              {c.label}
            </button>
          );
        })}
      </div>
      <div className="ms-auto flex flex-wrap items-center gap-2">
        <label className="relative flex items-center">
          <span className="sr-only">Search</span>
          <span className="pointer-events-none absolute start-2 inline-flex text-fg-muted">
            <Search {...ICON} />
          </span>
          <input
            id={props.searchId}
            type="search"
            placeholder="Search templates"
            className={`${CONTROL} w-48 ps-7`}
            value={filter.q}
            onChange={(e) => {
              onChange({ ...filter, q: e.currentTarget.value });
            }}
          />
        </label>
        <label className="flex items-center">
          <span className="sr-only">Uses step</span>
          <select
            className={`${CONTROL} w-auto`}
            value={filter.uses}
            onChange={(e) => {
              onChange({ ...filter, uses: e.currentTarget.value });
            }}
          >
            <option value="">Any step</option>
            {props.stepTypes.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
        </label>
        <p aria-live="polite" className="m-0 font-mono text-xs text-fg-muted">
          {`${String(props.count)} ${props.count === 1 ? 'template' : 'templates'}`}
        </p>
      </div>
    </div>
  );
}

function Category(props: {
  title: string;
  templates: readonly TemplateSummary[];
  /** Null when the catalog couldn't be read: no card is disabled on a guess. */
  catalog: CatalogTypes | null;
  showcase: boolean;
  /** The workspace has no AI provider set up for new AI steps. */
  needsAi: boolean;
  onPreview: (t: TemplateSummary) => void;
}): JSX.Element {
  const id = useId();
  const failureRouting = useFailureRoutingOn();
  return (
    <section aria-labelledby={id} className="grid gap-2">
      <h2 id={id} className="m-0 label-caps text-fg-muted">
        {props.title}
      </h2>
      <ul
        role="list"
        className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3 p-0"
      >
        {props.templates.map((t) => (
          <Card
            key={t.id}
            template={t}
            reason={
              props.catalog === null ? null : unavailableReason(t, props.catalog, failureRouting)
            }
            needsAi={props.needsAi && t.step_types.includes('ai')}
            onPreview={props.onPreview}
          />
        ))}
      </ul>
    </section>
  );
}

function Card(props: {
  template: TemplateSummary;
  reason: string | null;
  needsAi: boolean;
  onPreview: (t: TemplateSummary) => void;
}): JSX.Element {
  const { template: t, reason } = props;
  const id = useId();
  const steps = `${String(t.step_count)} ${t.step_count === 1 ? 'step' : 'steps'}`;
  return (
    <li>
      <article
        aria-labelledby={`${id}-name`}
        className="card-lift flex h-full flex-col overflow-hidden rounded-control border border-border bg-surface"
      >
        <StepChain template={t} />
        {/* A flex column, so mt-auto pushes the actions to the card's last row. */}
        <div className="flex flex-1 flex-col gap-1.5 p-3.5">
          <p className="m-0 flex flex-wrap items-center gap-1.5">
            {t.showcase !== null && (
              <Badge tone="info" look="soft">
                Featured
              </Badge>
            )}
            <Badge tone="neutral">{triggerChip(t.trigger_type)}</Badge>
            <span className="ms-auto font-mono text-xs text-fg-muted">{steps}</span>
          </p>
          <h3 id={`${id}-name`} className="m-0 text-sm font-semibold">
            {t.name}
          </h3>
          {t.showcase !== null ? (
            <p className="m-0 line-clamp-2 text-xs text-fg-muted">{t.showcase.story}</p>
          ) : (
            t.description !== null && (
              <p className="m-0 line-clamp-2 text-xs text-fg-muted">{t.description}</p>
            )
          )}
          {t.source === 'workspace' ? (
            <p className="m-0 text-xs text-fg-muted">
              Saved in this workspace, with its secrets stripped and its samples anonymised.
            </p>
          ) : (
            t.samples.length > 0 && <TestsPass count={t.samples.length} />
          )}
          {props.needsAi && (
            <p id={`${id}-ai`} className="m-0 text-sm text-warning-text">
              Needs an AI provider. An admin adds a provider key and picks a default route in{' '}
              <a href={hrefFor({ name: 'settings', page: 'ai' })}>Admin &gt; AI</a>.
            </p>
          )}
          {reason !== null && (
            <p id={`${id}-reason`} className="m-0 text-sm text-warning-text">
              {reason}
            </p>
          )}
          <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
            <Button
              variant="secondary"
              className={SMALL}
              aria-disabled={reason !== null}
              aria-describedby={reason === null ? undefined : `${id}-reason`}
              onClick={() => {
                if (reason === null) props.onPreview(t);
              }}
            >
              Preview <span className="sr-only">{t.name}</span>
            </Button>
            {reason === null && (
              <a
                href={hrefFor({ name: 'template_use', templateId: t.id })}
                aria-describedby={props.needsAi ? `${id}-ai` : undefined}
                className={buttonClass('primary', `${SMALL} no-underline`)}
              >
                Use this template <span className="sr-only">{t.name}</span>
              </a>
            )}
          </div>
        </div>
      </article>
    </li>
  );
}

/**
 * The preview's step-chain thumbnail: how the template starts, then each kind of step it uses,
 * joined by a dashed line on the dot grid. Tiles stay neutral, because colour means status only
 * (ADR-0003). The card's text says the same, so the chain is decorative.
 */
function StepChain(props: { template: TemplateSummary }): JSX.Element {
  const { template: t } = props;
  const Trigger = TRIGGER_ICONS[t.trigger_type] ?? Box;
  const types = chainOrder(t.step_types);
  const shown = types.length <= CHAIN_MAX - 1 ? types : types.slice(0, CHAIN_MAX - 2);
  const more = types.length - shown.length;
  const tile = 'inline-grid size-6 shrink-0 place-items-center rounded-control border bg-surface';
  const link = <span className="h-px w-2 shrink-0 border-t border-dashed border-border-strong" />;
  return (
    <div
      aria-hidden="true"
      data-step-chain=""
      className="dot-grid flex items-center justify-center border-b border-border bg-subtle px-3 py-5"
    >
      <span className={`${tile} border-accent text-accent-text`}>
        <Trigger {...ICON} />
      </span>
      {shown.map((type) => {
        const Icon = NODE_TYPE_ICONS[type] ?? Box;
        return (
          <span key={type} className="inline-flex items-center">
            {link}
            <span className={`${tile} border-border-strong text-fg-muted`}>
              <Icon {...ICON} />
            </span>
          </span>
        );
      })}
      {more > 0 && (
        <span className="inline-flex items-center">
          {link}
          <span className={`${tile} border-border-strong font-mono text-xs text-fg-muted`}>
            {`+${String(more)}`}
          </span>
        </span>
      )}
    </div>
  );
}

/**
 * Every sample of every shipped template is simulated in the repo's test suite and must end as it
 * says, so a template whose samples fail can't ship (REQ-344). The badge states that, no more.
 */
function TestsPass(props: { count: number }): JSX.Element {
  const samples = `${String(props.count)} ${props.count === 1 ? 'sample' : 'samples'}`;
  return (
    <p className="m-0 flex items-start gap-1 text-xs text-success-text">
      <span className="mt-0.5 inline-flex shrink-0">
        <CircleCheck {...ICON} />
      </span>
      {`Tests pass: ${samples} end as expected in the simulator`}
    </p>
  );
}

function Preview(props: { summary: TemplateSummary; onClose: () => void }): JSX.Element {
  const { summary } = props;
  const detail = useTemplate(summary.id);
  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) props.onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className={DIALOG_BACKDROP} />
        <Dialog.Popup className={SHEET_POPUP}>
          <Dialog.Title className="m-0 text-lg">{summary.name}</Dialog.Title>
          <Dialog.Description className="m-0 text-sm text-fg-muted">
            {summary.description ?? 'A ready-made workflow.'}
          </Dialog.Description>
          {detail.isPending ? (
            <Loading />
          ) : detail.isError ? (
            <ErrorBanner error={detail.error} onRetry={() => void detail.refetch()} />
          ) : (
            <Narration definition={detail.data.definition} level={3} />
          )}
          {summary.fields.length > 0 && (
            <section aria-label="What you can set" className="grid gap-1 text-sm">
              <h3 className="m-0 text-base">What you can set</h3>
              <ul className="m-0 pl-5">
                {summary.fields.map((f) => (
                  <li key={f.pointer}>{f.label}</li>
                ))}
              </ul>
            </section>
          )}
          <TryIt summary={summary} />
          <div className="flex flex-wrap gap-2">
            <a
              href={hrefFor({ name: 'template_use', templateId: summary.id })}
              className={buttonClass('primary', 'no-underline')}
            >
              Use this template
            </a>
            <Dialog.Close className={buttonClass('secondary')}>Close</Dialog.Close>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
