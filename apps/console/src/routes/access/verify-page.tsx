import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import { useAccessActions, useCaptchaSiteKey } from '../../hooks/use-access.js';
import { Button, buttonClass } from '../../components/button.js';
import { Check, ICON, Workflow } from '../../components/icons.js';
import { BigCheck, Envelope } from './access-marks.js';
import { AuthCallout } from './auth-callout.js';
import { TurnstileCheck } from './turnstile-check.js';
import { useEntrance } from '../../motion/use-entrance.js';
import { AccessLayout, failureText, forgetToken } from './access-shared.js';

/** The api throttles resends too; this only stops a double click sending two (REQ-721). */
export const RESEND_COOLDOWN_S = 60;

/** `#/verify?email=…`: after sign-up, "check your inbox" with a resend on a cooldown. */
export function CheckInboxPage(props: {
  email: string | null;
  fromInvite?: boolean;
  justSent?: boolean;
  /** Back to the sign-up form this page replaced; the address is the same, so no hashchange. */
  onChangeAddress?: () => void;
}): JSX.Element {
  const actions = useAccessActions();
  // The api lets a resend through 60 s after a send, so only a page opened by one counts down.
  const [wait, setWait] = useState(
    props.email !== null && props.justSent === true ? RESEND_COOLDOWN_S : 0,
  );
  const [status, setStatus] = useState('');
  // A resend sends email, so with a site key the api wants a solved check (REQ-724, D-3591).
  const siteKey = useCaptchaSiteKey();
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaRound, setCaptchaRound] = useState(0);
  const captchaUnavailable = useCallback(() => {
    setStatus("The security check didn't load. Reload the page to try again.");
  }, []);

  useEffect(() => {
    if (wait === 0) return;
    const timer = window.setTimeout(() => {
      setWait((w) => w - 1);
    }, 1000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [wait]);

  const resend = (): void => {
    if (props.email === null || wait > 0) return;
    if (siteKey !== null && captchaToken === null) {
      setStatus('Complete the security check first.');
      return;
    }
    setWait(RESEND_COOLDOWN_S);
    setStatus('');
    const token = captchaToken;
    // One token per send: the next resend needs a fresh check.
    setCaptchaToken(null);
    setCaptchaRound((n) => n + 1);
    actions
      .resendVerification({
        email: props.email,
        ...(token === null ? {} : { captcha_token: token }),
      })
      .then(() => {
        setStatus('Sent. It can take a minute to arrive.');
      })
      .catch((error: unknown) => {
        setStatus(failureText(error));
      });
  };

  return (
    <AccessLayout
      title="Check your inbox"
      art="verify"
      focusOnEntry={props.justSent === true}
      mark={<Envelope />}
      lead={
        props.justSent === true ? (
          <>
            A link is on its way to{' '}
            <b className="font-medium text-fg">{props.email ?? 'your email address'}</b>. Open it on
            this device to finish.
          </>
        ) : (
          <>
            Open the link sent to{' '}
            <b className="font-medium text-fg">{props.email ?? 'your email address'}</b>, or send a
            new one.
          </>
        )
      }
    >
      <ol className="m-0 grid list-none gap-2.5 border-l border-border py-0 pr-0 pl-3.5 text-sm text-fg-subtle">
        <li className="flex items-center gap-2 text-success-text">
          <Check {...ICON} /> Account created
        </li>
        <li aria-current="step" className="flex items-center gap-2 font-medium text-fg">
          <span className="auth-pulse size-2 shrink-0 bg-accent" aria-hidden="true" /> Waiting for
          you to click the link
        </li>
        <li className="flex items-center gap-2">
          <Workflow {...ICON} />{' '}
          {props.fromInvite === true
            ? 'After verifying, open the invite link from your email again to join.'
            : 'Set up your first workspace'}
        </li>
      </ol>
      {props.email !== null && siteKey !== null && wait === 0 && (
        <TurnstileCheck
          key={captchaRound}
          action="resend_verification"
          siteKey={siteKey}
          onToken={setCaptchaToken}
          onUnavailable={captchaUnavailable}
        />
      )}
      {props.email !== null && (
        <div>
          <Button variant="secondary" aria-disabled={wait > 0} onClick={resend}>
            {wait > 0 ? (
              <>
                Resend in <span className="font-mono">{wait}</span> s
              </>
            ) : (
              'Resend email'
            )}
          </Button>
        </div>
      )}
      <p className="m-0 text-sm" aria-live="polite">
        {status}
      </p>
      <p className="m-0 text-xs text-fg-subtle">
        Wrong address?{' '}
        <a
          href="#/signup"
          onClick={(event) => {
            if (props.onChangeAddress === undefined) return;
            event.preventDefault();
            props.onChangeAddress();
          }}
        >
          Change it
        </a>
        . Nothing after 5 minutes? Check spam.
      </p>
    </AccessLayout>
  );
}

/** `#/verify?token=…`: the emailed link lands here and spends its token once. */
export function VerifyTokenPage(props: { token: string }): JSX.Element {
  const actions = useAccessActions();
  const [state, setState] = useState<
    { kind: 'busy' } | { kind: 'done' } | { kind: 'failed'; text: string }
  >({ kind: 'busy' });
  // StrictMode mounts twice in dev; a second POST would find the token used.
  const sent = useRef(false);
  const doneEntrance = useEntrance();

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    forgetToken('/verify');
    actions
      .verifyEmail(props.token)
      .then(() => {
        setState({ kind: 'done' });
      })
      .catch((error: unknown) => {
        setState({ kind: 'failed', text: failureText(error) });
      });
  }, [actions, props.token]);

  if (state.kind === 'busy') {
    return (
      <AccessLayout title="Confirming your email" art="verify">
        <p role="status" className="m-0">
          Confirming...
        </p>
      </AccessLayout>
    );
  }
  if (state.kind === 'done') {
    return (
      <AccessLayout
        title="Email verified"
        art="verify"
        mark={<BigCheck />}
        lead="Your account is ready. Sign in to name your organization and first workspace."
      >
        <div ref={doneEntrance} className="grid gap-3">
          <p role="status" className="sr-only">
            Your account is ready.
          </p>
          <a className={buttonClass('primary', 'h-11 w-full')} href="#/sign-in">
            Sign in to Relay
          </a>
        </div>
      </AccessLayout>
    );
  }
  return (
    <AccessLayout title="That link didn't work" art="verify">
      <AuthCallout>{state.text}</AuthCallout>
      <p className="m-0 text-xs text-fg-muted">
        <a href="#/signup">Sign up again</a> to get a new link, or <a href="#/sign-in">sign in</a>.
      </p>
    </AccessLayout>
  );
}
