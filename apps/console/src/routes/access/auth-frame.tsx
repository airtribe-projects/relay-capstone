import type { JSX, ReactNode, Ref } from 'react';
import type { ServiceStatus } from '../../api/service-status.js';
import { useServiceStatus } from '../../hooks/use-access.js';
import { TraceMark } from '../../components/trace-mark.js';
import { AuthArt, type AuthArtKind } from './auth-art.js';
import type { InviteArt } from './auth-cards.js';
import './auth.css';

function AuthBrand(): JSX.Element {
  return (
    <a href="#/sign-in" className="inline-flex items-center gap-2.5 text-fg no-underline">
      <TraceMark size={28} plot />
      <span className="flex items-center font-mono text-lg leading-none font-medium tracking-[-0.02em]">
        relay
        <span
          aria-hidden="true"
          className="auth-cursor ml-[3px] inline-block h-[15px] w-[7px] bg-accent"
        />
      </span>
    </a>
  );
}

const STATUS_TEXT: Record<ServiceStatus, string> = {
  ready: 'Status: all systems normal',
  degraded: "Status: Relay can't reach its database",
};

/**
 * The footer under the form: on sign-in, as in the preview, whether the api is ready to sign
 * anyone in. The preview's version and build aren't shown: one build serves every environment
 * (REQ-038) and the api's version is only readable signed in. Nothing shows when unknown.
 */
function AuthFooter(): JSX.Element {
  const status = useServiceStatus();
  return (
    <footer className="flex flex-wrap gap-4 text-xs text-fg-subtle">
      {/* Mounted before the answer arrives, so a reader hears it when it does. */}
      <span role="status">{status === null ? '' : STATUS_TEXT[status]}</span>
    </footer>
  );
}

/**
 * The app preview's signed-out frame (D-2484, D-3180): the brand, a narrow form column and the
 * footer on the left, and the page's art on the right from `lg` up. On a phone the sign-in
 * trace sits in a band above the form. Sign-in and the access pages both draw it.
 */
export function AuthFrame(props: {
  shell: string;
  art: AuthArtKind;
  /** Changes when a step swaps the form, so the new one rises in. */
  step?: string;
  /** The org and roles the invite art shows. */
  invite?: InviteArt;
  children: ReactNode;
}): JSX.Element {
  return (
    <main
      data-auth-shell={props.shell}
      className="grid min-h-dvh bg-bg text-fg lg:grid-cols-[minmax(360px,1fr)_minmax(0,1.25fr)]"
    >
      <section className="flex flex-col bg-surface px-6 py-8 sm:px-[clamp(1.5rem,5vw,4.5rem)] lg:min-h-dvh">
        <AuthBrand />
        <div
          key={props.step}
          data-auth-content
          className="auth-enter my-auto grid w-full max-w-[23.75rem] gap-[18px] py-8"
        >
          {props.children}
        </div>
        {props.art === 'sign-in' && <AuthFooter />}
      </section>
      <AuthArt kind={props.art} {...(props.invite === undefined ? {} : { invite: props.invite })} />
    </main>
  );
}

/** The large heading of a signed-out page; focusable, so a step swap can move focus to it. */
export function AuthTitle({
  children,
  headingRef,
}: {
  children: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
}): JSX.Element {
  return (
    <h1
      ref={headingRef}
      tabIndex={-1}
      className="m-0 text-auth font-semibold tracking-tight outline-none"
    >
      {children}
    </h1>
  );
}
