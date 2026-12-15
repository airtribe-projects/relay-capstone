import type { FlagsResponse } from '@relay/contract';
import { useState, type JSX } from 'react';
import {
  INTEGRATIONS,
  VENDORS,
  integrationStatus,
  type Integration,
  type IntegrationStatus,
  type Vendor,
} from '../app/integrations.js';
import { hrefFor } from '../app/router.js';
import { SETTINGS_PAGES } from '../app/settings.js';
import { useWorkspaceRole } from '../app/use-signed-in.js';
import { buttonClass } from '../components/button.js';
import { EmptyState } from '../components/empty-state.js';
import { ErrorBanner } from '../components/error-banner.js';
import { Braces, ICON } from '../components/icons.js';
import { IntegrationMark } from '../components/integration-mark.js';
import { PageHeader } from '../components/page-header.js';
import { Loading } from '../components/loading.js';
import { Panel } from '../components/panel.js';
import { TechnicalDetails } from '../components/technical-details.js';
import { useBootFlagsQuery } from '../hooks/use-profile.js';
import { ConsentConnections, type ConsentReturn } from './consent-connections.js';
import { ImportedApis } from './imported-apis.js';
import { canEditKnowledge, KnowledgeBases } from './knowledge-bases.js';

const STATE_LABELS = {
  ready: 'Ready',
  off: 'Needs setup',
  not_in_profile: 'Not in this deployment',
} as const satisfies Record<IntegrationStatus['state'], string>;

/** Each state in the status chip colours (the preview's Connected, Needs setup, Available). */
const STATE_CHIP = {
  ready: 'succeeded',
  off: 'waiting_approval',
  not_in_profile: 'cancelled',
} as const satisfies Record<IntegrationStatus['state'], string>;

/** Whether an integration matches the search, by name or what it does; case is ignored. */
export function matchesIntegration(
  integration: { readonly name: string; readonly summary: string; readonly category?: string },
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  // A vendor's kind shows on its card, so "payments" finds Stripe too.
  const text = `${integration.name} ${integration.summary} ${integration.category ?? ''}`;
  return q === '' || text.toLowerCase().includes(q);
}

const CONNECTIONS = INTEGRATIONS.find((i) => i.id === 'connections');
// Imported specs are listed only where the api serves them (REQ-493, REQ-495).
const OPENAPI_IMPORT = { flags: ['RELAY_OPENAPI_IMPORT'] } as const;
// Bases are listed only where the api serves them (REQ-475).
const KNOWLEDGE = { flags: ['RELAY_KNOWLEDGE_BASE'] } as const;

export function IntegrationsPage(props: { back?: ConsentReturn }): JSX.Element {
  // The shell reads the same flags; one parsed cache entry serves both.
  const boot = useBootFlagsQuery();
  const role = useWorkspaceRole();
  // Only admins may sign connections in, and only where connections are on: anyone else would
  // get a 403 or 404 for the list (REQ-466 part three).
  const consent =
    boot.data !== undefined &&
    CONNECTIONS !== undefined &&
    integrationStatus(CONNECTIONS, boot.data).state === 'ready' &&
    (role === 'owner' || role === 'admin');
  // settings:manage, which a mark upload needs, is the owner's and admin's (REQ-511).
  const canEditMarks = role === 'owner' || role === 'admin';
  // The preview's head action; the importer page says why to anyone the api would refuse.
  const importOn =
    boot.data !== undefined && integrationStatus(OPENAPI_IMPORT, boot.data).state === 'ready';
  return (
    <section aria-labelledby="integrations-title" className="grid min-w-0 gap-4">
      <PageHeader
        titleId="integrations-title"
        title="Integrations"
        eyebrow={boot.data === undefined ? 'Build' : countsText(boot.data)}
        actions={
          importOn ? (
            <a
              href={hrefFor({ name: 'integration_import', integration: null })}
              className={buttonClass('secondary', 'no-underline')}
            >
              <Braces {...ICON} />
              Import OpenAPI
            </a>
          ) : undefined
        }
      />
      {boot.isPending ? (
        <Loading />
      ) : boot.isError ? (
        <ErrorBanner error={boot.error} onRetry={() => void boot.refetch()} />
      ) : (
        <IntegrationList boot={boot.data} />
      )}
      {importOn ? <ImportedApis canEditMarks={canEditMarks} /> : null}
      {boot.data !== undefined && integrationStatus(KNOWLEDGE, boot.data).state === 'ready' ? (
        <KnowledgeBases canEdit={canEditKnowledge(role)} />
      ) : null}
      {consent && <ConsentConnections back={props.back ?? {}} />}
    </section>
  );
}

type IntegrationEntry = {
  readonly integration: Integration | Vendor;
  readonly status: IntegrationStatus;
};

const EVERYTHING: readonly (Integration | Vendor)[] = [...VENDORS, ...INTEGRATIONS];

/** "5 ready · 7 more": the eyebrow's count of what is ready here and what isn't yet. */
function countsText(boot: FlagsResponse): string {
  const ready = EVERYTHING.filter((i) => integrationStatus(i, boot).state === 'ready').length;
  return `${String(ready)} ready · ${String(EVERYTHING.length - ready)} more`;
}

/** Ready ones first, each part in the list's own order. */
function readyFirst(entries: readonly IntegrationEntry[]): IntegrationEntry[] {
  return [
    ...entries.filter(({ status }) => status.state === 'ready'),
    ...entries.filter(({ status }) => status.state !== 'ready'),
  ];
}

