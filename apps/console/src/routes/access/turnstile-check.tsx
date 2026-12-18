import type { SIGNUP_CAPTCHA_ACTION } from '@relay/contract';
import { useEffect, useRef, type JSX } from 'react';

// Cloudflare Turnstile, rendered explicitly so the page decides when it appears and gets its
// token back (REQ-724). The api's console CSP allows this origin only while a site key is set.
const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
// The api refuses a token from any other action; the type keeps this in step with the contract.
const ACTION: typeof SIGNUP_CAPTCHA_ACTION = 'signup';

interface TurnstileOptions {
  readonly sitekey: string;
  readonly action: string;
  readonly callback: (token: string) => void;
  readonly 'expired-callback': () => void;
  readonly 'error-callback': () => void;
}

interface Turnstile {
  render(container: HTMLElement, options: TurnstileOptions): string;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

let loading: Promise<Turnstile> | null = null;

/** The script once per page; a failed load is forgotten so the next mount tries again. */
function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile !== undefined) return Promise.resolve(window.turnstile);
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.onload = () => {
      if (window.turnstile === undefined) reject(new Error('Turnstile did not load'));
      else resolve(window.turnstile);
    };
    script.onerror = () => {
      reject(new Error('Turnstile did not load'));
    };
    document.head.append(script);
  }).catch((err: unknown) => {
    loading = null;
    throw err;
  });
  return loading;
}

/**
 * The sign-up form's challenge. `onToken` gets each solved token, and null when it expires or
 * fails, so the form never sends a stale one. Remount it (a new `key`) for a fresh token after a
 * refused attempt, since the api spends each token once.
 */
export function TurnstileCheck(props: {
  siteKey: string;
  onToken: (token: string | null) => void;
  onUnavailable: () => void;
}): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const { siteKey, onToken, onUnavailable } = props;
  useEffect(() => {
    let widget: string | null = null;
    let live = true;
    loadTurnstile()
      .then((turnstile) => {
        if (!live || box.current === null) return;
        widget = turnstile.render(box.current, {
          sitekey: siteKey,
          action: ACTION,
          callback: (token) => {
            onToken(token);
          },
          'expired-callback': () => {
            onToken(null);
          },
          'error-callback': () => {
            onToken(null);
          },
        });
      })
      .catch(() => {
        if (live) onUnavailable();
      });
    return () => {
      live = false;
      if (widget !== null) window.turnstile?.remove(widget);
    };
  }, [siteKey, onToken, onUnavailable]);
  return <div ref={box} data-captcha />;
}
