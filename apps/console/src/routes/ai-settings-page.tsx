import type { FlagName, FlagsResponse } from '@relay/contract';
import { useId, useState, type JSX, type ReactNode, type SubmitEvent } from 'react';
import {
  checkConnectionDraft,
  connectionHealthText,
  dataControlsText,
  validApiKey,
} from '../app/ai-settings.js';
import { Badge } from '../components/badge.js';
import { Button } from '../components/button.js';
import {
  DIALOG_ACTIONS,
  DialogCancel,
  PanelFormDialog,
  useDialogBusy,
} from '../components/form-dialog.js';
import { ICON, Plus } from '../components/icons.js';
import { AiSetup } from './ai-setup.js';
import { Budgets } from './ai-budgets.js';
import { HINT, Problem, problemOf } from './ai-fields.js';
import { Panel, PANEL_LIST, PANEL_PAD, PANEL_ROW } from '../components/panel.js';
import {
  useConnectionActions,
  useConnectionHealth,
  useProviderConnections,
  type ProviderConnection,
} from '../hooks/use-ai-settings.js';
import {
  isForbidden,
  SETTINGS_INPUT,
  SETTINGS_LABEL,
  SettingsReadState,
  refusal,
} from './settings-controls.js';
import { AiRoutes } from './ai-routes.js';
import { RunRouting } from './ai-run-routing.js';
import { GatewayKeys } from './gateway-keys.js';

function flagOn(boot: FlagsResponse, flag: FlagName): boolean {
  return boot.flags.some(({ name, value }) => name === flag && value);
}

function AddConnection(props: {
  titleId: string;
  register: ReturnType<typeof useProviderConnections>['register'];
  onAdded: (message: string) => void;
}): JSX.Element {
  const id = useId();
  const [problem, setProblem] = useState<{ field: string; message: string } | null>(null);
  const [status, setStatus] = useState('');
  const [sending, setSending] = useState(false);
  useDialogBusy(sending);

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const text = (name: string): string => {
      const value = fields.get(name);
      return typeof value === 'string' ? value : '';
    };
    const apiKey = text('apiKey');
    // The key belongs to this request alone: out of the field before anything else happens.
    const keyField = form.elements.namedItem('apiKey');
    if (keyField instanceof HTMLInputElement) keyField.value = '';
    if (sending) return;
    // The status line is the live region, so a refused field is heard as well as marked.
    const refuse = (field: string, message: string): void => {
      setProblem({ field, message });
      setStatus(`${message} Enter the key again to retry.`);
      const input = form.elements.namedItem(field);
      if (input instanceof HTMLElement) input.focus();
    };
    setStatus('');
    const draft = checkConnectionDraft({
      provider: text('provider').trim(),
      baseUrl: text('baseUrl').trim(),
      models: text('models'),
    });
    if (!draft.ok) {
      refuse(draft.field, draft.message);
      return;
    }
    if (!validApiKey(apiKey)) {
      refuse('apiKey', 'The key must be 8 to 4,096 characters, with no spaces.');
      return;
    }
    setProblem(null);
    setSending(true);
    try {
      const made = await props.register({
        provider: text('provider').trim(),
        baseUrl: text('baseUrl').trim(),
        models: draft.models,
        apiKey,
      });
      form.reset();
      props.onAdded(`Added ${made.provider}. It starts off: test it, then turn it on.`);
    } catch (error) {
      setStatus(
        `Could not add the connection. ${refusal(error, 'Check your connection and try again.')} Enter the key again to retry.`,
      );
    } finally {
      setSending(false);
    }
  }

  const provider = problemOf(id, problem, 'provider');
  const baseUrl = problemOf(id, problem, 'baseUrl');
  const models = problemOf(id, problem, 'models');
  const key = problemOf(id, problem, 'apiKey');
  return (
    <form
      aria-labelledby={props.titleId}
      className="grid gap-3"
      noValidate
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      <label className={SETTINGS_LABEL}>
        Provider
        <input
          className={SETTINGS_INPUT}
          name="provider"
          maxLength={63}
          autoComplete="off"
          required
          {...provider.attrs}
        />
      </label>
      <Problem id={id} field="provider" message={provider.message} />
      <label className={SETTINGS_LABEL}>
        Base URL
        <input
          className={SETTINGS_INPUT}
          name="baseUrl"
          type="url"
          maxLength={250}
          autoComplete="off"
          placeholder="https://api.example.com/v1"
          required
          {...baseUrl.attrs}
        />
      </label>
      <Problem id={id} field="baseUrl" message={baseUrl.message} />
      <label className={SETTINGS_LABEL}>
        Models, one per line
        <textarea
          className={`${SETTINGS_INPUT} min-h-20`}
          name="models"
          autoComplete="off"
          required
          {...models.attrs}
        />
      </label>
      <Problem id={id} field="models" message={models.message} />
      <label className={SETTINGS_LABEL}>
        API key
        <input
          className={SETTINGS_INPUT}
          name="apiKey"
          type="password"
          maxLength={4096}
          autoComplete="new-password"
          required
          {...key.attrs}
        />
      </label>
      <Problem id={id} field="apiKey" message={key.message} />
      <p className={HINT}>
        Relay stores the key encrypted and never shows it again, only its last four characters.
      </p>
      <p role="status" className="m-0 empty:hidden">
        {status}
      </p>
      <div className={DIALOG_ACTIONS}>
        <DialogCancel disabled={sending} />
        <Button type="submit" disabled={sending}>
          Add connection
        </Button>
      </div>
    </form>
  );
}

