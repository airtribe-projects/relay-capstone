import type { Integration, IntegrationAuthScheme } from '@relay/contract';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type ReactNode,
  type Ref,
  type SubmitEvent,
} from 'react';
import { integrationStatus } from '../app/integrations.js';
import { hrefFor } from '../app/router.js';
import { plural } from '../app/format.js';
import { useWorkspaceRole } from '../app/use-signed-in.js';
import { Badge } from '../components/badge.js';
import { Button, buttonClass } from '../components/button.js';
import { ErrorBanner } from '../components/error-banner.js';
import { FeatureOff } from '../components/feature-off.js';
import { Loading } from '../components/loading.js';
import { PageHeader } from '../components/page-header.js';
import { Panel, PANEL_PAD } from '../components/panel.js';
import { useBootFlagsQuery } from '../hooks/use-profile.js';
import { useImportIntegration } from '../hooks/use-integrations.js';
import { refusal, SETTINGS_INPUT, SETTINGS_LABEL } from './settings-controls.js';

const OPENAPI_IMPORT = { flags: ['RELAY_OPENAPI_IMPORT'] } as const;

const STEP_NAMES = ['Spec', 'Operations', 'Auth', 'Review'] as const;
type Step = 0 | 1 | 2 | 3;

// The contract's name rule (SECRET_NAME_PATTERN), as an HTML pattern, which is anchored already.
const NAME_PATTERN = '[A-Za-z][A-Za-z0-9_]{0,63}';

type Method = Integration['operations'][number]['method'];

/** The preview's method chip: writes in the accent, DELETE in danger, reads plain. */
function methodChip(method: Method): string {
  if (method === 'delete') return 'bg-danger-subtle text-danger-text';
  if (method === 'post' || method === 'put' || method === 'patch')
    return 'bg-accent/15 text-accent';
  return 'bg-subtle text-fg-muted';
}

/**
 * The "Runs once on retry" column. Relay sends the step's own Idempotency-Key on every call; a
 * read has nothing to repeat, PUT and DELETE are idempotent by HTTP, and for POST and PATCH it is
 * the API's call whether it honours the key, which the import can't know (the builder's badge
 * asks the connection, REQ-480).
 */
export function retryFact(method: Method): { text: string; tone: 'ok' | 'warn' | null } {
  switch (method) {
    case 'get':
    case 'head':
    case 'options':
    case 'trace':
      return { text: 'read only', tone: null };
    case 'put':
    case 'delete':
      return { text: 'same result if repeated', tone: 'ok' };
    case 'post':
    case 'patch':
      return { text: 'key sent, may repeat', tone: 'warn' };
  }
}

const CONNECTION_NAMES: Readonly<Record<string, string>> = {
  bearer: 'bearer token',
  basic: 'basic sign-in',
  api_key: 'API key',
  oauth2_client_credentials: 'OAuth2 client credentials',
  oauth2_authorization_code: 'OAuth2 sign-in',
};

/** How a connection could carry one scheme, in the preview's "Bearer token from a secret" voice. */
export function schemeText(scheme: IntegrationAuthScheme): string {
  if (scheme.kind === 'unsupported') return `Can't be carried: ${scheme.reason}`;
  const types = scheme.connection_types.map((t) => CONNECTION_NAMES[t] ?? t).join(' or ');
  const header = scheme.kind === 'api_key' ? ` in the ${scheme.header} header` : '';
  // Lower case on purpose: the bundle check refuses anything shaped like "Bearer <token>".
  return `Carried by a ${types} connection${header}`;
}

function authCaption(integration: Integration): string {
  const schemes = integration.auth_schemes;
  if (schemes === null) return 'Not recorded for this version';
  if (schemes.length === 0) return 'No sign-in needed';
  const first = schemes[0];
  if (first === undefined) return 'No sign-in needed';
  const text = schemeText(first.scheme);
  return schemes.length === 1 ? text : `${text}, and ${String(schemes.length - 1)} more`;
}

/** Where the stored version came from, for the Spec cell: the file, the URL's last part, or pasted. */
function sourceText(integration: Integration, fileName: string | null): string {
  if (integration.source_url !== null) {
    const last = integration.source_url.split('/').filter(Boolean).at(-1);
    return last ?? integration.source_url;
  }
  return fileName ?? 'pasted spec';
}

