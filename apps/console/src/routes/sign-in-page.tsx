import type { AuthMethods, LoginRequest, SessionView, SignInError } from '@relay/contract';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type SyntheticEvent,
} from 'react';
import { ApiError } from '../api/api-fetch.js';
import { markFreshSignIn } from '../app/fresh-sign-in.js';
import { rememberChatLink } from '../app/pending-chat-link.js';
import { pendingInvite, rememberInvite } from '../app/pending-invite.js';
import { Button, buttonClass } from '../components/button.js';
import { ICON, Shield } from '../components/icons.js';
import { ProviderLink } from '../components/provider-link.js';
import { AuthCallout } from './access/auth-callout.js';
import { AuthFrame, AuthTitle } from './access/auth-frame.js';
import { ProviderMark } from './access/provider-mark.js';
import { TurnstileCheck } from './access/turnstile-check.js';
import { SignInCodeStep } from './sign-in-code-step.js';
import { useSignInExtras } from '../hooks/use-access.js';
import { useSignIn } from '../hooks/use-sign-in.js';

/** The OIDC start route; a full navigation, since the provider's page is not ours. */
export const OIDC_START_PATH = '/auth/oidc/start';
export const SAML_START_PATH = '/auth/saml/start';

const PROVIDER_ERRORS: Record<SignInError, string> = {
  sso_unavailable: "The sign-in provider didn't answer. Try again in a minute.",
  sso_failed: "Signing in through your provider didn't finish. Start again.",
  no_account:
    "No Relay account matched that sign-in. If you're new, create an account; otherwise ask an administrator to add you.",
  mfa_required:
    'Your provider signed you in with one factor. Turn on two-step sign-in there, then start again.',
  totp_enrolment_required:
    'Admins and owners must enrol a Relay authenticator. Contact your operator to set up TOTP, then sign in again.',
  link_required:
    'An account with this email already exists, and it can’t be linked on its own. Sign in with your password, then link the provider under Account.',
  identity_taken:
    'That provider account belongs to a different Relay account. Sign in with that account, or with your email and password.',
  reauth_required:
    'Linking a provider needs a recent sign-in. Sign in again, then link it under Account within 10 minutes.',
  sso_not_configured: 'No organization has single sign-on for that email domain.',
  sso_required: 'Your organization signs you in through its own provider. Use Sign in with SSO.',
  terms_outdated: 'The terms changed since this page opened. Read them again, then continue.',
  signup_refused:
    "We couldn't create an account that way. Try again later, or sign up with your email.",
};

function inviteInHash(): string | null {
  const at = window.location.hash.indexOf('?');
  return at === -1 ? null : new URLSearchParams(window.location.hash.slice(at + 1)).get('invite');
}

function dropInviteFromHash(): void {
  const at = window.location.hash.indexOf('?');
  if (at === -1) return;
  const query = new URLSearchParams(window.location.hash.slice(at + 1));
  if (!query.has('invite')) return;
  query.delete('invite');
  const rest = query.toString();
  const hash = `${window.location.hash.slice(0, at)}${rest === '' ? '' : `?${rest}`}`;
  window.history.replaceState(window.history.state, '', hash);
}

/** The line for a provider sign-in that sent the browser back with `?error=` (REQ-211, REQ-722). */
export function providerError(code: string | null): string | null {
  if (code === null) return null;
  for (const [known, message] of Object.entries(PROVIDER_ERRORS)) {
    if (known === code) return message;
  }
  return "Signing in didn't finish. Start again.";
}

/**
 * Console sign-in (REQ-211), in the preview's two steps (D-3180): email and password, then the
 * authenticator code on its own screen. The password waits in this component's state only, and
 * one login call carries all three, so the api contract is unchanged. Plain labelled fields, so
 * paste and password managers work (WCAG 3.3.8, REQ-084). The demo account signs in from step
 * one, since it has no code (REQ-652).
 */
