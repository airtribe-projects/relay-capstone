import { useId, type JSX, type ReactNode } from 'react';
import { hrefFor } from '../app/router.js';
import { Badge } from '../components/badge.js';
import { LINK_CARD } from '../components/card.js';
import { ErrorBanner } from '../components/error-banner.js';
import { ChevronRight, ICON, Plug, Sparkles, Plus, UserCheck } from '../components/icons.js';
import { Loading } from '../components/loading.js';
import { PageHeader } from '../components/page-header.js';
import { Panel } from '../components/panel.js';
import { nlCompilerEnabled, templatesEnabled, useBootFlagsQuery } from '../hooks/use-profile.js';
import { integrationStatus } from '../app/integrations.js';
import { DescribeForm } from './describe-start-page.js';
import { useStartBlank } from './use-new-workflow.js';

const OPENAPI_IMPORT = { flags: ['RELAY_OPENAPI_IMPORT'] } as const;
const LIVE = 'hover:bg-hover focus-visible:bg-hover';

/**
 * `#/new` (REQ-519, D-3216): the app preview's "How do you want to start?". Describe it in
 * English on the left; a template, a blank workflow or an imported API on the right.
 */
export function NewWorkflowPage(): JSX.Element {
  const flags = useBootFlagsQuery();
  return (
    <section aria-labelledby="new-workflow-title" className="grid content-start">
      <PageHeader titleId="new-workflow-title" eyebrow="Build" title="How do you want to start?" />
      {flags.isPending ? (
        <Loading />
      ) : flags.isError ? (
        <ErrorBanner error={flags.error} onRetry={() => void flags.refetch()} />
      ) : (
        <div className="grid items-stretch gap-4 md:grid-cols-2">
          <DescribeIt on={nlCompilerEnabled(flags.data)} templates={templatesEnabled(flags.data)} />
          <div className="grid content-start gap-3">
            <FromTemplate on={templatesEnabled(flags.data)} />
            <Blank />
            <FromOpenApi on={integrationStatus(OPENAPI_IMPORT, flags.data).state === 'ready'} />
          </div>
        </div>
      )}
    </section>
  );
}

function Tile(props: { hue: string; children: ReactNode }): JSX.Element {
  return (
    <span
      aria-hidden="true"
      className={`row-span-2 grid size-7 place-items-center rounded-control ${props.hue}`}
    >
      {props.children}
    </span>
  );
}

const FEATURES = hrefFor({ name: 'settings', page: 'features' });

/**
 * One of the right-hand cards. On, the whole card is a link, named by its title and help line
 * together so a voice command of the visible words finds it (WCAG 2.5.3). Off, it keeps its frame as a region and says so, naming the flag, with
 * Features one click away: the preview's feature-off pattern (D-2350).
 */
function LinkCard(props: {
  title: string;
  tile: ReactNode;
  help: string;
  /** Where the card goes; null when its feature is off here. */
  href: string | null;
  off: string;
}): JSX.Element {
  const id = useId();
  const parts = (
    <>
      {props.tile}
      <span id={`${id}-title`} className="font-medium">
        {props.title}
      </span>
      {props.href !== null && (
        <ChevronRight {...ICON} size={16} className="row-span-2 text-fg-muted" />
      )}{' '}
      <span id={`${id}-help`} className="col-start-2 text-fg-muted">
        {props.href === null ? (
          <>
            {props.off} <a href={FEATURES}>See every feature</a>
          </>
        ) : (
          props.help
        )}
      </span>
    </>
  );
  return props.href === null ? (
    <section aria-labelledby={`${id}-title`} className={LINK_CARD}>
      {parts}
    </section>
  ) : (
    <a href={props.href} className={`${LINK_CARD} ${LIVE}`}>
      {parts}
    </a>
  );
}

function DescribeIt(props: { on: boolean; templates: boolean }): JSX.Element {
  return (
    <Panel
      titleId="new-describe"
      title={
        <span className="inline-flex items-center gap-2">
          <Sparkles {...ICON} />
          Describe it in English
        </span>
      }
      actions={
        <Badge tone="info" look="soft">
          drafts only
        </Badge>
      }
    >
      {props.on ? (
        <DescribeForm templates={props.templates} action="Draft the steps" level={3} />
      ) : (
        <p className="m-0 text-sm text-fg-muted">
          Drafting from a description is off here. It needs the production profile with
          NL_COMPILER_ENABLED on. <a href={FEATURES}>See every feature</a>
        </p>
      )}
    </Panel>
  );
}

function FromTemplate(props: { on: boolean }): JSX.Element {
  return (
    <LinkCard
      title="Start from a template"
      tile={
        <Tile hue="text-cat-approval-fg bg-cat-approval-bg">
          <UserCheck {...ICON} size={16} />
        </Tile>
      }
      help="Tested flows: refunds, triage, incident rollback and more."
      href={props.on ? hrefFor({ name: 'templates' }) : null}
      off="Templates are off here. They need the production profile with RELAY_TEMPLATES on."
    />
  );
}

function Blank(): JSX.Element {
  const create = useStartBlank();
  const id = useId();
  return (
    <div className="grid gap-1">
      {/* Never disabled: a button disabled under focus drops focus to the page. */}
      <button
        type="button"
        aria-disabled={create.pending}
        className={`${LINK_CARD} ${LIVE} cursor-pointer aria-disabled:cursor-progress aria-disabled:bg-hover`}
        onClick={create.start}
      >
        <Tile hue="text-cat-code-fg bg-cat-code-bg">
          <Plus {...ICON} size={16} />
        </Tile>
        <span id={`${id}-title`} className="font-medium">
          Blank workflow
        </span>
        <ChevronRight {...ICON} size={16} className="row-span-2 text-fg-muted" />{' '}
        <span id={`${id}-help`} className="col-start-2 text-fg-muted">
          {create.pending ? 'Starting…' : 'Pick a trigger and add steps yourself.'}
        </span>
      </button>
      <p role="status" className="m-0 text-sm">
        {create.pending && 'Creating the workflow.'}
      </p>
      {create.error !== null && <ErrorBanner error={create.error} />}
    </div>
  );
}

function FromOpenApi(props: { on: boolean }): JSX.Element {
  return (
    <LinkCard
      title="Import an OpenAPI spec"
      tile={
        <Tile hue="text-cat-app-fg bg-cat-app-bg">
          <Plug {...ICON} size={16} />
        </Tile>
      }
      help="Turn any API into steps you can call. Imported specs are on Integrations."
      href={props.on ? hrefFor({ name: 'integrations' }) : null}
      off="OpenAPI import is off here. It needs the production profile with RELAY_OPENAPI_IMPORT on."
    />
  );
}
