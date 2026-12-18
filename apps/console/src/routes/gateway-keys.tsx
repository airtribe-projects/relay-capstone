import type { GatewayKey, GatewayKeyInput } from '@relay/contract';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type ReactNode,
  type SubmitEvent,
} from 'react';
import { ApiError } from '../api/api-fetch.js';
import { budgetDollars, dollarsToMicros } from '../app/ai-settings.js';
import { Button } from '../components/button.js';
import { ConfirmDialog } from '../components/confirm-dialog.js';
import { CopyButton } from '../components/copy-button.js';
import {
  DIALOG_ACTIONS,
  DialogCancel,
  PanelFormDialog,
  useDialogBusy,
} from '../components/form-dialog.js';
import { ICON, Plus } from '../components/icons.js';
import { Panel, PANEL_LIST, PANEL_PAD, PANEL_ROW } from '../components/panel.js';
import { Time } from '../components/time.js';
import { useGatewayKeys } from '../hooks/use-ai-settings.js';
import { useCredentialNavigationGuard } from '../hooks/use-credential-navigation-guard.js';
import {
  isForbidden,
  refusal,
  SETTINGS_INPUT,
  SETTINGS_LABEL,
  SettingsReadState,
} from './settings-controls.js';

/** The gateway's own limits (MAX_ACTIVE_GATEWAY_KEYS and GatewayKeyInput in the contract). */
const MAX_ROUTES = 20;
const MAX_BUDGET_MICROS = 1_000_000_000_000n;
const ROUTE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}\/[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/;
// eslint-disable-next-line no-control-regex -- the contract refuses C0, DEL and C1 controls
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
// Only the guard's fallback reads this: the page passes its own `busy` check.
const GATEWAY_KEY_MINT = { mutationKey: ['gateway-keys', 'mint'] } as const;

type Draft = { ok: true; input: GatewayKeyInput } | { ok: false; field: string; message: string };

/** The form's fields as the api's input, or the first field it would refuse and why. */
export function gatewayKeyDraft(fields: {
  label: string;
  routes: string;
  rpm: string;
  budget: string;
}): Draft {
  const label = fields.label.trim();
  if (label === '' || label.length > 100 || CONTROL.test(label))
    return { ok: false, field: 'label', message: 'Enter a label of 1 to 100 characters.' };
  const routes = fields.routes
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (routes.length === 0 || routes.length > MAX_ROUTES || !routes.every((r) => ROUTE.test(r)))
    return {
      ok: false,
      field: 'routes',
      message: `Enter 1 to ${String(MAX_ROUTES)} routes as connection/model, one per line.`,
    };
  if (new Set(routes).size !== routes.length)
    return { ok: false, field: 'routes', message: 'Each route may appear only once.' };
  const rpm = /^\d{1,5}$/.test(fields.rpm.trim()) ? Number(fields.rpm.trim()) : 0;
  if (rpm < 1 || rpm > 10_000)
    return { ok: false, field: 'rpm', message: 'Enter whole requests per minute, 1 to 10,000.' };
  const micros = dollarsToMicros(fields.budget);
  if (micros === null || BigInt(micros) > MAX_BUDGET_MICROS)
    return { ok: false, field: 'budget', message: 'Enter a monthly budget up to $1,000,000.' };
  return {
    ok: true,
    input: { label, routes, rpm_limit: rpm, monthly_budget_micros: micros },
  };
}

function MintForm(props: {
  titleId: string;
  mint: ReturnType<typeof useGatewayKeys>['mint'];
  onMinted: (key: string, label: string) => void;
  onSending: (sending: boolean) => void;
}): JSX.Element {
  const id = useId();
  const [status, setStatus] = useState('');
  const [invalid, setInvalid] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  useDialogBusy(sending);
  const { onSending } = props;
  useEffect(() => {
    onSending(sending);
    // A mint that answers closes the dialog and unmounts this form before its finally runs.
    return () => {
      onSending(false);
    };
  }, [onSending, sending]);

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (sending) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const text = (name: string): string => {
      const value = fields.get(name);
      return typeof value === 'string' ? value : '';
    };
    const draft = gatewayKeyDraft({
      label: text('label'),
      routes: text('routes'),
      rpm: text('rpm'),
      budget: text('budget'),
    });
    if (!draft.ok) {
      setInvalid(draft.field);
      setStatus(draft.message);
      const input = form.elements.namedItem(draft.field);
      if (input instanceof HTMLElement) input.focus();
      return;
    }
    setInvalid(null);
    setStatus('');
    setSending(true);
    try {
      const made = await props.mint(draft.input);
      form.reset();
      props.onMinted(made.key, made.label);
    } catch (error) {
      setStatus(
        `Could not mint the key. ${refusal(error, 'Check your connection and try again.')}`,
      );
    } finally {
      setSending(false);
    }
  }

  const field = (name: string) =>
    invalid === name ? { 'aria-invalid': true, 'aria-describedby': `${id}-status` } : {};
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
        Label
        <input
          className={SETTINGS_INPUT}
          name="label"
          maxLength={100}
          autoComplete="off"
          required
          {...field('label')}
        />
      </label>
      <label className={SETTINGS_LABEL}>
        Routes, one per line
        <textarea
          className={`${SETTINGS_INPUT} min-h-20`}
          name="routes"
          autoComplete="off"
          placeholder="connection/model"
          required
          {...field('routes')}
        />
      </label>
      <label className={SETTINGS_LABEL}>
        Requests per minute
        <input
          className={SETTINGS_INPUT}
          name="rpm"
          inputMode="numeric"
          defaultValue="60"
          required
          {...field('rpm')}
        />
      </label>
      <label className={SETTINGS_LABEL}>
        Monthly budget (dollars)
        <input
          className={SETTINGS_INPUT}
          name="budget"
          inputMode="decimal"
          autoComplete="off"
          required
          {...field('budget')}
        />
      </label>
      <p className="m-0 text-sm text-fg-muted">
        Each route must be served by one of this workspace&apos;s enabled connections. To change a
        key&apos;s routes or limits, mint a new one and revoke the old.
      </p>
      <p id={`${id}-status`} role="status" className="m-0 empty:hidden">
        {status}
      </p>
      <div className={DIALOG_ACTIONS}>
        <DialogCancel disabled={sending} />
        <Button type="submit" disabled={sending}>
          Mint key
        </Button>
      </div>
    </form>
  );
}