export function SignInPage(props: {
  methods: AuthMethods;
  ended: boolean;
  error: string | null;
  onSignedIn: (session: SessionView, runEventSession: string | undefined) => void;
  onUseToken: () => void;
}): JSX.Element {
  const signIn = useSignIn();
  // v3 sign-up, providers and reset; null (and nothing extra shown) on an api without them.
  const extra = useSignInExtras();
  const ids = { email: useId(), password: useId() };
  const [form, setForm] = useState({ email: '', password: '' });
  const [step, setStep] = useState<'credentials' | 'code'>('credentials');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [throttled, setThrottled] = useState<string | null>(null);
  // Counts refusals, so the code step starts over with empty boxes after each one.
  const [attempt, setAttempt] = useState(0);
  // After a run of tries from one address the api asks for the bot check (REQ-724, D-3591).
  // Each token is spent by one try, so every try after that remounts the check for a new one.
  const [captchaRound, setCaptchaRound] = useState<number | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const captchaUnavailable = useCallback(() => {
    setFailure("The security check didn't load. Reload the page to try again.");
  }, []);
  const passwordField = useRef<HTMLInputElement>(null);
  const cameBack = useRef(false);
  // A provider sign-in refused on the way to an invite comes back with `&invite=` (REQ-722):
  // kept in memory for after sign-in and taken out of the address bar.
  const [invite] = useState(() => {
    rememberInvite(inviteInHash());
    return pendingInvite();
  });
  useEffect(() => {
    dropInviteFromHash();
  }, []);
  // Back from the code step lands on the password, the field most likely to be wrong.
  useEffect(() => {
    if (step === 'credentials' && cameBack.current) passwordField.current?.focus();
  }, [step]);
  const notice = props.ended ? 'Your session ended. Sign in again.' : providerError(props.error);
  // no_account also covers SSO and disabled accounts, so the line stays the same and only the
  // way to sign-up (which takes the terms first, D-2202) waits for the options to say it's open.
  const offerSignup = !props.ended && props.error === 'no_account' && extra?.signup === true;
  // The hosted trial's shared account signs in without a code (REQ-652).
  const demoEmail = props.methods.demo_account?.email;
  const demo = demoEmail !== undefined && form.email.trim().toLowerCase() === demoEmail;

  const login = (code: string | null): void => {
    if (busy) return;
    // A tokenless try would only be refused again and count toward the address cap.
    if (captchaRound !== null && extra?.captcha_site_key != null && captchaToken === null) {
      setFailure('Complete the security check first.');
      return;
    }
    setBusy(true);
    setFailure(null);
    setThrottled(null);
    const body: LoginRequest = {
      email: form.email.trim(),
      password: form.password,
      ...(code === null ? {} : { code }),
      ...(captchaToken === null ? {} : { captcha_token: captchaToken }),
    };
    if (captchaToken !== null) {
      setCaptchaToken(null);
      setCaptchaRound((n) => (n ?? 0) + 1);
    }
    signIn(body)
      .then(({ session, runEventSession }) => {
        // A finished sign-in keeps no password in memory.
        setForm((f) => ({ ...f, password: '' }));
        props.onSignedIn(session, runEventSession);
        // After the session is set: replacing a signed-in account clears the old one's marks.
        markFreshSignIn();
      })
      .catch((err: unknown) => {
        const text = err instanceof ApiError ? err.message : "Couldn't sign in. Try again.";
        // Locked out or rate limited: no code will work yet, so it's a callout, not a box error.
        if (err instanceof ApiError && (err.status === 429 || err.code === 'rate_limited')) {
          if (code === null) setFailure(text);
          else setThrottled(text);
        } else if (err instanceof ApiError && err.code === 'captcha_required') {
          setCaptchaRound((n) => n ?? 0);
          setFailure(
            extra?.captcha_site_key == null
              ? "Sign-in needs a security check that didn't load. Reload the page to try again."
              : 'Complete the security check, then try again.',
          );
        } else setFailure(text);
        setAttempt((n) => n + 1);
        setBusy(false);
      });
  };

  const proceed = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (demo) {
      login(null);
      return;
    }
    setFailure(null);
    cameBack.current = false;
    setStep('code');
  };

  const siteKey = extra?.captcha_site_key ?? null;
  const captcha =
    captchaRound === null || siteKey === null ? null : (
      <TurnstileCheck
        key={captchaRound}
        action="login"
        siteKey={siteKey}
        onToken={setCaptchaToken}
        onUnavailable={captchaUnavailable}
      />
    );

  const field = (name: keyof typeof form) => ({
    value: form[name],
    onChange: (e: { target: { value: string } }) => {
      setForm((f) => ({ ...f, [name]: e.target.value }));
    },
  });

  if (step === 'code') {
    return (
      <AuthFrame shell="sign-in" art="sign-in" step="code">
        <SignInCodeStep
          key={attempt}
          email={form.email.trim()}
          busy={busy}
          failure={failure}
          throttled={throttled}
          onSubmit={login}
          captcha={captcha}
          onBack={() => {
            setFailure(null);
            setThrottled(null);
            cameBack.current = true;
            setStep('credentials');
          }}
        />
      </AuthFrame>
    );
  }

  const providers = extra?.providers ?? [];
  // Where anyone may sign up, a provider sign-in for a new address makes the account, so the
  // buttons carry the terms the line under them shows (D-2989, REQ-727).
  const termsVersion = extra?.signup === true ? extra.terms_version : null;
  const startHref = (provider: string): string => {
    const query = new URLSearchParams();
    if (termsVersion !== null) query.set('terms', termsVersion);
    if (invite !== null) query.set('invite', invite);
    const rest = query.toString();
    return `/auth/${provider}/start${rest === '' ? '' : `?${rest}`}`;
  };
  const sso = props.methods.oidc || props.methods.saml === true;
  return (
    <AuthFrame shell="sign-in" art="sign-in" step="credentials">
      <div className="grid gap-1.5">
        <AuthTitle>Sign in to Relay</AuthTitle>
        <p className="m-0 text-fg-muted">
          Runs that finish once, with a person in the loop where it matters.
        </p>
      </div>
      {notice !== null && <AuthCallout>{notice}</AuthCallout>}
      {offerSignup && (
        <a className={buttonClass('primary', 'h-11 w-full')} href="#/signup">
          Create your account
        </a>
      )}
      {invite !== null && <p className="m-0">Your invite opens once you&apos;re signed in.</p>}
      {providers.length > 0 && (
        <ul
          className="m-0 grid list-none gap-2 p-0 min-[760px]:grid-cols-2"
          aria-label="Sign in with a provider"
        >
          {providers.map((provider) => {
            const name = provider === 'google' ? 'Google' : 'GitHub';
            return (
              <li key={provider}>
                <ProviderLink
                  provider={name}
                  className="h-11"
                  icon={<ProviderMark provider={provider} />}
                  shortLabel={name}
                  href={startHref(provider)}
                  label={`Continue with ${name}`}
                />
              </li>
            );
          })}
        </ul>
      )}
      {providers.length > 0 && termsVersion !== null && (
        <p className="m-0 text-xs text-fg-subtle">
          Continuing with a provider accepts the <a href="/legal/terms">terms</a> and the{' '}
          <a href="/legal/privacy">privacy notice</a>.
        </p>
      )}
      {sso && (
        <div className="grid gap-1">
          {props.methods.oidc && (
            <a
              className={buttonClass('ghost', 'w-full')}
              href={OIDC_START_PATH}
              onClick={() => {
                markFreshSignIn(true);
                rememberChatLink();
              }}
            >
              <Shield {...ICON} />
              Sign in with your company SSO
            </a>
          )}
          {props.methods.saml === true && (
            <a
              className={buttonClass('ghost', 'w-full')}
              href={SAML_START_PATH}
              onClick={() => {
                markFreshSignIn(true);
                rememberChatLink();
              }}
            >
              <Shield {...ICON} />
              Sign in with SAML
            </a>
          )}
        </div>
      )}
      {props.methods.local && (
        <>
          {(sso || providers.length > 0) && (
            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 text-xs text-fg-subtle">
              <span className="border-t border-border" aria-hidden="true" />
              <span>or with email</span>
              <span className="border-t border-border" aria-hidden="true" />
            </div>
          )}
          <form className="grid gap-3.5" onSubmit={proceed} aria-label="Sign in with email">
            {failure !== null && <AuthCallout>{failure}</AuthCallout>}
            {demoEmail !== undefined && (
              <p className="m-0">
                Demo account: <strong>{demoEmail}</strong>. It signs in with its password alone, and
                its workflows and runs are reset every night.
              </p>
            )}
            <div className="grid gap-1.5">
              <label htmlFor={ids.email}>Work email</label>
              <input
                id={ids.email}
                className="w-full"
                name="email"
                type="email"
                autoComplete="username"
                required
                {...field('email')}
              />
            </div>
            <div className="grid gap-1.5">
              <div className="flex items-baseline justify-between gap-3">
                <label htmlFor={ids.password}>Password</label>
                {extra?.password_reset === true && (
                  <a className="text-xs no-underline hover:underline" href="#/reset">
                    Forgot it?
                  </a>
                )}
              </div>
              <input
                ref={passwordField}
                id={ids.password}
                className="w-full"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                {...field('password')}
              />
            </div>
            {demo && captcha}
            <Button variant="primary" type="submit" className="h-11 w-full" disabled={busy}>
              {busy ? 'Signing in...' : demo ? 'Sign in' : 'Continue'}
            </Button>
          </form>
        </>
      )}
      <div className="grid gap-2 text-xs">
        {extra?.signup === true && (
          <p className="m-0 text-fg-muted">
            New to Relay? <a href="#/signup">Create an account</a>
          </p>
        )}
        <p className="m-0 text-fg-subtle">
          Graded mode still accepts the bearer token.{' '}
          <button
            type="button"
            className="inline min-h-6 border-0 bg-transparent p-0 font-normal text-link hover:underline"
            onClick={props.onUseToken}
          >
            Paste a token instead
          </button>
        </p>
      </div>
    </AuthFrame>
  );
}
