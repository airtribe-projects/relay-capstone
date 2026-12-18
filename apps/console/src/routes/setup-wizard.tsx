import type { SetupInviteReceipt, SetupResponse, SetupWrite } from '@relay/contract/setup';
import type { AuthMethods, SessionView } from '@relay/contract';
import { useRouter } from '@tanstack/react-router';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type ReactNode,
  type SubmitEvent,
} from 'react';
import { ApiError } from '../api/api-fetch.js';
import { Badge } from '../components/badge.js';
import { Button } from '../components/button.js';
import { CopyButton } from '../components/copy-button.js';
import { ErrorBanner } from '../components/error-banner.js';
import { FIELD_BOX, FIELD_LABEL } from '../components/field.js';
import { StepStrip } from '../components/step-strip.js';
import { Time } from '../components/time.js';
import { multiTenancyEnabled, useBootFlags } from '../hooks/use-profile.js';
import { useSetupInvite, useWorkspaceSetup } from '../hooks/use-workspace-setup.js';
import { WorkspaceSetup } from './setup-context.js';

type Progress = NonNullable<SetupResponse['progress']>;
type WithoutVersion<T> = T extends SetupWrite ? Omit<T, 'version'> : never;
type Command = WithoutVersion<SetupWrite>;
type WizardStep = Exclude<Progress['step'], 'complete'>;

const STEPS: readonly WizardStep[] = ['name', 'sign_in', 'invite', 'workflow'];
// Short tab names, as the preview's strip, so four fit one row of the 520 px panel.
const STEP_NAMES = ['Workspace', 'Sign-in', 'Teammates', 'First workflow'];

export function EnabledSetup({
  methods,
  session,
  children,
}: {
  methods: AuthMethods;
  session: SessionView;
  children: ReactNode;
}): JSX.Element {
  const router = useRouter();
  const boot = useBootFlags();
  // Which way the last move went, so the next step slides in from that side.
  const [back, setBack] = useState(false);
  const { status, change } = useWorkspaceSetup(session.user.id, (workflowId) => {
    void router.navigate({ to: '/workflows/$workflowId/builder', params: { workflowId } });
  });

  if (status.data === undefined || status.isError) {
    return (
      <>
        {status.isError && (
          <ErrorBanner error={status.error} onRetry={() => void status.refetch()} />
        )}
        {children}
      </>
    );
  }
  const { name, progress } = status.data;
  if (progress === null) {
    return <WorkspaceSetup value={{ name, pending: false }}>{children}</WorkspaceSetup>;
  }

  const submit = (command: Command) => {
    setBack(command.action === 'back');
    change.mutate({ ...command, version: progress.version });
  };
  if (!progress.paused && progress.step !== 'complete') {
    return (
      <Wizard
        key={progress.step}
        step={progress.step}
        name={name}
        method={session.method}
        local={methods.local}
        oidc={methods.oidc}
        // The api takes invites with OIDC or SAML, which verify the invitee's email, or in multi-tenancy.
        invites={methods.oidc || methods.saml === true || multiTenancyEnabled(boot)}
        pending={change.isPending}
        error={change.error}
        back={back}
        submit={submit}
      />
    );
  }
  return (
    <WorkspaceSetup
      value={{
        name,
        pending: change.isPending,
        ...(progress.paused
          ? {
              resume: () => {
                submit({ action: 'resume' });
              },
            }
          : {}),
      }}
    >
      {/* A 409 here means another tab paused or finished setup; the refetch already shows that. */}
      {change.error !== null &&
        !(change.error instanceof ApiError && change.error.status === 409) && (
          <ErrorBanner error={change.error} />
        )}
      {children}
    </WorkspaceSetup>
  );
}

/** Each step's own question, as the app preview titles them (D-3360). */
const STEP_TITLES: Readonly<Record<WizardStep, string>> = {
  name: 'Name your workspace',
  sign_in: 'How will people sign in?',
  invite: 'Invite teammates',
  workflow: 'Pick a first workflow',
};