function Minted(props: { value: string; label: string; onDone: () => void }): JSX.Element {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <section
      aria-labelledby="minted-gateway-key"
      className="grid gap-2 rounded-control border border-border-strong bg-surface p-3"
    >
      <h3
        id="minted-gateway-key"
        ref={heading}
        tabIndex={-1}
        aria-describedby="minted-gateway-key-warning"
        className="m-0 text-base"
      >
        Gateway key minted
      </h3>
      <p id="minted-gateway-key-warning" className="m-0">
        Copy the key for {props.label} into the app&apos;s secret store now. You can only see it
        here once.
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <code className="break-all">{props.value}</code>
        <CopyButton value={props.value} label="Copy gateway key" />
      </div>
      <Button className="justify-self-start" onClick={props.onDone}>
        Done
      </Button>
    </section>
  );
}

function KeyRow(props: {
  gatewayKey: GatewayKey;
  revoking: boolean;
  onRevoke: (key: GatewayKey, button: HTMLButtonElement) => void;
}): JSX.Element {
  const id = useId();
  const key = props.gatewayKey;
  return (
    <li className={PANEL_ROW}>
      <article aria-labelledby={`${id}-title`} className="grid min-w-0 gap-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h3 id={`${id}-title`} className="m-0 text-sm font-semibold">
            {key.label}
          </h3>
          <span className="text-sm text-fg-muted">
            <span className="sr-only">Spent this month: </span>
            <span>
              {budgetDollars(key.spent_this_month_micros)} of{' '}
              {budgetDollars(key.monthly_budget_micros)}
            </span>
          </span>
          {key.revoked_at === null && (
            <Button
              variant="ghost"
              className="ml-auto"
              disabled={props.revoking}
              onClick={(event) => {
                props.onRevoke(key, event.currentTarget);
              }}
            >
              Revoke <span className="sr-only">{key.label}</span>
            </Button>
          )}
        </div>
        <p className="m-0 text-sm text-fg-muted wrap-anywhere">
          <span className="sr-only">Routes: </span>
          <span className="font-mono text-xs">{key.routes.join(', ')}</span>
          <span aria-hidden="true"> · </span>
          <span className="sr-only">, rate limit: </span>
          <span>{key.rpm_limit} per minute</span>
          <span aria-hidden="true"> · </span>
          <span>
            Created <Time value={key.created_at} />
          </span>
          {key.revoked_at !== null && (
            <>
              <span aria-hidden="true"> · </span>
              <span>
                Revoked <Time value={key.revoked_at} />
              </span>
            </>
          )}
        </p>
      </article>
    </li>
  );
}

/**
 * Admin > AI > Gateway keys (REQ-423 part three): keys an app outside Relay uses to call the
 * gateway on this workspace's connections. The minted key lives only in this component's state.
 */