function IntegrationList({ boot }: { boot: FlagsResponse }): JSX.Element {
  const [query, setQuery] = useState('');
  const entriesOf = (list: readonly (Integration | Vendor)[]): IntegrationEntry[] =>
    readyFirst(
      list
        .filter((integration) => matchesIntegration(integration, query))
        .map((integration) => ({ integration, status: integrationStatus(integration, boot) })),
    );
  const vendors = entriesOf(VENDORS);
  const builtIn = entriesOf(INTEGRATIONS);

  return (
    <div className="grid gap-4">
      <input
        type="search"
        aria-label="Search integrations"
        placeholder="Search integrations"
        className="w-full max-w-sm"
        value={query}
        onChange={(e) => {
          setQuery(e.currentTarget.value);
        }}
      />
      {vendors.length + builtIn.length === 0 ? (
        <EmptyState title="No integration matches">
          Nothing is called “{query.trim()}”. Try another word, or clear the search.
        </EmptyState>
      ) : null}
      {vendors.length > 0 ? (
        <IntegrationGroup title="Vendors" titleId="integrations-vendors" items={vendors} />
      ) : null}
      {builtIn.length > 0 ? (
        <IntegrationGroup title="Built in" titleId="integrations-built-in" items={builtIn} />
      ) : null}
    </div>
  );
}

function IntegrationGroup({
  title,
  titleId,
  items,
}: {
  title: string;
  titleId: string;
  items: readonly IntegrationEntry[];
}): JSX.Element {
  return (
    <Panel
      title={title}
      titleId={titleId}
      actions={
        <span className="rounded-control border border-border px-2 text-sm text-fg-muted">
          {items.length}
        </span>
      }
    >
      <ul
        className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3 p-0"
        role="list"
      >
        {items.map(({ integration, status }) => (
          <li key={integration.id}>
            <IntegrationCard integration={integration} status={status} />
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function IntegrationCard({
  integration,
  status,
}: {
  integration: Integration | Vendor;
  status: IntegrationStatus;
}): JSX.Element {
  const titleId = `integration-${integration.id}`;
  const vendor = 'kind' in integration ? integration : null;
  return (
    <article
      aria-labelledby={titleId}
      className="flex h-full flex-col gap-2.5 rounded-control border border-border bg-surface p-3.5 card-lift"
    >
      <div className="flex items-start gap-2.5">
        <IntegrationMark name={integration.name} size="lg" />
        <div className="grid min-w-0 flex-1">
          <h3 id={titleId} className="m-0 text-sm font-semibold">
            {integration.name}
          </h3>
          {vendor !== null ? <p className="m-0 text-xs text-fg-muted">{vendor.category}</p> : null}
        </div>
        <span
          className="status-badge inline-flex shrink-0 items-center"
          data-status={STATE_CHIP[status.state]}
          data-labelled=""
        >
          {STATE_LABELS[status.state]}
        </span>
      </div>
      <div className="grid content-start gap-2 text-xs">
        <p className="m-0 text-fg-muted">{integration.summary}</p>
        {vendor !== null ? (
          <dl className="m-0 flex items-baseline justify-between gap-2">
            <dt className="text-fg-muted">{vendor.fact.label}</dt>
            <dd className="m-0 text-end font-mono text-fg">{vendor.fact.value}</dd>
          </dl>
        ) : null}
        {status.state === 'off' ? <p className="m-0">To use it: {integration.needs}</p> : null}
        {status.state === 'not_in_profile' ? (
          <p className="m-0 text-fg-muted">
            This deployment runs the core profile, which leaves it out.
          </p>
        ) : null}
        {/* Flags matter only while something is off; a ready card stays as short as the preview's. */}
        {integration.flags.length > 0 && status.state !== 'ready' ? (
          <TechnicalDetails about={integration.name}>
            <dl className="m-0 grid gap-1 text-xs">
              <div>
                <dt className="inline text-fg-muted">Flags: </dt>
                <dd className="inline m-0 font-mono wrap-anywhere">
                  {integration.flags.join(', ')}
                </dd>
              </div>
              {status.state === 'off' ? (
                <div>
                  <dt className="inline text-fg-muted">Still off: </dt>
                  <dd className="inline m-0 font-mono wrap-anywhere">
                    {status.missing.join(', ')}
                  </dd>
                </div>
              ) : null}
            </dl>
          </TechnicalDetails>
        ) : null}
        {status.state === 'ready' && integration.adminsOnly ? (
          <p className="m-0 text-fg-muted">Admins and owners manage it.</p>
        ) : null}
      </div>
      <div className="mt-auto flex flex-wrap items-center gap-3 text-xs">
        {status.state === 'ready' && integration.admin !== null ? (
          <a
            href={hrefFor({ name: 'settings', page: integration.admin })}
            className={buttonClass('secondary', 'min-h-7 px-2 text-xs no-underline')}
          >
            Manage{' '}
            <span className="visually-hidden">{`${SETTINGS_PAGES[integration.admin]} in Admin`}</span>
          </a>
        ) : null}
        <a
          href={integration.docs}
          target="_blank"
          rel="noreferrer"
          className="text-fg-muted no-underline hover:text-fg hover:underline"
        >
          Docs<span className="visually-hidden">: {integration.name}</span>{' '}
          <span className="visually-hidden">(opens in a new tab)</span>
        </a>
      </div>
    </article>
  );
}