function ConnectionRow({
  connection,
  health,
}: {
  connection: ProviderConnection;
  health: string;
}): JSX.Element {
  const id = useId();
  const { test, setEnabled } = useConnectionActions(connection.id);
  const tested =
    test.data === undefined
      ? test.isError
        ? `Could not test the connection. ${refusal(test.error, 'Try again.')}`
        : ''
      : test.data.ok
        ? 'The stored key worked.'
        : "The provider refused the stored key or didn't answer.";
  return (
    <li className={PANEL_ROW}>
      <article aria-labelledby={`${id}-title`} className="grid min-w-0 gap-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h3 id={`${id}-title`} className="m-0 text-sm font-semibold">
            {connection.provider}
          </h3>
          <Badge tone={connection.enabled ? 'ok' : 'neutral'}>
            {connection.enabled ? 'On' : 'Off'}
          </Badge>
          <span className="text-sm text-fg-muted">Ends in {connection.keyLastFour}</span>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button
              variant="secondary"
              disabled={test.isPending}
              onClick={() => {
                test.mutate();
              }}
            >
              Test connection
            </Button>
            <Button
              variant="ghost"
              disabled={setEnabled.isPending}
              onClick={() => {
                setEnabled.mutate(!connection.enabled);
              }}
            >
              {connection.enabled ? 'Turn off' : 'Turn on'}
            </Button>
          </div>
        </div>
        <p className="m-0 font-mono text-xs text-fg-muted wrap-anywhere">
          <span className="sr-only">Base URL </span>
          <span>{connection.baseUrl}</span>
          <span aria-hidden="true"> · </span>
          <span className="sr-only">, models </span>
          <span>{connection.models.join(', ')}</span>
        </p>
        <p className="m-0 text-sm text-fg-muted">
          <span className="sr-only">Health: </span>
          <span>{health}</span>
          <span aria-hidden="true"> · </span>
          <span className="sr-only">, data: </span>
          <span>{dataControlsText(connection.dataControls)}</span>
        </p>
        <p role="status" className="m-0 text-sm empty:hidden">
          {test.isPending ? 'Testing…' : tested}
        </p>
        {setEnabled.isError && (
          <p role="alert" className="m-0 text-sm">
            Could not {connection.enabled ? 'turn off' : 'turn on'} the connection.{' '}
            {refusal(setEnabled.error, 'Try again.')}
          </p>
        )}
      </article>
    </li>
  );
}

function Connections(): JSX.Element {
  const { connections, register } = useProviderConnections();
  const titleId = useId();
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState('');
  // One polled read for every row, so a long list still costs one call per refresh.
  const health = useConnectionHealth((connections.data?.length ?? 0) > 0);
  const healthOf = (connectionId: string): string =>
    health.isError
      ? 'Health unavailable'
      : health.data === undefined
        ? 'Loading…'
        : connectionHealthText(
            health.data.connections.find((c) => c.connectionId === connectionId),
            health.data.breaker,
          );
  if (isForbidden(connections.error) || connections.data === undefined)
    return (
      <ConnectionsPanel>
        <div className={PANEL_PAD}>
          <SettingsReadState
            query={connections}
            forbidden="Only admins and owners manage provider connections."
            unavailable="Provider connections are unavailable in this environment."
          />
        </div>
      </ConnectionsPanel>
    );
  return (
    <ConnectionsPanel
      actions={
        <Button
          onClick={() => {
            setNotice('');
            setAdding(true);
          }}
        >
          <Plus {...ICON} />
          Connect a provider
        </Button>
      }
    >
      {connections.isError && (
        <div className={PANEL_PAD}>
          <SettingsReadState query={connections} />
        </div>
      )}
      {connections.data.length === 0 ? (
        <p className={`${PANEL_PAD} m-0`}>
          No connections yet. Add one to use your own provider key; it starts off until you turn it
          on.
        </p>
      ) : (
        <ul className={PANEL_LIST} role="list">
          {connections.data.map((connection) => (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              health={healthOf(connection.id)}
            />
          ))}
        </ul>
      )}
      <p role="status" className={`${PANEL_PAD} m-0 border-t border-border empty:hidden`}>
        {notice}
      </p>
      <PanelFormDialog
        open={adding}
        titleId={titleId}
        title="Add a connection"
        onClose={() => {
          setAdding(false);
        }}
      >
        <AddConnection
          titleId={titleId}
          register={register}
          onAdded={(message) => {
            setAdding(false);
            setNotice(message);
          }}
        />
      </PanelFormDialog>
    </ConnectionsPanel>
  );
}