function Wizard({
  step,
  name,
  method,
  local,
  oidc,
  invites,
  pending,
  error,
  back,
  submit,
}: {
  step: WizardStep;
  name: string;
  method: SessionView['method'];
  local: boolean;
  oidc: boolean;
  invites: boolean;
  pending: boolean;
  error: Error | null;
  back: boolean;
  submit: (command: Command) => void;
}): JSX.Element {
  const title = useRef<HTMLHeadingElement>(null);
  const [issuing, setIssuing] = useState(false);
  const [choice, setChoice] = useState<'showcase' | 'blank'>('showcase');
  useEffect(() => {
    title.current?.focus();
  }, []);
  const busy = pending || issuing;
  const ids = useId();

  function next(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (step === 'name') {
      const value = new FormData(event.currentTarget).get('name');
      if (typeof value === 'string') submit({ action: 'name', name: value });
    } else if (step === 'sign_in') submit({ action: 'check_sign_in' });
    else if (step === 'invite') submit({ action: 'continue' });
    else submit({ action: 'finish', choice });
  }

  return (
    <section
      aria-label="Set up your workspace"
      className="mx-auto grid w-full max-w-130 overflow-hidden rounded-control border border-border bg-surface sm:mt-6"
    >
      <StepStrip label="Setup progress" steps={STEP_NAMES} at={STEPS.indexOf(step)} />
      {/* Keyed by step, as the wizard itself is, so each step slides in on its own. */}
      <div
        key={step}
        className="step-slide grid gap-3.5 p-4 sm:p-6"
        {...(back ? { 'data-direction': 'back' } : {})}
      >
        <h1 id={`${ids}-title`} className="m-0 text-xl font-semibold" tabIndex={-1} ref={title}>
          {STEP_TITLES[step]}
        </h1>
        {error !== null && <ErrorBanner error={error} />}
        {/* The invite form is its own form, so it sits outside the step's. */}
        {step === 'invite' &&
          (invites ? (
            <SetupInvite disabled={pending} onBusy={setIssuing} />
          ) : (
            <p className="m-0 text-sm text-fg-muted">
              Teammate invitations require OIDC or SAML sign-in, or a multi-tenant install.
            </p>
          ))}
        <form aria-labelledby={`${ids}-title`} className="grid gap-3.5" onSubmit={next}>
          {step === 'name' && (
            <>
              <label className={FIELD_LABEL}>
                Workspace name
                <input
                  className={FIELD_BOX}
                  name="name"
                  aria-describedby={`${ids}-name-hint`}
                  defaultValue={name}
                  required
                  maxLength={120}
                  disabled={pending}
                />
              </label>
              <p id={`${ids}-name-hint`} className="m-0 text-xs text-fg-subtle">
                People see this name in the sidebar.
              </p>
            </>
          )}
          {step === 'sign_in' && <SignInMethods method={method} local={local} oidc={oidc} />}
          {step === 'workflow' && (
            <div role="radiogroup" aria-label="First workflow" className="grid gap-2">
              {CHOICES.map((option) => (
                <label
                  key={option.value}
                  className="flex cursor-pointer items-start gap-2.5 rounded-control border border-border p-3 text-sm has-checked:border-accent has-checked:bg-accent-subtle"
                >
                  <input
                    type="radio"
                    name="choice"
                    className="mt-1"
                    checked={choice === option.value}
                    disabled={pending}
                    onChange={() => {
                      setChoice(option.value);
                    }}
                  />
                  <span className="grid gap-0.5">
                    <span className="font-medium text-fg">{option.label}</span>
                    <span className="text-xs text-fg-muted">{option.help}</span>
                  </span>
                </label>
              ))}
            </div>
          )}
          <footer className="flex flex-wrap items-center justify-between gap-2">
            {step !== 'name' && (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  submit({ action: 'back' });
                }}
              >
                Back
              </Button>
            )}
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  submit({ action: 'skip' });
                }}
              >
                Skip setup for now
              </Button>
              <Button type="submit" disabled={busy}>
                {step === 'workflow' ? 'Finish setup' : 'Continue'}
              </Button>
            </div>
          </footer>
        </form>
      </div>
    </section>
  );
}

