import { CSPProvider } from '@base-ui/react/csp-provider';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { RouterProvider, type RouterHistory } from '@tanstack/react-router';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type JSX,
} from 'react';
import { ApiProvider, type ApiServices } from '../api/api-context.js';
import { PageErrorBoundary } from '../components/error-boundary.js';
import { Loading } from '../components/loading.js';
import { CloseToastsOnEnd, ToastProvider } from '../components/toaster.js';
import { endUndoOffers } from '../components/undo-toast.js';
import { endRemovalUndos } from '../hooks/use-org-settings.js';
import { forgetOperatorAnswer } from '../api/operator-probe.js';
import { createSessionStore, type SessionStore } from '../api/session-store.js';
import { moveCacheToWorkspace } from './query-client.js';
import { createConsoleRouter } from './route-tree.js';
import { applyStoredPreferences } from './settings.js';
import { SessionsContext } from './shell.js';
import { clearTwoStepCheck } from './two-step-prompt.js';

// Loaded only on `#/try`, so the console's first load is unchanged (REQ-244).
const TryPage = lazy(async () => {
  const module = await import('../routes/try/try-page.js');
  return { default: module.TryPage };
});
// Sign-up, verify, reset and invite (v3 T2/T3) load only on their own addresses, as `#/try` does.
const AccessPages = lazy(async () => {
  const module = await import('../routes/access/access-pages.js');
  return { default: module.AccessPages };
});

/** `#/try` is the hosted trial (REQ-486): outside the router and the sign-in gate. */
const TRY_HASH = /^#\/try\/?$/;

/** Kept here, not imported, so the access pages stay out of the first-load chunk. */
const ACCESS_HASH = /^#\/(signup|verify|reset|invite(?:\/[^/?]+)?)\/?(\?.*)?$/;

/**
 * Whether each change of the session store ends the signed-in session: a move out of signed_in,
 * or another sign-in replacing it in place, as the sign-in page shown over an old cookie can.
 */
function sessionEnds(sessions: SessionStore): () => boolean {
  let was = sessions.get().status;
  let generation = sessions.generation();
  return () => {
    const now = sessions.get().status;
    const next = sessions.generation();
    const ended = was === 'signed_in' && (now !== 'signed_in' || next !== generation);
    was = now;
    generation = next;
    return ended;
  };
}

function subscribeHash(listener: () => void): () => void {
  window.addEventListener('hashchange', listener);
  return () => {
    window.removeEventListener('hashchange', listener);
  };
}

function TrialPage(props: { demo: ApiServices['demo'] }): JSX.Element {
  if (props.demo === undefined) {
    return (
      <main className="p-6">
        <h1>Try Relay</h1>
        <p>The trial isn&apos;t available here.</p>
      </main>
    );
  }
  return (
    <PageErrorBoundary>
      <Suspense fallback={<Loading />}>
        <TryPage client={props.demo.client} visitors={props.demo.visitors} />
      </Suspense>
    </PageErrorBoundary>
  );
}

export function App(props: {
  services: ApiServices;
  queryClient: QueryClient;
  /** main.tsx owns the browser's: a history made here would be made twice under StrictMode. */
  history?: RouterHistory;
}): JSX.Element {
  const { services, queryClient } = props;
  const fallback = useMemo(() => createSessionStore(), []);
  const sessions = services.sessions ?? fallback;
  // One router per mount; without a history it makes a hash one from the address bar as it is.
  const [router] = useState(() => createConsoleRouter(props.history));
  // main.tsx already applied them before the first render; this covers other mounts (tests).
  useEffect(() => {
    applyStoredPreferences();
  }, []);
  // Cached answers and in-flight calls belong to the old token; drop them when it goes.
  useEffect(
    () =>
      services.tokens.subscribe(() => {
        if (services.tokens.get() !== null) return;
        void queryClient.cancelQueries();
        queryClient.clear();
      }),
    [services.tokens, queryClient],
  );
  // The same when a cookie session ends, so the next person at the browser sees nothing.
  // Only leaving signed_in, or another sign-in replacing it, counts: the probe settling on a
  // token tab mustn't drop the first page's calls, which the router can start before it answers.
  useEffect(() => {
    const ends = sessionEnds(sessions);
    return sessions.subscribe(() => {
      if (!ends()) return;
      void queryClient.cancelQueries();
      queryClient.clear();
      // A refusal or sign-in mark was this person's; the next one at the browser starts clean.
      clearTwoStepCheck(queryClient);
    });
  }, [sessions, queryClient]);
  // The same ends as above: a token removed, or a cookie session leaving signed_in.
  const onCredentialEnd = useCallback(
    (onEnd: () => void) => {
      const ends = sessionEnds(sessions);
      const end = (): void => {
        endUndoOffers();
        endRemovalUndos();
        onEnd();
      };
      const offToken = services.tokens.subscribe(() => {
        if (services.tokens.get() === null) end();
      });
      const offSession = sessions.subscribe(() => {
        if (ends()) end();
      });
      return () => {
        offToken();
        offSession();
      };
    },
    [services.tokens, sessions],
  );
  // The picked workspace belonged to the person who just left; the next one starts afresh.
  useEffect(
    () =>
      onCredentialEnd(() => {
        services.workspace?.clear();
        moveCacheToWorkspace(queryClient, null);
        forgetOperatorAnswer();
      }),
    [onCredentialEnd, services.workspace, queryClient],
  );
  const trial = useSyncExternalStore(subscribeHash, () => TRY_HASH.test(window.location.hash));
  const access = useSyncExternalStore(subscribeHash, () => ACCESS_HASH.test(window.location.hash));
  return (
    // Base UI may not add style elements: the console's CSP has no 'unsafe-inline' (REQ-083).
    <CSPProvider disableStyleElements>
      <ApiProvider services={services}>
        <QueryClientProvider client={queryClient}>
          <SessionsContext value={sessions}>
            <ToastProvider>
              <CloseToastsOnEnd subscribe={onCredentialEnd} />
              {trial ? (
                <TrialPage demo={services.demo} />
              ) : access ? (
                <PageErrorBoundary>
                  <Suspense fallback={<Loading />}>
                    <AccessPages />
                  </Suspense>
                </PageErrorBoundary>
              ) : (
                <RouterProvider router={router} />
              )}
            </ToastProvider>
          </SessionsContext>
        </QueryClientProvider>
      </ApiProvider>
    </CSPProvider>
  );
}
