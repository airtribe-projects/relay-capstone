import type { EmailTokenError } from '@relay/contract';
import { useEffect, useId, useRef, useState, type JSX, type ReactNode, type Ref } from 'react';
import { ArrowLeft, Eye, EyeOff, ICON } from '../../components/icons.js';
import { ApiError } from '../../api/api-fetch.js';
import type { AccessArtKind, InviteArt } from './auth-cards.js';
import { AuthFrame, AuthTitle } from './auth-frame.js';

/**
 * The signed-out pages share one frame and one heading. When a step swaps the page (sent,
 * confirmed, joined), focus moves to the new heading so a screen reader reads where the user
 * now is instead of staying on a button that is gone.
 */
export function AccessLayout(props: {
  title: string;
  /** The muted line under the heading, as the preview leads each page. */
  lead?: ReactNode;
  /** A small caps line above the heading, such as an invite's expiry. */
  eyebrow?: string;
  /** Drawn above the heading block, such as the envelope or the big check. */
  mark?: ReactNode;
  art: AccessArtKind;
  invite?: InviteArt;
  /** For a page that replaces another page's form: its heading takes focus as it mounts. */
  focusOnEntry?: boolean;
  children: ReactNode;
}): JSX.Element {
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef<string | null>(null);
  const entry = props.focusOnEntry === true;
  useEffect(() => {
    const swapped = shown.current === null ? entry : shown.current !== props.title;
    if (swapped) heading.current?.focus();
    shown.current = props.title;
  }, [props.title, entry]);
  return (
    <AuthFrame
      shell="access"
      art={props.art}
      step={props.title}
      {...(props.invite === undefined ? {} : { invite: props.invite })}
    >
      {props.mark}
      <div className="grid gap-1.5">
        {props.eyebrow !== undefined && <span className="label-caps">{props.eyebrow}</span>}
        <AuthTitle headingRef={heading}>{props.title}</AuthTitle>
        {props.lead !== undefined && <p className="m-0 text-fg-muted">{props.lead}</p>}
      </div>
      {props.children}
    </AuthFrame>
  );
}

/** Why a submit failed, taking focus so it is heard and the user starts from it. */
export function FailureLine(props: { text: string | null }): JSX.Element | null {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (props.text !== null) line.current?.focus();
  }, [props.text]);
  if (props.text === null) return null;
  return (
    <p ref={line} role="alert" tabIndex={-1}>
      {props.text}
    </p>
  );
}

const RESET_STEPS = ['Email', 'Check your inbox', 'New password'] as const;

/** The reset flow's three steps as bars; an ordered list, since the steps are discrete. */
export function StepStrip(props: { step: 1 | 2 | 3 }): JSX.Element {
  return (
    <ol aria-label="Reset progress" className="m-0 grid list-none grid-cols-3 gap-1 p-0">
      {RESET_STEPS.map((name, index) => (
        <li
          key={name}
          aria-current={index + 1 === props.step ? 'step' : undefined}
          className={`block h-[3px] ${index < props.step ? 'bg-accent' : 'bg-subtle'}`}
        >
          <span className="sr-only">
            Step {index + 1} of 3: {name}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function Field({
  ref,
  ...props
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  type?: 'email' | 'password' | 'text';
  autoComplete: string;
  minLength?: number;
  /** Why this field would be refused, shown under it once a submit was tried (REQ-720). */
  error?: string | null;
  ref?: Ref<HTMLInputElement>;
  /** Another line read with the field, such as the password strength. */
  describedBy?: string | undefined;
  children?: ReactNode;
}): JSX.Element {
  const [shown, setShown] = useState(false);
  const id = useId();
  const hintId = useId();
  const errorId = useId();
  const error = props.error ?? null;
  const describedBy = [
    error === null ? null : errorId,
    props.hint === undefined ? null : hintId,
    props.describedBy ?? null,
  ]
    .filter((part) => part !== null)
    .join(' ');
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id}>{props.label}</label>
      <div className="relative">
        <input
          ref={ref}
          id={id}
          className={props.type === 'password' ? 'w-full pr-10' : 'w-full'}
          type={props.type === 'password' && shown ? 'text' : (props.type ?? 'text')}
          autoComplete={props.autoComplete}
          required
          minLength={props.minLength}
          aria-invalid={error === null ? undefined : true}
          aria-describedby={describedBy === '' ? undefined : describedBy}
          value={props.value}
          onChange={(event) => {
            props.onChange(event.target.value);
          }}
        />
        {props.type === 'password' && (
          <button
            type="button"
            aria-pressed={shown}
            aria-label="Show password"
            className="absolute top-1/2 right-1 grid h-7 w-[30px] -translate-y-1/2 place-items-center border-0 bg-transparent p-0 text-fg-subtle"
            onClick={() => {
              setShown((s) => !s);
            }}
          >
            {shown ? <EyeOff {...ICON} /> : <Eye {...ICON} />}
          </button>
        )}
      </div>
      {error !== null && (
        <p id={errorId} className="m-0 text-xs text-danger-text">
          {error}
        </p>
      )}
      {props.hint !== undefined && (
        <p id={hintId} className="m-0 text-xs text-fg-subtle">
          {props.hint}
        </p>
      )}
      {props.children}
    </div>
  );
}

const TOKEN_ERRORS: Record<EmailTokenError, string> = {
  token_invalid: "That link isn't valid. Copy the whole link from the email, or ask for a new one.",
  token_expired: 'That link has expired. Ask for a new one below.',
  token_used: 'That link was already used. Sign in, or ask for a new one below.',
};

/** One line for a refused emailed link, the api's own words for anything else. */
export function failureText(error: unknown): string {
  if (error instanceof ApiError) {
    for (const [code, text] of Object.entries(TOKEN_ERRORS)) if (code === error.code) return text;
    if (error.status === 429) return 'Too many tries. Wait a minute and try again.';
    if (error.code !== null) return error.message;
    // An answer without Relay's error body came from a proxy or a restart, not the network.
    if (error.status !== null)
      return `Relay couldn't answer just now (HTTP ${String(error.status)}). Try again in a moment.`;
  }
  return "Couldn't reach Relay. Check your connection and try again.";
}

/** The query after `?` in the hash, so emailed links can carry their token in the fragment. */
export function hashParams(hash: string): URLSearchParams {
  const at = hash.indexOf('?');
  return new URLSearchParams(at === -1 ? '' : hash.slice(at + 1));
}

/**
 * Drops a token from the address bar once read, so it isn't left in history or a screenshot.
 * The fragment never reaches a server or a Referer, which is why the links put it there.
 */
export function forgetToken(path: string): void {
  window.history.replaceState(window.history.state, '', `#${path}`);
}

// An invite token handed from the invite page to sign-up in memory, never through the URL.
let heldInvite: string | null = null;

export function holdInvite(token: string): void {
  heldInvite = token;
}

/** The invite handed over by `holdInvite`, once. */
export function takeInvite(): string | null {
  const token = heldInvite;
  heldInvite = null;
  return token;
}

/** The divider between provider buttons and the email form. */
export function OrWithEmail(): JSX.Element {
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 text-xs text-fg-subtle">
      <span className="border-t border-border" aria-hidden="true" />
      <span>or with email</span>
      <span className="border-t border-border" aria-hidden="true" />
    </div>
  );
}

/** "Back to sign in" with the preview's left arrow. */
export function BackToSignIn(): JSX.Element {
  return (
    <p className="m-0 text-xs">
      <a className="inline-flex items-center gap-1" href="#/sign-in">
        <ArrowLeft {...ICON} />
        Back to sign in
      </a>
    </p>
  );
}
