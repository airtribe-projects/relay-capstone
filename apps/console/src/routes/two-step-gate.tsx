import type { AuthMethods, SessionView } from '@relay/contract';
import { useRouterState } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, type JSX, type ReactNode } from 'react';
import { clearTwoStepCheck, useTwoStepPrompt } from '../app/two-step-prompt.js';
import { useBootFlags } from '../hooks/use-profile.js';
import { SetupChunkBoundary } from './setup-context.js';

// Its own chunk with the guide, loaded only after a sign-in or a refusal (REQ-244 budget).
const TwoStepCheck = lazy(async () => {
  const module = await import('./two-step-check.js');
  return { default: module.TwoStepCheck };
});

/**
 * Puts the guided two-step set-up in front of the page (REQ-799, D-3171): after a sign-in in
 * this tab, or once a request was refused until two-step is on. Nothing is read otherwise, so an
 * ordinary page load makes exactly the calls it made before. The production profile only, and
 * never for the hosted trial's shared demo account (D-3172).
 */
export function TwoStepGate({
  methods,
  session,
  children,
}: {
  methods: AuthMethods;
  session: SessionView;
  children: ReactNode;
}): JSX.Element {
  const boot = useBootFlags();
  const prompt = useTwoStepPrompt();
  const client = useQueryClient();
  // Both already offer set-up, so the guide doesn't cover them.
  const settingUp = useRouterState({
    select: (state) => ['/settings/account', '/two-step'].includes(state.location.pathname),
  });
  const demo = methods.demo_account?.email === session.user.email;
  const never = boot !== undefined && (boot.profile !== 'production' || demo);
  // Where the guide never shows, the mark and any refusal are spent, so neither asks later
  // nor holds the org picker back.
  useEffect(() => {
    if (never && (prompt.check || prompt.required)) clearTwoStepCheck(client);
  }, [never, prompt.check, prompt.required, client]);
  // Mounted only while there is something to decide or show, so once it has decided nothing
  // keeps watching the account (one read after a sign-in, then nothing).
  const wanted = prompt.check || prompt.required || prompt.showing;
  const check =
    boot?.profile === 'production' && !demo && !settingUp && wanted ? (
      <SetupChunkBoundary
        fallback={
          <p>
            <a href="#/two-step">Set up two-step sign-in</a> to protect your account with a code.
          </p>
        }
        what="two-step set-up"
      >
        <Suspense fallback={null}>
          <TwoStepCheck key={session.user.id} userId={session.user.id} />
        </Suspense>
      </SetupChunkBoundary>
    ) : null;
  // The page keeps its place beside the check, so deciding doesn't remount it; it's left out
  // while the guide stands in for it, and mounts again (reading afresh) once the guide is done.
  return (
    <>
      {check}
      {check !== null && prompt.showing ? null : children}
    </>
  );
}