const CHOICES = [
  {
    value: 'showcase',
    label: 'Start with a featured workflow',
    help: 'A short sample that branches on a condition and waits, so you can run it right away.',
  },
  {
    value: 'blank',
    label: 'Start with a blank workflow',
    help: 'An empty draft with a manual trigger. Add steps in the builder.',
  },
] as const;

/** The ways in, as the preview lists them, with the one this owner used marked (D-3360). */
function SignInMethods({
  method,
  local,
  oidc,
}: {
  method: SessionView['method'];
  local: boolean;
  oidc: boolean;
}): JSX.Element {
  const rows = [
    { key: 'local', name: 'Email and password', on: local },
    { key: 'oidc', name: 'Single sign-on (OIDC)', on: oidc },
  ] as const;
  return (
    <>
      <p className="m-0 text-sm text-fg-muted">
        Check the way you signed in works before you invite anyone. Change methods in the
        server&apos;s environment.
      </p>
      <ul aria-label="Sign-in methods" className="m-0 grid list-none gap-2 p-0">
        {rows.map((row) => (
          <li
            key={row.key}
            className={`flex flex-wrap items-center justify-between gap-2 rounded-control border px-3 py-2.5 text-sm ${row.key === method ? 'border-accent bg-accent-subtle' : 'border-border'}`}
          >
            <span className="font-medium text-fg">{row.name}</span>
            {row.key === method ? (
              <Badge tone="ok">You signed in with this</Badge>
            ) : (
              <Badge tone="neutral">{row.on ? 'Available' : 'Not set up'}</Badge>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function SetupInvite({
  disabled,
  onBusy,
}: {
  disabled: boolean;
  onBusy: (busy: boolean) => void;
}): JSX.Element {
  const [issued, setIssued] = useState<SetupInviteReceipt | null>(null);
  const visit = useRef<AbortController | null>(null);
  useEffect(() => {
    const start = () => {
      visit.current ??= new AbortController();
    };
    const end = () => {
      visit.current?.abort();
      visit.current = null;
    };
    const hide = () => {
      end();
      setIssued(null);
    };
    start();
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', start);
    return () => {
      end();
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', start);
    };
  }, []);
  const issue = useSetupInvite({
    signal: () => visit.current?.signal,
    issued: setIssued,
    busy: onBusy,
  });

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const email = fields.get('email');
    const role = fields.get('role');
    if (
      typeof email !== 'string' ||
      (role !== 'viewer' && role !== 'editor' && role !== 'approver' && role !== 'admin')
    )
      return;
    issue.mutate({ email, role });
  }

  return (
    <>
      {issue.error !== null && <ErrorBanner error={issue.error} />}
      {issued === null ? (
        <form className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]" onSubmit={submit}>
          <label className={FIELD_LABEL}>
            Invite email
            <input
              className={FIELD_BOX}
              name="email"
              type="email"
              required
              maxLength={254}
              disabled={disabled || issue.isPending}
            />
          </label>
          <label className={FIELD_LABEL}>
            Invite role
            <select className={FIELD_BOX} name="role" disabled={disabled || issue.isPending}>
              <option value="viewer">Viewer</option>
              <option value="editor">Editor</option>
              <option value="approver">Approver</option>
              <option value="admin">Admin</option>
            </select>
          </label>
          <div className="sm:col-span-2">
            <Button type="submit" variant="secondary" disabled={disabled || issue.isPending}>
              Create invitation
            </Button>
          </div>
        </form>
      ) : (
        <div className="grid gap-2" role="status">
          <p className="m-0 text-sm">
            Share this token privately with the invitee. It expires{' '}
            <Time value={issued.expires_at} />.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              className={`${FIELD_BOX} min-w-0 flex-1 font-mono text-xs`}
              aria-label="Invitation token"
              value={issued.token}
              readOnly
            />
            <CopyButton label="Copy invitation token" value={issued.token} />
            <Button
              variant="secondary"
              onClick={() => {
                setIssued(null);
              }}
            >
              Dismiss token
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