function ConnectionsPanel(props: { actions?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <Panel
      titleId="ai-connections-title"
      title="Provider connections"
      flush
      actions={
        props.actions !== undefined && (
          <>
            <span className="hidden text-sm text-fg-muted md:inline">
              Keys are stored encrypted and never shown again
            </span>
            {props.actions}
          </>
        )
      }
    >
      {props.children}
    </Panel>
  );
}

/**
 * Admin > AI providers, routes, gateway keys and budgets (REQ-438 part one, REQ-415, REQ-423). Admin shows it only in production with
 * `RELAY_AI_GATEWAY` on; each half also needs its own api flag, and calls nothing without it.
 */
export function AiSettingsPage(props: { boot: FlagsResponse; writable: boolean }): JSX.Element {
  const { boot, writable } = props;
  return (
    <>
      <p className="m-0 max-w-prose">
        Bring your own provider keys for AI steps, and cap what they spend each month and each run.
      </p>
      {writable && flagOn(boot, 'RELAY_PROVIDER_CONNECTIONS') && (
        <Panel titleId="ai-setup-title" title="Getting started">
          <AiSetup />
        </Panel>
      )}
      {!flagOn(boot, 'RELAY_PROVIDER_CONNECTIONS') ? (
        <ConnectionsPanel>
          <p className={`${PANEL_PAD} m-0`}>
            Provider connections are off. Enable <code>RELAY_PROVIDER_CONNECTIONS</code> on the api,
            then restart it.
          </p>
        </ConnectionsPanel>
      ) : writable ? (
        <Connections />
      ) : (
        <ConnectionsPanel>
          <p className={`${PANEL_PAD} m-0`}>Only admins and owners manage provider connections.</p>
        </ConnectionsPanel>
      )}
      <Panel titleId="ai-routes-title" title="Routes">
        {flagOn(boot, 'RELAY_PROVIDER_CONNECTIONS') ? (
          <AiRoutes writable={writable} />
        ) : (
          <p className="m-0">
            Routes use provider connections, which are off. Enable{' '}
            <code>RELAY_PROVIDER_CONNECTIONS</code> on the api, then restart it.
          </p>
        )}
      </Panel>
      {flagOn(boot, 'RELAY_PROVIDER_CONNECTIONS') && (
        <Panel titleId="ai-run-routing-title" title="Routes for runs">
          <RunRouting writable={writable} secretsOn={flagOn(boot, 'RELAY_SECRETS')} />
        </Panel>
      )}
      {!flagOn(boot, 'RELAY_PROVIDER_CONNECTIONS') || !flagOn(boot, 'RELAY_GATEWAY_KEYS') ? (
        <Panel titleId="ai-gateway-keys-title" title="Gateway keys">
          <p className="m-0">
            Gateway keys are off. Enable <code>RELAY_GATEWAY_KEYS</code> with provider connections
            on the api, then restart it.
          </p>
        </Panel>
      ) : writable ? (
        <GatewayKeys />
      ) : (
        <Panel titleId="ai-gateway-keys-title" title="Gateway keys">
          <p className="m-0">Only admins and owners manage gateway keys.</p>
        </Panel>
      )}
      {flagOn(boot, 'RELAY_AI_BUDGETS') ? (
        <Budgets writable={writable} />
      ) : (
        <Panel titleId="ai-budgets-title" title="Budgets">
          <p className="m-0">
            Budgets are off. Enable <code>RELAY_AI_BUDGETS</code> on the api, then restart it.
          </p>
        </Panel>
      )}
    </>
  );
}
