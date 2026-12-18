import {
  EMAIL_TOKEN_PATTERN,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
} from '@relay/contract/tenancy-rules';
import { useCallback, useEffect, useId, useRef, useState, type JSX, type SubmitEvent } from 'react';
import { useAccessActions, useCaptchaSiteKey } from '../../hooks/use-access.js';
import { Button, buttonClass } from '../../components/button.js';
import { BigCheck } from './access-marks.js';
import { PasswordStrength } from './password-strength.js';
import { TurnstileCheck } from './turnstile-check.js';
import {
  AccessLayout,
  BackToSignIn,
  Field,
  failureText,
  forgetToken,
  FailureLine,
  StepStrip,
} from './access-shared.js';

/** `#/reset`: ask for a link. The answer is the same whether or not the address has an account. */
export function ResetRequestPage(): JSX.Element {
  const actions = useAccessActions();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  // The address the request went to: the field stays editable while it is sending.
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // The request sends email, so with a site key the api wants a solved check (REQ-724, D-3591).
  const siteKey = useCaptchaSiteKey();
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaRound, setCaptchaRound] = useState(0);
  const captchaUnavailable = useCallback(() => {
    setFailure("The security check didn't load. Reload the page to try again.");
  }, []);

  const submit = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (busy) return;
    const trimmed = email.trim();
    if (!trimmed.includes('@')) {
      setFailure('Enter the email address you sign in with.');
      return;
    }
    if (siteKey !== null && captchaToken === null) {
      setFailure('Complete the security check first.');
      return;
    }
    setBusy(true);
    setFailure(null);
    actions
      .requestPasswordReset({
        email: trimmed,
        ...(captchaToken === null ? {} : { captcha_token: captchaToken }),
      })
      .then(() => {
        setSentTo(trimmed);
      })
      .catch((error: unknown) => {
        setFailure(failureText(error));
        // The api spent the token either way, so a retry needs a fresh check.
        setCaptchaToken(null);
        setCaptchaRound((n) => n + 1);
      })
      .finally(() => {
        setBusy(false);
      });
  };

  if (sentTo !== null) {
    return (
      <AccessLayout
        title="Check your email"
        art="reset"
        lead={
          <>
            If <b className="font-medium text-fg">{sentTo}</b> has an account, a reset link is on
            its way. For privacy, this message reads the same either way.
          </>
        }
      >
        <StepStrip step={2} />
        <p role="status" className="m-0 text-xs text-fg-subtle">
          The link works once and expires in 1 hour.
        </p>
        <BackToSignIn />
      </AccessLayout>
    );
  }
  return (
    <AccessLayout
      title="Reset your password"
      art="reset"
      lead="Enter the email you sign in with. If it has an account, you get a link that works once."
    >
      <StepStrip step={1} />
      <form className="grid gap-3.5" noValidate onSubmit={submit} aria-label="Reset password">
        <FailureLine text={failure} />
        <Field label="Email" type="email" autoComplete="email" value={email} onChange={setEmail} />
        {siteKey !== null && (
          <TurnstileCheck
            key={captchaRound}
            action="password_reset"
            siteKey={siteKey}
            onToken={setCaptchaToken}
            onUnavailable={captchaUnavailable}
          />
        )}
        <Button variant="primary" type="submit" className="h-11 w-full" aria-disabled={busy}>
          {busy ? 'Sending...' : 'Send reset link'}
        </Button>
      </form>
      <BackToSignIn />
    </AccessLayout>
  );
}

/** `#/reset?token=…`: set a new password. It signs out every session; API keys keep working. */
export function ResetConfirmPage(props: { token: string }): JSX.Element {
  const actions = useAccessActions();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [againError, setAgainError] = useState<string | null>(null);
  const againRef = useRef<HTMLInputElement>(null);
  const strengthId = useId();

  useEffect(() => {
    forgetToken('/reset');
  }, []);

  const submit = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (busy) return;
    if (password !== again) {
      setFailure(null);
      setAgainError("The two passwords don't match.");
      againRef.current?.focus();
      return;
    }
    setAgainError(null);
    if (!EMAIL_TOKEN_PATTERN.test(props.token)) {
      setFailure("That link isn't valid. Ask for a new one.");
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
      setFailure(`Use a password of at least ${String(MIN_PASSWORD_LENGTH)} characters.`);
      return;
    }
    setBusy(true);
    setFailure(null);
    setAgainError(null);
    actions
      .confirmPasswordReset({ token: props.token, password })
      .then(() => {
        setDone(true);
      })
      .catch((error: unknown) => {
        setFailure(failureText(error));
        setBusy(false);
      });
  };

  if (done) {
    return (
      <AccessLayout
        title="Password changed"
        art="reset"
        mark={<BigCheck />}
        lead="You're signed out everywhere. Sign in with the new password. API keys keep working."
      >
        <p role="status" className="sr-only">
          Password changed.
        </p>
        <a className={buttonClass('primary', 'h-11 w-full')} href="#/sign-in">
          Sign in
        </a>
      </AccessLayout>
    );
  }
  return (
    <AccessLayout
      title="Choose a new password"
      art="reset"
      lead="Every session signs out when you save. API keys keep working."
    >
      <StepStrip step={3} />
      <form className="grid gap-3.5" noValidate onSubmit={submit} aria-label="Set a new password">
        <FailureLine text={failure} />
        <Field
          label="New password"
          type="password"
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          describedBy={strengthId}
          value={password}
          onChange={(value) => {
            setPassword(value);
            setAgainError(null);
          }}
        >
          <PasswordStrength password={password} id={strengthId} />
        </Field>
        <Field
          ref={againRef}
          label="Type it again"
          type="password"
          autoComplete="new-password"
          value={again}
          error={againError}
          onChange={(value) => {
            setAgain(value);
            setAgainError(null);
          }}
        />
        <Button variant="primary" type="submit" className="h-11 w-full" aria-disabled={busy}>
          {busy ? 'Saving...' : 'Save password'}
        </Button>
      </form>
      <p className="m-0 text-xs">
        {/* The address already reads #/reset once the token is dropped, so this link differs. */}
        <a href="#/reset?again">Ask for a new link</a>
      </p>
    </AccessLayout>
  );
}
