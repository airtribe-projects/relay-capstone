import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState, type JSX, type ReactNode } from 'react';
import { ApiError } from '../api/api-fetch.js';
import { useAnnounce } from '../app/announcer.js';
import { clearTwoStepSkip } from '../app/two-step-prompt.js';
import { Button } from '../components/button.js';
import { CodeBoxes } from '../components/code-boxes.js';
import { PageHeader } from '../components/page-header.js';
import { StepStrip } from '../components/step-strip.js';
import { useAccount } from '../hooks/use-account.js';
import { SETTINGS_INPUT, SETTINGS_LABEL, SettingsReadState } from './settings-controls.js';
import { EnrolmentKey, useTwoStepSetup, why } from './two-step-flow.js';

const STEPS = ['Why', 'Scan', 'Confirm', 'Done'] as const;
type Step = 0 | 1 | 2 | 3;

/** Opens the place the person came from, an in-app address only. */
export function leaveTo(from: string | undefined): string {
  return from !== undefined && from.startsWith('/') && !from.startsWith('//') ? from : '/';
}

/** One step's body: its heading takes focus when the step opens, so a reader hears where they are. */
function StepBody(props: {
  title: string;
  focus: boolean;
  onSubmit?: () => void;
  children: ReactNode;
}): JSX.Element {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (props.focus) heading.current?.focus();
  }, [props.focus]);
  const inner = (
    <>
      <h2 ref={heading} tabIndex={-1} className="m-0 text-lg outline-none">
        {props.title}
      </h2>
      {props.children}
    </>
  );
  const onSubmit = props.onSubmit;
  if (onSubmit === undefined) return <div className="step-slide grid gap-4">{inner}</div>;
  return (
    <form
      aria-label={props.title}
      className="step-slide grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {inner}
    </form>
  );
}

function Guide({
  required,
  focusOnShow,
  onLeave,
  onSkip,
}: {
  required: boolean;
  focusOnShow: boolean;
  onLeave: () => void;
  onSkip: (() => void) | undefined;
}): JSX.Element {
  const flow = useTwoStepSetup();
  const cache = useQueryClient();
  const announce = useAnnounce();
  const [step, setStep] = useState<Step>(0);
  const [moved, setMoved] = useState(focusOnShow);
  const [password, setPassword] = useState('');
  const go = (next: Step): void => {
    setMoved(true);
    setStep(next);
    announce('two-step-guide', `Step ${String(next + 1)} of 4: ${STEPS[next]}`, { now: true });
  };
  const restart = (): void => {
    if (flow.confirm.isPending) return;
    flow.startAgain();
    go(0);
  };
  const buttons = 'flex flex-wrap items-center gap-2';
  // Turned on in another tab: Continue would only repeat the refusal, so end on Done.
  const onElsewhere =
    step === 0 &&
    flow.startError instanceof ApiError &&
    flow.startError.code === 'totp_already_enabled';
  const shown: Step = onElsewhere ? 3 : step;

  return (
    <section
      aria-label="Two-step set-up"
      className="mx-auto grid w-full max-w-xl overflow-hidden rounded-control border border-border bg-surface shadow-card"
    >
      <StepStrip label="Set-up progress" steps={STEPS} at={shown} />
      <div key={shown} className="grid gap-4 p-4 sm:p-6">
        {shown === 0 && (
          <StepBody
            title="Why two-step"
            focus={moved}
            onSubmit={() => {
              void flow.start(password).then((started) => {
                if (!started) return;
                setPassword('');
                go(1);
              });
            }}
          >
            <p className="m-0">
              Two-step sign-in asks for a 6-digit code from an authenticator app after your
              password, so a leaked password alone can't open your account.
            </p>
            <p className="m-0 font-semibold">
              {required
                ? 'Required: an organization you share requires it.'
                : 'Optional: you can skip it now and set it up later from your Account page.'}
            </p>
            <label className={SETTINGS_LABEL}>
              Current password
              <input
                type="password"
                className={SETTINGS_INPUT}
                autoComplete="current-password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                }}
              />
            </label>
            <div className={buttons}>
              <Button type="submit" variant="primary" disabled={password === '' || flow.starting}>
                {flow.starting ? 'Starting...' : 'Continue'}
              </Button>
              {!required && onSkip !== undefined && (
                <Button variant="ghost" onClick={onSkip}>
                  Skip for now
                </Button>
              )}
            </div>
            {flow.startError !== null && <p role="alert">{why(flow.startError)}</p>}
          </StepBody>
        )}
        {step === 1 && flow.enrolment !== null && (
          <StepBody
            title="Add Relay to your authenticator app"
            focus
            onSubmit={() => {
              go(2);
            }}
          >
            <p className="m-0">
              Scan the QR code with your authenticator app. On this device,{' '}
              <a href={flow.enrolment.otpauth_uri}>open it in the app</a> or type the key instead.
            </p>
            <EnrolmentKey enrolment={flow.enrolment} />
            <div className={buttons}>
              <Button type="submit" variant="primary">
                It’s added
              </Button>
              <Button variant="ghost" disabled={flow.confirm.isPending} onClick={restart}>
                Back
              </Button>
            </div>
          </StepBody>
        )}
        {step === 2 && (
          <StepBody
            title="Enter the code from the app"
            focus
            onSubmit={() => {
              flow.finish(() => {
                // Pages refused for the missing two-step read again, now without a reload.
                void cache.invalidateQueries();
                go(3);
              });
            }}
          >
            <CodeBoxes label="Code from the app" value={flow.code} onChange={flow.setCode} />
            <div className={buttons}>
              {flow.lapsed ? (
                <Button variant="primary" disabled={flow.confirm.isPending} onClick={restart}>
                  Start again
                </Button>
              ) : (
                <Button type="submit" variant="primary" disabled={!flow.ready}>
                  {flow.confirm.isPending ? 'Checking...' : 'Turn on two-step'}
                </Button>
              )}
              <Button
                variant="ghost"
                disabled={flow.confirm.isPending}
                onClick={() => {
                  flow.setCode('');
                  go(1);
                }}
              >
                Back
              </Button>
            </div>
            {flow.lapsed ? (
              <p role="alert">
                This set-up has expired. Start again with your password for a new key.
              </p>
            ) : (
              flow.error !== null && <p role="alert">{why(flow.error)}</p>
            )}
          </StepBody>
        )}
        {shown === 3 && (
          <StepBody title="Two-step is on" focus>
            <p className="m-0">Next time you sign in, Relay asks for a code from your app.</p>
            <div>
              <Button variant="primary" onClick={onLeave}>
                Continue
              </Button>
            </div>
          </StepBody>
        )}
      </div>
    </section>
  );
}