export function GatewayKeys(): JSX.Element {
  const { keys, mint, revoke, refresh } = useGatewayKeys();
  const [minted, setMinted] = useState<{ key: string; label: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [minting, setMinting] = useState(false);
  // A mint closes the dialog onto the minted key, which takes focus; Cancel goes back to the button.
  const [returnFocus, setReturnFocus] = useState(true);
  const titleId = useId();
  const mintButton = useRef<HTMLButtonElement>(null);
  // Done hands focus to the mint button once the render that enables it has committed.
  const focusMint = useRef(false);
  useEffect(() => {
    if (!focusMint.current || minted !== null) return;
    focusMint.current = false;
    mintButton.current?.focus();
  }, [minted]);
  // Leaving while a mint is in flight or its key is on screen loses the only copy.
  const holding = useRef(false);
  useEffect(() => {
    holding.current = sending || minted !== null;
  }, [sending, minted]);
  const busy = useCallback(() => holding.current, []);
  const confirmLeaving = useCallback(
    () =>
      !holding.current ||
      window.confirm(
        "A gateway key is still being minted or hasn't been copied. If you leave now, you can't see it again. Leave anyway?",
      ),
    [],
  );
  useCredentialNavigationGuard(GATEWAY_KEY_MINT, confirmLeaving, busy);
  const [revoking, setRevoking] = useState<GatewayKey | null>(null);
  const [status, setStatus] = useState('');
  const statusId = useId();
  const returnTo = useRef<HTMLButtonElement | null>(null);
  // After a failed revoke, focus waits for the render that enables the button again: a
  // disabled button ignores focus(), and on a busy machine a frame can come first (#996).
  const refocus = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (revoke.isPending || refocus.current === null) return;
    refocus.current.focus();
    refocus.current = null;
  }, [revoke.isPending, status]);
  if (isForbidden(keys.error) || keys.data === undefined)
    return (
      <GatewayKeysPanel>
        <div className={PANEL_PAD}>
          <SettingsReadState
            query={keys}
            forbidden="Only admins and owners manage gateway keys."
            unavailable="Gateway keys are unavailable in this environment."
          />
        </div>
      </GatewayKeysPanel>
    );
  return (
    <GatewayKeysPanel
      actions={
        <Button
          ref={mintButton}
          variant="secondary"
          // The key on screen is the only copy: a second mint waits until it is put away.
          disabled={minted !== null}
          onClick={() => {
            setReturnFocus(true);
            setMinting(true);
          }}
        >
          <Plus {...ICON} />
          Mint a key
        </Button>
      }
    >
      {keys.isError && (
        <div className={PANEL_PAD}>
          <SettingsReadState query={keys} />
        </div>
      )}
      {minted !== null && (
        <div className={`${PANEL_PAD} border-b border-border`}>
          <Minted
            value={minted.key}
            label={minted.label}
            onDone={() => {
              setMinted(null);
              focusMint.current = true;
            }}
          />
        </div>
      )}
      {keys.data.length === 0 ? (
        <p className={`${PANEL_PAD} m-0`}>No gateway keys yet.</p>
      ) : (
        <ul className={PANEL_LIST} role="list">
          {keys.data.map((key) => (
            <KeyRow
              key={key.id}
              gatewayKey={key}
              revoking={revoke.isPending}
              onRevoke={(chosen, button) => {
                returnTo.current = button;
                setStatus('');
                setRevoking(chosen);
              }}
            />
          ))}
        </ul>
      )}
      <p
        id={statusId}
        role="status"
        tabIndex={-1}
        className={`${PANEL_PAD} m-0 border-t border-border empty:hidden`}
      >
        {status}
      </p>
      <PanelFormDialog
        open={minting}
        titleId={titleId}
        title="Mint a gateway key"
        returnFocus={returnFocus}
        onClose={() => {
          setMinting(false);
        }}
      >
        <MintForm
          titleId={titleId}
          mint={mint}
          onSending={setSending}
          onMinted={(key, label) => {
            setReturnFocus(false);
            setMinting(false);
            setMinted({ key, label });
          }}
        />
      </PanelFormDialog>
      <ConfirmDialog
        copy={
          revoking === null
            ? null
            : {
                title: `Revoke ${revoking.label}?`,
                description:
                  "Calls with this key stop on their next request. A revoked key can't be restored; the app needs a new one.",
                confirm: 'Revoke',
                destructive: true,
              }
        }
        onCancel={() => {
          setRevoking(null);
          returnTo.current?.focus();
        }}
        onConfirm={() => {
          if (revoking === null) return;
          const { id, label } = revoking;
          const button = returnTo.current;
          setRevoking(null);
          const focusStatus = (): void => {
            requestAnimationFrame(() => {
              document.getElementById(statusId)?.focus();
            });
          };
          revoke.mutate(id, {
            onSuccess: () => {
              setStatus(`Revoked ${label}.`);
              focusStatus();
            },
            onError: (error) => {
              if (error instanceof ApiError && error.status === 404) {
                void refresh();
                setStatus(`${label} no longer exists.`);
                focusStatus();
                return;
              }
              setStatus(`Could not revoke ${label}. ${refusal(error, 'Try again.')}`);
              refocus.current = button;
            },
          });
        }}
      />
    </GatewayKeysPanel>
  );
}

function GatewayKeysPanel(props: { actions?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <Panel titleId="ai-gateway-keys-title" title="Gateway keys" flush actions={props.actions}>
      {props.children}
    </Panel>
  );
}
