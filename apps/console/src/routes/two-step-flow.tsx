import type { TotpEnrolment } from '@relay/contract';
import { useState, type JSX } from 'react';
import { ApiError } from '../api/api-fetch.js';
import { QrCode } from '../components/qr-code.js';
import { Time } from '../components/time.js';
import { useTotp } from '../hooks/use-account.js';
import { SETTINGS_INPUT, SETTINGS_LABEL } from './settings-controls.js';

export const CODE = /^[0-9]{6}$/;

/** Codes as typed, spaces and dashes dropped, so "123 456" from an app's display still works. */
export const digits = (typed: string): string => typed.replace(/[\s-]/g, '');

/** The secret in groups of four, the way authenticator apps show what to type. */
const grouped = (secret: string): string => secret.replace(/(.{4})(?=.)/g, '$1 ');

/** The api's own words, except for the throttle, which gets a plain wait. */
export function why(error: unknown): string {
  if (!(error instanceof ApiError))
    return "Couldn't reach Relay. Check your connection and try again.";
  // The lock lasts minutes, longer than the client's capped Retry-After can say (REQ-725).
  if (error.code === 'rate_limited')
    return 'Too many tries. Wait a few minutes, then try again. Sign-in isn’t affected.';
  return error.code !== null
    ? error.message
    : `Relay couldn't answer (HTTP ${String(error.status)}).`;
}

export function CodeField(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}): JSX.Element {
  return (
    <label className={SETTINGS_LABEL}>
      {props.label}
      <input
        className={`${SETTINGS_INPUT} max-w-40 font-mono`}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={9}
        value={props.value}
        onChange={(event) => {
          props.onChange(event.target.value);
        }}
      />
    </label>
  );
}

/** The QR, the key to type instead and the deadline: what an authenticator app needs. */
export function EnrolmentKey({ enrolment }: { enrolment: TotpEnrolment }): JSX.Element {
  return (
    <>
      <QrCode value={enrolment.otpauth_uri} label="QR code to add Relay to an authenticator app" />
      <p className="m-0">
        <span className="block text-sm text-fg-muted">Setup key (shown once)</span>
        <code className="font-mono text-base break-all">{grouped(enrolment.secret)}</code>
      </p>
      <p className="m-0 text-sm text-fg-muted">
        Finish by <Time value={enrolment.expires_at} />, or set up again.
      </p>
    </>
  );
}

/**
 * One two-step set-up (REQ-725, REQ-799): the password starts it, the app's code finishes it.
 * The Account card and the guided set-up both run it, each with its own screens.
 */
export function useTwoStepSetup() {
  const { begin, confirm, refresh } = useTotp();
  const [code, setCode] = useState('');
  // The secret lives here only: no query or mutation cache holds it (REQ-725).
  const [enrolment, setEnrolment] = useState<TotpEnrolment | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<unknown>(null);
  const [lapsed, setLapsed] = useState(false);

  /** Resolves true once the key is ready to show. */
  const start = async (password: string): Promise<boolean> => {
    // A code still being checked could turn on the shown key after a new one replaces it.
    if (password === '' || starting || confirm.isPending) return false;
    setStarting(true);
    setStartError(null);
    try {
      setEnrolment(await begin(password));
      return true;
    } catch (error: unknown) {
      setStartError(error);
      // Turned on in another tab: re-read, and the card shows Turn off instead.
      if (error instanceof ApiError && error.code === 'totp_already_enabled') void refresh();
      return false;
    } finally {
      setStarting(false);
    }
  };

  const ready = CODE.test(digits(code)) && !confirm.isPending && !lapsed;

  const finish = (onDone?: () => void): void => {
    if (enrolment === null || !CODE.test(digits(code)) || confirm.isPending) return;
    // A lapsed set-up refuses every code, so say so instead of sending one.
    if (Date.now() >= Date.parse(enrolment.expires_at)) {
      setLapsed(true);
      return;
    }
    confirm.mutate(digits(code), {
      ...(onDone === undefined ? {} : { onSuccess: onDone }),
      onError: () => {
        // A code is good once; the next try needs the next one.
        setCode('');
      },
    });
  };

  const startAgain = (): void => {
    if (confirm.isPending) return;
    setEnrolment(null);
    setLapsed(false);
    setCode('');
    confirm.reset();
  };

  const error = lapsed ? null : confirm.error;
  return {
    enrolment,
    starting,
    startError,
    lapsed,
    code,
    setCode,
    ready,
    error,
    confirm,
    start,
    finish,
    startAgain,
  };
}