/**
 * The app preview's OpenAPI importer (REQ-493, D-3350): one head, the four-cell progress strip
 * and one step's panel at a time. The api imports and stores the spec in one call, so the Spec
 * step does the import and the next three read what was stored; no step after it writes.
 */
export function ImportOpenApiPage(props: { name: string | null }): JSX.Element {
  const boot = useBootFlagsQuery();
  const role = useWorkspaceRole();
  const [step, setStep] = useState<Step>(0);
  const [done, setDone] = useState<{
    integration: Integration;
    stored: boolean;
    fileName: string | null;
  } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);

  useEffect(() => {
    // Each move puts focus on the new step's title, so a screen reader hears where it landed.
    if (moved.current) heading.current?.focus();
  }, [step]);

  const go = (next: Step): void => {
    moved.current = true;
    setStep(next);
  };

  const integration = done?.integration ?? null;
  const title =
    integration === null
      ? 'Import an OpenAPI spec'
      : `Import “${integration.title}” ${integration.api_version} · ${plural(integration.operation_count, 'operation')}`;

  let body: JSX.Element;
  if (boot.isPending) body = <Loading />;
  else if (boot.isError)
    body = <ErrorBanner error={boot.error} onRetry={() => void boot.refetch()} />;
  else if (integrationStatus(OPENAPI_IMPORT, boot.data).state !== 'ready')
    body = (
      <FeatureOff
        name="OpenAPI import"
        what="Turns any API's OpenAPI spec into steps a workflow can call, each run with its own retry key."
      >
        It needs the production profile with <code>RELAY_OPENAPI_IMPORT</code> on.
      </FeatureOff>
    );
  else if (role !== 'owner' && role !== 'admin')
    body = (
      <Panel titleId="import-spec-title" title="Spec">
        <p className="m-0 text-fg-muted">
          Only owners and admins can import a spec in this workspace.
        </p>
        <a href={hrefFor({ name: 'integrations' })}>Back to Integrations</a>
      </Panel>
    );
  else
    body = (
      <>
        <ProgressStrip
          step={step}
          integration={integration}
          stored={done?.stored ?? true}
          fileName={done?.fileName ?? null}
        />
        {step === 0 || integration === null ? (
          <SpecStep
            initialName={props.name ?? integration?.name ?? ''}
            headingRef={heading}
            onImported={(answer, fileName) => {
              setDone({ ...answer, fileName });
              go(1);
            }}
          />
        ) : step === 1 ? (
          <OperationsStep
            integration={integration}
            headingRef={heading}
            onBack={() => {
              go(0);
            }}
            onNext={() => {
              go(2);
            }}
          />
        ) : step === 2 ? (
          <AuthStep
            integration={integration}
            headingRef={heading}
            onBack={() => {
              go(1);
            }}
            onNext={() => {
              go(3);
            }}
          />
        ) : (
          <ReviewStep
            integration={integration}
            stored={done?.stored ?? true}
            headingRef={heading}
            onBack={() => {
              go(2);
            }}
          />
        )}
      </>
    );

  return (
    <section aria-labelledby="import-openapi-title" className="grid min-w-0 gap-4">
      <PageHeader
        titleId="import-openapi-title"
        title={title}
        eyebrow="Integrations · OpenAPI importer"
      />
      {body}
    </section>
  );
}

function ProgressStrip(props: {
  step: Step;
  integration: Integration | null;
  stored: boolean;
  fileName: string | null;
}): JSX.Element {
  const i = props.integration;
  const captions =
    i === null
      ? [
          'OpenAPI 3.0 or 3.1, JSON or YAML',
          'What becomes a step',
          'How steps sign in',
          'Stored as the next version',
        ]
      : [
          `${sourceText(i, props.fileName)} · ${i.openapi} · ${props.stored ? 'version' : 'same as version'} ${String(i.current_version)}`,
          `${plural(i.operation_count, 'step')} to call`,
          authCaption(i),
          i.skipped.length + i.warnings.length === 0
            ? 'Nothing to look at'
            : plural(i.skipped.length + i.warnings.length, 'note'),
        ];
  return (
    <ol
      aria-label="Import progress"
      className="m-0 grid list-none grid-cols-2 rounded-control border border-border bg-surface p-0 sm:grid-cols-4"
    >
      {STEP_NAMES.map((name, index) => (
        <li
          key={name}
          aria-current={index === props.step ? 'step' : undefined}
          className={`grid content-start gap-1 border-border p-3 max-sm:even:border-l max-sm:nth-[n+3]:border-t sm:not-first:border-l ${index === props.step ? 'bg-accent/15' : ''}`}
        >
          <span className="font-mono text-xs font-medium text-accent">
            <span className="sr-only">Step </span>
            {index + 1}
            <span className="sr-only"> of 4:</span>
          </span>
          <b className="text-sm font-semibold">{name}</b>
          <span
            className={`text-xs text-fg-muted wrap-anywhere ${index === props.step ? '' : 'max-sm:hidden'}`}
          >
            {captions[index]}
          </span>
        </li>
      ))}
    </ol>
  );
}

