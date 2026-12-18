import type { Account } from '@relay/contract';
import { useEffect, useId, useRef, useState, type JSX } from 'react';
import { Button } from '../components/button.js';
import { useTotp } from '../hooks/use-account.js';
import { SETTINGS_INPUT, SETTINGS_LABEL } from './settings-controls.js';
import { CODE, CodeField, digits, EnrolmentKey, useTwoStepSetup, why } from './two-step-flow.js';

function TurnOff(): JSX.Element {
  const { disable } = useTotp();
  const [code, setCode] = useState('');
  const ready = CODE.test(digits(code)) && !disable.isPending;
  return (
    <form
      aria-label="Turn off two-step"
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready)
          disable.mutate(digits(code), {
            onSettled: () => {
              setCode('');
            },
          });
      }}
    >
      <p className="m-0">
        Two-step is on. Sign-in asks for a code from your authenticator app after the password.
      </p>
      <CodeField label="Current code, to turn it off" value={code} onChange={setCode} />
      <div>
        <Button type="submit" variant="secondary" disabled={!ready}>
          {disable.isPending ? 'Turning off...' : 'Turn off two-step'}
        </Button>
      </div>
      {disable.error !== null && <p role="alert">{why(disable.error)}</p>}
    </form>
  );
}

function TurnOn(): JSX.Element {
  const flow = useTwoStepSetup();
  const { enrolment, code, setCode } = flow;
  const [password, setPassword] = useState('');
  const steps = useId();
  const stepsLead = useRef<HTMLParagraphElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const shown = useRef<boolean | null>(null);
  // Focus follows the step: to the instructions when the key appears, back to the password
  // when set-up is cancelled or lapses, so nobody is left on a button that is gone.
  useEffect(() => {
    const now = enrolment !== null;
    if (shown.current !== null && shown.current !== now) {
      (now ? stepsLead.current : passwordField.current)?.focus();
    }
    shown.current = now;
  }, [enrolment]);

  if (enrolment === null) {
    return (
      <form
        aria-label="Set up two-step"
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void flow.start(password).then((started) => {
            if (started) setPassword('');
          });
        }}
      >
        <p className="m-0">
          Two-step is off. Turn it on to ask for a code from an authenticator app at sign-in.
        </p>
        <label className={SETTINGS_LABEL}>
          Current password
          <input
            ref={passwordField}
            type="password"
            className={SETTINGS_INPUT}
            autoComplete="current-password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
            }}
          />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" disabled={password === '' || flow.starting}>
            {flow.starting ? 'Starting...' : 'Set up two-step'}
          </Button>
          <a href="#/two-step">Use the guided set-up</a>
        </div>
        {flow.startError !== null && <p role="alert">{why(flow.startError)}</p>}
      </form>
    );
  }

  return (
    <form
      aria-label="Confirm two-step"
      aria-describedby={steps}
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        flow.finish();
      }}
    >
      <p ref={stepsLead} tabIndex={-1} className="m-0 font-semibold outline-none">
        Finish setting up two-step
      </p>
      <ol id={steps} className="m-0 grid gap-1 pl-4">
        <li>
          Scan the code with your authenticator app. On this device,{' '}
          <a href={enrolment.otpauth_uri}>open it in the app</a> or type the key instead.
        </li>
        <li>Enter the 6-digit code the app shows.</li>
      </ol>
      <EnrolmentKey enrolment={enrolment} />
      <CodeField label="Code from the app" value={code} onChange={setCode} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={!flow.ready}>
          {flow.confirm.isPending ? 'Checking...' : 'Turn on two-step'}
        </Button>
        <Button variant="ghost" disabled={flow.confirm.isPending} onClick={flow.startAgain}>
          {flow.lapsed ? 'Start again' : 'Cancel'}
        </Button>
      </div>
      {flow.lapsed ? (
        <p role="alert">This set-up has expired. Start again with your password for a new key.</p>
      ) : (
        flow.error !== null && <p role="alert">{why(flow.error)}</p>
      )}
    </form>
  );
}

/** Account > Two-step (REQ-725): set up an authenticator app, or turn it off with a code. */
export function TwoStepCard({ account }: { account: Account }): JSX.Element {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const was = useRef(account.totp_enabled);
  // Turning it on or off swaps the card's form, so focus moves to the card's heading.
  useEffect(() => {
    if (was.current !== account.totp_enabled) heading.current?.focus();
    was.current = account.totp_enabled;
  }, [account.totp_enabled]);
  // Drawn inside the account page's "Password and two-step sign-in" panel (D-2485).
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
        <div className="min-w-0">
          <h3
            id={`${id}-h`}
            ref={heading}
            tabIndex={-1}
            className="m-0 text-sm font-semibold outline-none"
          >
            Two-step sign-in
          </h3>
          <p className="m-0 text-sm text-fg-muted">Authenticator app (TOTP)</p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-control border border-border bg-subtle px-1.5 text-xs">
          <span
            aria-hidden="true"
            className={`size-1.5 rounded-control ${account.totp_enabled ? 'bg-success-solid' : 'bg-fg-subtle'}`}
          />
          {account.totp_enabled ? 'On' : 'Off'}
        </span>
      </div>
      {account.totp_enabled && account.totp_required ? (
        // Single mode, or an org shared with others: the api refuses to turn it off.
        <p className="m-0">
          Two-step is on, and it has to stay on: this install, or an organization you share with
          others, requires it for password sign-in.
        </p>
      ) : account.totp_enabled ? (
        <TurnOff />
      ) : account.has_password ? (
        <>
          {account.totp_required && (
            <p className="m-0 font-semibold">
              Required: this install, or an organization you share with others, asks for it.
            </p>
          )}
          <TurnOn />
        </>
      ) : (
        <p className="m-0">
          Two-step adds a code to password sign-in. This account signs in with a provider only, so
          set a password above first.
        </p>
      )}
    </div>
  );
}
