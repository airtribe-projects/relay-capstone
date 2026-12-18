import { useEffect, useRef, useState, type JSX, type ReactNode, type SyntheticEvent } from 'react';
import { Button } from '../components/button.js';
import { CodeBoxes, completeCode } from '../components/code-boxes.js';
import { ArrowLeft, ICON } from '../components/icons.js';
import { AuthCallout } from './access/auth-callout.js';
import { AuthTitle } from './access/auth-frame.js';

/**
 * Sign-in's second step, as the preview draws it: "Enter your code" and six boxes. The password
 * from step one lives only in the parent's state, so this posts email, password and code in one
 * login call. A refusal can't say which of the three was wrong (the api answers alike so a
 * password is never confirmed without the code), so the boxes clear and Back is offered.
 */
export function SignInCodeStep(props: {
  email: string;
  busy: boolean;
  failure: string | null;
  /** Too many tries: a callout above the boxes, since another code won't help yet. */
  throttled: string | null;
  onSubmit: (code: string) => void;
  onBack: () => void;
  /** The bot check, once the api has asked for one (REQ-724). */
  captcha?: ReactNode;
}): JSX.Element {
  const [value, setValue] = useState('');
  const [missing, setMissing] = useState(false);
  const first = useRef<HTMLInputElement>(null);

  // Arriving here moves focus to the first box. The parent mounts a fresh step after a
  // refusal, so the boxes start empty and focus goes back to the first.
  useEffect(() => {
    first.current?.focus();
  }, []);

  const submit = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (props.busy) return;
    const code = completeCode(value);
    if (code === null) {
      setMissing(true);
      first.current?.focus();
      return;
    }
    setMissing(false);
    props.onSubmit(code);
  };

  const error = missing ? 'Type all six digits.' : props.failure;
  return (
    <>
      <div className="grid gap-1.5">
        <AuthTitle>Enter your code</AuthTitle>
        <p className="m-0 text-fg-muted">
          From your authenticator app for <strong className="font-medium">{props.email}</strong>.
        </p>
      </div>
      {props.throttled !== null && <AuthCallout>{props.throttled}</AuthCallout>}
      <form className="grid gap-[18px]" onSubmit={submit} aria-label="Enter your code" noValidate>
        <CodeBoxes
          label="Authenticator code"
          value={value}
          onChange={(next) => {
            setValue(next);
            setMissing(false);
          }}
          error={error}
          disabled={props.busy}
          firstRef={first}
        />
        {props.captcha}
        <Button variant="primary" type="submit" className="h-11 w-full" disabled={props.busy}>
          {props.busy ? 'Signing in...' : 'Verify and sign in'}
        </Button>
      </form>
      <p className="m-0 text-xs text-fg-muted">
        Lost your authenticator? Ask an organization admin to reset two-step sign-in.
      </p>
      <p className="m-0 text-xs">
        <button
          type="button"
          className="inline-flex min-h-6 items-center gap-1 border-0 bg-transparent p-0 font-normal text-link hover:underline disabled:cursor-not-allowed disabled:text-fg-subtle"
          // Leaving mid-request would hide its answer, a throttle included, from the form left to.
          disabled={props.busy}
          onClick={props.onBack}
        >
          <ArrowLeft {...ICON} />
          Back
        </button>
      </p>
    </>
  );
}