/**
 * Guided two-step set-up (REQ-799): why, scan, confirm, done, one step at a time. `onSkip` is
 * offered only to someone whose organizations don't require it.
 */
export function TwoStepGuide({
  onLeave,
  onSkip,
  required,
  focusOnShow = false,
}: {
  onLeave: () => void;
  onSkip?: () => void;
  focusOnShow?: boolean;
  /** A refusal can require it even where the account alone doesn't say so. */
  required?: boolean;
}): JSX.Element {
  const titleId = useId();
  const account = useAccount();
  const data = account.data;
  // Latched, so the account re-read after confirming doesn't swap Done for "already on".
  const [guiding, setGuiding] = useState(false);
  if (!guiding && data?.has_password === true && !data.totp_enabled) setGuiding(true);

  return (
    <>
      <PageHeader titleId={titleId} eyebrow="Account" title="Set up two-step sign-in" />
      <p className="mt-0 mb-4 text-fg-muted">
        Add a code from an authenticator app to your password sign-in.
      </p>
      {data === undefined ? (
        <SettingsReadState query={account} />
      ) : data === null ? (
        <p>Two-step sign-in needs a Relay version with accounts.</p>
      ) : guiding ? (
        <Guide
          required={required === true || data.totp_required}
          focusOnShow={focusOnShow}
          onLeave={onLeave}
          onSkip={onSkip}
        />
      ) : data.totp_enabled ? (
        <p>
          Two-step is already on for this account.{' '}
          <a href="#/settings/account">Open your account page</a> to manage it.
        </p>
      ) : (
        <p>
          Two-step adds a code to password sign-in. This account signs in with a provider only, so{' '}
          <a href="#/settings/account">set a password on your account page</a> first.
        </p>
      )}
    </>
  );
}

/** `#/two-step` (REQ-799): Continue, or Skip for someone it's optional for, goes back to `from`. */
export function TwoStepGuidePage({ from }: { from: string | undefined }): JSX.Element {
  const router = useRouter();
  const id = useAccount().data?.id;
  // Opened on purpose, so a skip on this browser no longer holds back the next sign-in's ask.
  useEffect(() => {
    if (id !== undefined) clearTwoStepSkip(id);
  }, [id]);
  const leave = (): void => {
    router.history.push(leaveTo(from));
  };
  return <TwoStepGuide onLeave={leave} onSkip={leave} />;
}