/**
 * A step's card with no header bar, as the preview's table card: the h2 stays for screen readers,
 * the region's name and the focus move between steps.
 */
function StepCard({
  titleId,
  title,
  headingRef,
  children,
}: {
  titleId: string;
  title: string;
  headingRef: Ref<HTMLHeadingElement>;
  children: ReactNode;
}): JSX.Element {
  return (
    <section
      aria-labelledby={titleId}
      className="grid min-w-0 rounded-control border border-border bg-surface"
    >
      <h2 id={titleId} ref={headingRef} tabIndex={-1} className="sr-only">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** The preview's decision bar at a panel's foot: Back on the left, the count and next on the right. */
function DecideBar(props: {
  onBack: () => void;
  note?: string;
  next?: { label: string; onClick: () => void };
}): JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3.5">
      <Button variant="ghost" onClick={props.onBack}>
        Back
      </Button>
      {props.note !== undefined && (
        <span className="ml-auto text-sm text-fg-muted max-sm:hidden">{props.note}</span>
      )}
      {props.next !== undefined && (
        <Button
          className={props.note === undefined ? 'ml-auto' : 'max-sm:ml-auto'}
          onClick={props.next.onClick}
        >
          {props.next.label}
        </Button>
      )}
    </div>
  );
}

function SpecStep(props: {
  initialName: string;
  headingRef: Ref<HTMLHeadingElement>;
  onImported: (
    answer: { integration: Integration; stored: boolean },
    fileName: string | null,
  ) => void;
}): JSX.Element {
  const importer = useImportIntegration();
  const [source, setSource] = useState<'paste' | 'url'>('paste');
  const [spec, setSpec] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const ids = useId();
  // Only the newest pick may fill the box; an older, slower read is dropped.
  const pick = useRef(0);

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (importer.isPending) return;
    const data = new FormData(event.currentTarget);
    const name = data.get('name');
    const url = data.get('url');
    if (typeof name !== 'string') return;
    setProblem(null);
    const body = source === 'url' && typeof url === 'string' ? { url: url.trim() } : { spec };
    importer.mutate(
      { name: name.trim(), body },
      {
        onSuccess: (stored) => {
          props.onImported(stored, source === 'paste' ? fileName : null);
        },
        onError: (error) => {
          setProblem(refusal(error, 'The spec could not be imported. Try again.'));
        },
      },
    );
  }

  return (
    <StepCard titleId="import-spec-title" title="Spec" headingRef={props.headingRef}>
      <form className="grid gap-4 p-4" onSubmit={submit}>
        <label className={SETTINGS_LABEL}>
          Name
          <input
            className={SETTINGS_INPUT}
            name="name"
            required
            maxLength={64}
            pattern={NAME_PATTERN}
            defaultValue={props.initialName}
            autoComplete="off"
            spellCheck={false}
            aria-describedby={`${ids}-name-help`}
          />
        </label>
        <p id={`${ids}-name-help`} className="m-0 text-sm text-fg-muted">
          A letter, then letters, digits or _. Importing under a name you already use stores its
          next version; steps keep the version they were built on.
        </p>
        <fieldset className="m-0 grid gap-2 border-0 p-0">
          <legend className="mb-1.5 p-0 text-label font-medium">Source</legend>
          <div className="flex flex-wrap gap-2">
            {(
              [
                ['paste', 'Paste or upload'],
                ['url', 'Fetch from a URL'],
              ] as const
            ).map(([value, label]) => (
              <label
                key={value}
                className="flex cursor-pointer items-center gap-2 rounded-control border border-border-strong px-3 py-2 text-sm has-[:checked]:border-accent has-[:checked]:bg-accent/15"
              >
                <input
                  className="accent-accent"
                  type="radio"
                  name="source"
                  value={value}
                  checked={source === value}
                  onChange={() => {
                    setSource(value);
                  }}
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        {source === 'paste' ? (
          <>
            <label className="grid gap-1.5 text-label font-medium">
              Spec text
              <textarea
                className="min-h-48 w-full rounded-control border border-border-strong bg-surface p-2 font-mono text-xs font-normal"
                value={spec}
                required
                spellCheck={false}
                aria-describedby={`${ids}-spec-help`}
                onChange={(e) => {
                  // Typing wins over a file still being read.
                  pick.current += 1;
                  setSpec(e.currentTarget.value);
                  setFileName(null);
                }}
              />
            </label>
            <label className="grid gap-1.5 text-label font-medium">
              Or choose a file
              <input
                type="file"
                accept=".json,.yaml,.yml,application/json,application/yaml,text/yaml"
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  // A cleared choice drops a read still out, as a new one does.
                  const mine = ++pick.current;
                  if (file === undefined) return;
                  setProblem(null);
                  file.text().then(
                    (text) => {
                      if (mine !== pick.current) return;
                      setSpec(text);
                      setFileName(file.name);
                    },
                    () => {
                      if (mine === pick.current)
                        setProblem(`${file.name} could not be read. Choose it again, or paste it.`);
                    },
                  );
                }}
              />
            </label>
            <p id={`${ids}-spec-help`} className="m-0 text-sm text-fg-muted">
              OpenAPI 3.0 or 3.1, as JSON or YAML, up to 16 MB. References to other files are
              refused, never fetched.
            </p>
          </>
        ) : (
          <>
            <label className={`${SETTINGS_LABEL} max-w-xl`}>
              Spec URL
              <input
                className={SETTINGS_INPUT}
                name="url"
                type="url"
                required
                pattern="https://.+"
                placeholder="https://api.example.com/openapi.yaml"
                aria-describedby={`${ids}-url-help`}
              />
            </label>
            <p id={`${ids}-url-help`} className="m-0 text-sm text-fg-muted">
              https only, fetched once from a public address. Redirects aren't followed, and a
              link's query part is never stored.
            </p>
          </>
        )}
        {problem !== null && (
          <p role="alert" className="m-0 text-danger-text">
            {problem}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3.5">
          <a href={hrefFor({ name: 'integrations' })} className={buttonClass('ghost')}>
            Cancel
          </a>
          <span role="status" className="ml-auto text-sm text-fg-muted">
            {importer.isPending ? 'Importing the spec…' : ''}
          </span>
          <Button type="submit" disabled={importer.isPending}>
            Import spec
          </Button>
        </div>
      </form>
    </StepCard>
  );
}

function OperationsStep(props: {
  integration: Integration;
  headingRef: Ref<HTMLHeadingElement>;
  onBack: () => void;
  onNext: () => void;
}): JSX.Element {
  const { integration: i } = props;
  return (
    <StepCard titleId="import-operations-title" title="Operations" headingRef={props.headingRef}>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">Imported operations</caption>
          <thead>
            <tr className="whitespace-nowrap">
              <th scope="col">Method</th>
              <th scope="col">Path</th>
              <th scope="col" className="max-md:hidden">
                Name
              </th>
              <th scope="col">Runs once on retry</th>
            </tr>
          </thead>
          <tbody>
            {i.operations.map((o) => {
              const fact = retryFact(o.method);
              return (
                <tr key={o.id}>
                  <td>
                    <Badge
                      tone="none"
                      className={`font-mono whitespace-nowrap ${methodChip(o.method)}`}
                    >
                      {o.method.toUpperCase()}
                    </Badge>
                  </td>
                  <td className="font-mono text-xs font-medium whitespace-nowrap">{o.path}</td>
                  <td className="max-md:hidden">{o.name}</td>
                  <td>
                    {fact.tone === null ? (
                      <span className="text-xs text-fg-muted">{fact.text}</span>
                    ) : (
                      <span
                        className="status-badge inline-flex items-center whitespace-nowrap"
                        data-status={fact.tone === 'ok' ? 'succeeded' : 'waiting_approval'}
                        data-labelled=""
                      >
                        {fact.text}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {i.skipped.length > 0 && (
        <details className={`border-t border-border text-sm ${PANEL_PAD}`}>
          <summary className="cursor-pointer text-warning-text">
            {plural(i.skipped.length, 'operation')} skipped
          </summary>
          <ul className="m-0 mt-2 grid gap-1 pl-5">
            {i.skipped.map((s) => (
              <li key={s.operation}>
                <code className="font-mono text-xs">{s.operation}</code>: {s.message}
              </li>
            ))}
          </ul>
        </details>
      )}
      <DecideBar
        onBack={props.onBack}
        note={`${plural(i.operations.length, 'operation')} imported`}
        next={{ label: 'Continue to auth', onClick: props.onNext }}
      />
    </StepCard>
  );
}

function AuthStep(props: {
  integration: Integration;
  headingRef: Ref<HTMLHeadingElement>;
  onBack: () => void;
  onNext: () => void;
}): JSX.Element {
  const schemes = props.integration.auth_schemes;
  return (
    <Panel titleId="import-auth-title" title="Auth" titleRef={props.headingRef} flush>
      {schemes === null || schemes.length === 0 ? (
        <p className={`m-0 text-fg-muted ${PANEL_PAD}`}>
          {schemes === null
            ? 'This version was imported before Relay kept auth schemes. Import it again to see them.'
            : 'The spec declares no security scheme, so its steps call without signing in.'}
        </p>
      ) : (
        <ul className="m-0 list-none divide-y divide-border p-0" role="list">
          {schemes.map(({ name, scheme }) => (
            <li key={name} className="grid gap-0.5 px-4 py-3">
              <span className="font-mono text-sm font-medium wrap-anywhere">{name}</span>
              <span
                className={`text-sm ${scheme.kind === 'unsupported' ? 'text-warning-text' : 'text-fg-muted'}`}
              >
                {schemeText(scheme)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className={`m-0 border-t border-border text-sm text-fg-muted ${PANEL_PAD}`}>
        A step picks the connection when you add it in the builder; the secret stays in the
        connection, never in the workflow.
      </p>
      <DecideBar
        onBack={props.onBack}
        next={{ label: 'Continue to review', onClick: props.onNext }}
      />
    </Panel>
  );
}

function ReviewStep(props: {
  integration: Integration;
  stored: boolean;
  headingRef: Ref<HTMLHeadingElement>;
  onBack: () => void;
}): JSX.Element {
  const { integration: i } = props;
  return (
    <Panel titleId="import-review-title" title="Review" titleRef={props.headingRef} flush>
      <div className="grid gap-3 p-4 text-sm">
        <p className="m-0">
          <span
            className="status-badge inline-flex items-center"
            data-status="succeeded"
            data-labelled=""
          >
            {props.stored ? 'Imported' : 'No change'}
          </span>{' '}
          {props.stored
            ? `Saved as version ${String(i.current_version)} of ${i.name}, with ${plural(i.operation_count, 'operation')}.`
            : `Nothing was saved: the spec is the same text as version ${String(i.current_version)} of ${i.name}.`}
        </p>
        {i.warnings.length > 0 && (
          <div className="grid gap-1">
            <h3 className="m-0 text-sm font-semibold">{plural(i.warnings.length, 'warning')}</h3>
            <ul className="m-0 grid gap-1 pl-5 text-fg-muted">
              {i.warnings.map((w, index) => (
                // The importer can repeat a warning word for word.
                <li key={index}>{w}</li>
              ))}
            </ul>
          </div>
        )}
        {i.skipped.length > 0 && (
          <p className="m-0 text-warning-text">
            {plural(i.skipped.length, 'operation')} skipped; Operations lists why.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <a href={hrefFor({ name: 'new_workflow' })} className={buttonClass('primary')}>
            Start a workflow
          </a>
          {i.current_version > 1 && (
            <a
              href={hrefFor({
                name: 'integration_changes',
                integration: i.name,
                from: null,
                to: null,
              })}
            >
              What changed <span className="sr-only">in {i.name}</span>
            </a>
          )}
          <a href={hrefFor({ name: 'integrations' })}>Back to Integrations</a>
        </div>
      </div>
      <DecideBar onBack={props.onBack} />
    </Panel>
  );
}
