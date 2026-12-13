import { useEffect, useRef, type JSX } from 'react';
import { prefersReducedMotion } from '../../motion/reduced.js';
import {
  CreditCard,
  GitBranch,
  Hand,
  ICON,
  Mail,
  Sparkles,
  Zap,
  type LucideIcon,
} from '../../components/icons.js';

export type AuthArtKind = 'sign-in' | 'signup' | 'verify' | 'reset' | 'invite';

type TraceStep = {
  type: string;
  name: string;
  /** Where the bar starts and how long it runs, in the 58.4 s run; literal, so Tailwind sees it. */
  bar: string;
  /** When the bar plots, half a second after the one before. */
  delay: string;
  icon: LucideIcon;
  /** The step category's tile colours, the same ones the builder uses. */
  tile: string;
  waits?: boolean;
};

// The preview's sign-in trace: a refund run that waits on finance, loses its worker during the
// Stripe call and is finished by another one with the same idempotency key.
const STEPS: readonly TraceStep[] = [
  {
    type: 'TRIGGER',
    name: 'New refund request',
    bar: 'left-0 w-[2%]',
    delay: '[animation-delay:0s]',
    icon: Zap,
    tile: 'bg-cat-trigger-bg text-cat-trigger-fg',
  },
  {
    type: 'AI',
    name: 'Check refund policy',
    bar: 'left-[2%] w-[5%]',
    delay: '[animation-delay:0.5s]',
    icon: Sparkles,
    tile: 'bg-cat-ai-bg text-cat-ai-fg',
  },
  {
    type: 'CONDITION',
    name: 'Is it over $200?',
    bar: 'left-[7%] w-[1%]',
    delay: '[animation-delay:1s]',
    icon: GitBranch,
    tile: 'bg-cat-condition-bg text-cat-condition-fg',
  },
  {
    type: 'APPROVAL',
    name: 'Ask finance to approve',
    bar: 'left-[8%] w-[54%]',
    delay: '[animation-delay:1.5s]',
    icon: Hand,
    tile: 'bg-cat-approval-bg text-cat-approval-fg',
    waits: true,
  },
  {
    type: 'STRIPE',
    name: 'Refund in Stripe',
    bar: 'left-[62%] w-[31%]',
    delay: '[animation-delay:2s]',
    icon: CreditCard,
    tile: 'bg-cat-app-bg text-cat-app-fg',
  },
  {
    type: 'EMAIL',
    name: 'Email the customer',
    bar: 'left-[94%] w-[6%]',
    delay: '[animation-delay:2.5s]',
    icon: Mail,
    tile: 'bg-cat-app-bg text-cat-app-fg',
  },
];

// Seven gridlines across the 58.4 s run, labelled in whole seconds.
const TICKS = [
  ['0s', 'left-0'],
  ['10s', 'left-[16.667%]'],
  ['19s', 'left-[33.333%]'],
  ['29s', 'left-1/2'],
  ['39s', 'left-[66.667%]'],
  ['49s', 'left-[83.333%]'],
  ['58s', 'left-full'],
] as const;

/**
 * The sign-in page's live trace, drawn as the preview draws it: a time axis, one row per step
 * with its category tile, a hatched wait for the approval, the worker kill and the reclaim
 * marked on the Stripe step, and the result card under the plot. Phones get the bars alone.
 */
function SignInTrace(): JSX.Element {
  return (
    <div className="auth-trace absolute inset-x-[max(28px,6%)] top-[max(56px,13%)] bottom-[24%]">
      <p className="absolute -top-[30px] left-0 m-0 font-mono text-2xs font-medium tracking-[0.06em] whitespace-nowrap text-fg-subtle">
        LIVE TRACE · RUN C21F09AA · REFUND $340.00
      </p>
      <div className="grid h-full grid-cols-[minmax(0,1fr)] lg:grid-cols-[min(230px,32%)_minmax(0,1fr)]">
        <ol className="m-0 grid list-none grid-rows-6 p-0 max-lg:hidden">
          {STEPS.map((step, index) => {
            const Icon = step.icon;
            return (
              <li key={step.type} className="flex items-center gap-3">
                <span
                  className={`grid size-[26px] shrink-0 place-items-center rounded-control ${step.tile}`}
                >
                  <Icon {...ICON} />
                </span>
                <span className="grid min-w-0 gap-0.5">
                  <span className="font-mono text-2xs leading-none font-medium tracking-[0.05em] text-fg-subtle">
                    STEP {index + 1} · {step.type}
                  </span>
                  <span className="truncate text-sm leading-4 font-medium text-fg">
                    {step.name}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
        <div className="relative grid grid-rows-6">
          {TICKS.map(([label, at]) => (
            <span key={label} className={`absolute -top-2 bottom-0 w-px bg-border ${at}`}>
              <span className="absolute top-full mt-1 -translate-x-1/2 font-mono text-2xs text-fg-subtle">
                {label}
              </span>
            </span>
          ))}
          {STEPS.map((step) => (
            <div key={step.type} className="relative border-b border-dashed border-border">
              <span
                className={`auth-trace-bar absolute top-1/2 h-2.5 min-w-1 -translate-y-1/2 ${step.bar} ${step.delay} ${step.waits === true ? 'auth-trace-wait' : 'bg-fg'}`}
              />
              {step.waits === true && (
                <span className="auth-trace-note absolute top-1/2 right-[calc(38%+4px)] -mt-[34px] border border-status-succeeded-dot bg-status-succeeded-bg px-2 font-mono text-2xs leading-[18px] font-medium text-status-succeeded-fg [animation-delay:2.2s] max-lg:hidden">
                  APPROVED · M.S.
                </span>
              )}
              {step.type === 'STRIPE' && (
                <>
                  <span className="auth-trace-note absolute top-1/2 left-[64%] h-9 w-0.5 -translate-y-1/2 bg-danger-solid [animation-delay:2.8s]">
                    <span className="absolute right-2 -top-4 font-mono text-2xs whitespace-nowrap text-danger-text max-lg:hidden">
                      w-2 killed
                    </span>
                  </span>
                  <span className="auth-trace-note absolute top-1/2 left-[81%] h-9 w-0.5 -translate-y-1/2 bg-accent [animation-delay:3.4s]">
                    <span className="absolute right-2 -bottom-4 font-mono text-2xs whitespace-nowrap text-link max-lg:hidden">
                      w-1 reclaims · same key
                    </span>
                  </span>
                </>
              )}
            </div>
          ))}
        </div>
      </div>
      <p className="auth-trace-note absolute top-[calc(100%+34px)] left-0 m-0 flex h-10 w-[min(340px,100%)] items-center gap-2.5 border border-border-strong bg-surface px-3.5 font-mono text-xs font-medium text-fg [animation-delay:4s] max-lg:hidden">
        <span className="size-2 shrink-0 bg-status-succeeded-dot" />
        SUCCEEDED · 58.4 s · charged once
      </p>
    </div>
  );
}

const LEGACY_STEPS = [
  ['TRIGGER', 'New refund request', 'left-0 w-[2%]'],
  ['AI', 'Check refund policy', 'left-[2%] w-[5%]'],
  ['CONDITION', 'Is it over $200?', 'left-[7%] w-[1%]'],
  ['APPROVAL', 'Ask finance to approve', 'left-[8%] w-[54%]'],
  ['STRIPE', 'Refund in Stripe', 'left-[62%] w-[31%]'],
  ['EMAIL', 'Email the customer', 'left-[94%] w-[6%]'],
] as const;

// TODO(REQ-720): remove once sign-up, verify, reset and invite get their own preview art.
function AccessTrace(): JSX.Element {
  return (
    <div className="absolute inset-x-[clamp(2rem,6vw,5rem)] top-[13vh] grid gap-7 max-lg:hidden">
      <p className="m-0 font-mono text-2xs leading-none font-medium tracking-[0.06em] text-fg-subtle">
        LIVE TRACE · RUN C21F09AA · REFUND $340.00
      </p>
      <div className="grid gap-4">
        {LEGACY_STEPS.map(([type, name, bar], index) => (
          <div
            key={type}
            className="grid grid-cols-[minmax(12rem,15rem)_minmax(0,1fr)] items-center gap-5"
          >
            <span className="grid min-w-0 gap-1">
              <span className="font-mono text-2xs leading-none font-medium tracking-[0.05em] text-fg-subtle">
                STEP {index + 1} · {type}
              </span>
              <span className="truncate text-sm leading-4 font-medium text-fg">{name}</span>
            </span>
            <div className="relative h-8 min-w-0 border-b border-dashed border-border">
              <span
                className={`absolute top-3 h-2 rounded-control ${type === 'APPROVAL' ? 'bg-warning-solid' : 'bg-accent'} ${bar}`}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const CAPTION_LEFT = 'run c21f09aa · refund · worker crash at step 5';

/**
 * The art leans a few pixels toward the pointer, as the preview's does. It sets two custom
 * properties on the art rather than a style prop, and does nothing under Reduced motion.
 */
function usePointerDrift() {
  const art = useRef<HTMLElement>(null);
  useEffect(() => {
    if (prefersReducedMotion()) return undefined;
    let frame = 0;
    const move = (event: PointerEvent): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const el = art.current;
        if (el === null) return;
        const box = el.getBoundingClientRect();
        const dx = (event.clientX - (box.left + box.width / 2)) / Math.max(1, window.innerWidth);
        const dy = (event.clientY - (box.top + box.height / 2)) / Math.max(1, window.innerHeight);
        el.style.setProperty('--drift-x', dx.toFixed(3));
        el.style.setProperty('--drift-y', dy.toFixed(3));
      });
    };
    window.addEventListener('pointermove', move);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
    };
  }, []);
  return art;
}

/**
 * The right half of a signed-out page, on a dot grid. Decorative, so it is hidden from
 * assistive tech. On a phone it becomes a band above the form, as in the preview.
 */
export function AuthArt(props: { kind: AuthArtKind }): JSX.Element {
  const right =
    props.kind === 'signup'
      ? 'Your first run · about 3 minutes'
      : 'finished once · 0 duplicate charges';
  const art = usePointerDrift();
  return (
    <aside
      ref={art}
      data-auth-art
      aria-hidden="true"
      className={`relative order-first overflow-hidden border-b border-border bg-bg dot-grid lg:order-none lg:block lg:min-h-dvh lg:border-b-0 lg:border-l ${props.kind === 'sign-in' ? 'h-[300px] lg:h-auto' : 'hidden'}`}
    >
      <div className="auth-drift absolute inset-0">
        {props.kind === 'sign-in' ? <SignInTrace /> : <AccessTrace />}
      </div>
      <div className="absolute right-8 bottom-7 left-8 flex flex-wrap justify-between gap-4 font-mono text-xs text-fg-subtle max-lg:hidden">
        <span>{CAPTION_LEFT}</span>
        <span>{right}</span>
      </div>
    </aside>
  );
}
