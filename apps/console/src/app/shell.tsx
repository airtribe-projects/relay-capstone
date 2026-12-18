import { Outlet, useRouter } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  lazy,
  Suspense,
  use,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type JSX,
} from 'react';
import { useApi } from '../api/api-context.js';
import { checkToken } from './token-check.js';
import { notifyRunEventSignOut } from '../api/run-events.js';
import { probeSession } from '../api/session-probe.js';
import type { SessionStore } from '../api/session-store.js';
import { AppShell, EnvironmentBadge } from '../components/app-shell.js';
import { WorkspaceCard } from '../components/workspace-card.js';
import { QueueFooter } from '../components/queue-footer.js';
import { usePhone } from '../components/phone-tabbar.js';
import { usePendingApprovalCount } from '../hooks/use-pending-approvals.js';
import { CircleQuestionMark, ICON } from '../components/icons.js';
import { Button } from '../components/button.js';
import { PageErrorBoundary } from '../components/error-boundary.js';
import {
  useBootFlags,
  useCachedBootFlags,
  multiTenancyEnabled,
  useProfile,
} from '../hooks/use-profile.js';
import { useOperatorNav } from '../hooks/use-operator-nav.js';
import { useToken } from '../hooks/use-token.js';
import { clearRunLink, handleSkippedTransitions, nameRunLink } from '../motion/transitions.js';
import { SetupGate } from '../routes/setup-context.js';
import { TwoStepGate } from '../routes/two-step-gate.js';
import { TokenPage } from '../routes/token-page.js';
import { LiveIndicator } from '../components/live-indicator.js';
import {
  ACCOUNT_BUTTON,
  ApprovalsBell,
  ThemeButton,
  TOP_ICON_BUTTON,
} from '../components/top-bar-buttons.js';
import { AnnouncerProvider } from './announcer.js';
import { useCurrentRoute } from './current-route.js';
import { mainNav } from './main-nav.js';
import { useSidebarCollapsed } from './sidebar-state.js';
import { hrefFor } from './router.js';
import { KeyboardShortcuts } from './keyboard-shortcuts.js';
import { SectionBoundary } from '../components/section-boundary.js';
import { ViewShortcut } from './view-shortcut.js';
import { defaultViewFor, useView } from './view.js';
import { LiveProvider } from './live.js';
import { clearFreshSignIn } from './fresh-sign-in.js';
import { takeChatLink } from './pending-chat-link.js';
import { takePendingInvite } from './pending-invite.js';
import { moveCacheToWorkspace } from './query-client.js';
import { barCrumbsFor, sectionOf, titleFor } from './page-title.js';
import { useCachedWorkflowName } from '../hooks/use-workflows.js';
import { confirmSigningOut, setDefaultView } from './settings.js';

// Base UI's menu and its positioning code only matter once someone is signed in, so they load
// after the first paint instead of with every page (REQ-244 budget).

// Signed-in visits never need the sign-in page, so it stays out of the first bundle (REQ-088).
const SignInPage = lazy(async () => {
  const module = await import('../routes/sign-in-page.js');
  return { default: module.SignInPage };
});
const UserMenu = lazy(async () => {
  const m = await import('../components/user-menu.js');
  return { default: m.UserMenu };
});

const OrgSwitcher = lazy(async () => {
  const m = await import('../components/org-switcher.js');
  return { default: m.OrgSwitcher };
});

const HelpMenu = lazy(async () => {
  const m = await import('../components/help-menu.js');
  return { default: m.HelpMenu };
});

/**
 * The org and workspace menu, on multi-tenant installs only (REQ-731). It is the sidebar's
 * workspace card, or its square on the rail, as in the app preview (D-3312).
 */
function SwitcherSlot(props: { variant: 'card' | 'rail' }): JSX.Element | null {
  const boot = useBootFlags();
  const { workspace } = useApi();
  const cache = useQueryClient();
  const multi = multiTenancyEnabled(boot);
  // Outside multi mode nothing may pick a workspace, so a leftover pick is dropped.
  useEffect(() => {
    if (boot !== undefined && !multi) {
      if (workspace !== undefined && workspace.get() !== null) {
        workspace.clear();
        moveCacheToWorkspace(cache, null);
      }
      clearFreshSignIn();
    }
  }, [boot, multi, workspace, cache]);
  if (!multi) return null;
  return (
    <SectionBoundary fallback="The workspace menu couldn’t load. Reload the page to use it.">
      {/* A named region, so the switcher sits in a landmark in the sidebar column (D-3312). */}
      <section aria-label="Workspace" className="contents">
        <Suspense fallback={null}>
          <OrgSwitcher variant={props.variant} />
        </Suspense>
      </section>
    </SectionBoundary>
  );
}

/**
 * What sits under the brand row: the switcher as the workspace card on multi installs, else the
 * card that names the one workspace (D-3135, D-3312). The rail keeps the switcher's square only.
 */
function SidebarWorkspace(props: { rail: boolean }): JSX.Element {
  const multi = multiTenancyEnabled(useBootFlags());
  return (
    <>
      <SwitcherSlot variant={props.rail ? 'rail' : 'card'} />
      {!multi && !props.rail && <WorkspaceCard />}
    </>
  );
}

/** The session store the shell gates on, provided by `App`. */
export const SessionsContext = createContext<SessionStore | null>(null);

/** The badge for a signed-in session; mounted only then, so token tabs never ask (REQ-241). */
function SessionEnvironment(): JSX.Element | null {
  const profile = useProfile();
  return profile === null ? null : <EnvironmentBadge profile={profile} />;
}

/**
 * The frame with the Approvals item's count (D-3130). Rendered inside `LiveProvider` on a
 * session, so the count's poll pauses with live updates; a token tab never reads it.
 */
function CountedShell(props: ComponentProps<typeof AppShell> & { signedIn: boolean }): JSX.Element {
  const { signedIn, nav, ...rest } = props;
  const count = usePendingApprovalCount(signedIn);
  const approvals = hrefFor({ name: 'approvals' });
  return (
    <AppShell
      {...rest}
      bell={signedIn ? <ApprovalsBell href={approvals} count={count} /> : undefined}
      nav={
        count === null
          ? nav
          : nav.map((item) => (item.href === approvals ? { ...item, count } : item))
      }
    />
  );
}

function useSession(sessions: SessionStore) {
  return useSyncExternalStore(sessions.subscribe, sessions.get);
}

/**
 * The root route's component: gates on a token or a session, then frames the matched page in
 * the app shell (REQ-241). The page itself comes from the router's `<Outlet />` (REQ-243).
 */
export function Shell(): JSX.Element {
  const { client, tokens } = useApi();
  const sessions = use(SessionsContext);
  if (sessions === null) throw new Error('Shell needs a SessionsContext');
  const router = useRouter();
  const token = useToken();
  const session = useSession(sessions);
  const signedIn = token === null && session.status === 'signed_in';
  const route = useCurrentRoute(signedIn);
  // The workflow page's own read names it in the crumbs (D-3323).
  const crumbName = useCachedWorkflowName(
    signedIn && (route.name === 'workflow' || route.name === 'workflow_tests')
      ? route.workflowId
      : null,
  );
  const view = useView();
  // From the cache the shell's badge fills, so a token tab asks for nothing (REQ-257).
  const cachedBoot = useCachedBootFlags();
  const operatorNav = useOperatorNav(signedIn);
  const role =
    token === null && session.status === 'signed_in' ? session.session.workspace_role : undefined;
  // Read while rendering, before the first paint, so the rail never flashes (D-3133).
  // A laptop's collapsed choice must not turn the phone sheet's switcher into the rail square.
  const phone = usePhone();
  const [collapsed, setCollapsed] = useSidebarCollapsed(signedIn ? session.session.user.id : null);
  // Before paint, so a viewer's first page never flashes in the Developer view. A token tab has
  // no role and stays on the brand default (REQ-359).
  useLayoutEffect(() => {
    setDefaultView(defaultViewFor(role));
  }, [role]);
  // A token that disappears without a sign-out was refused by the api (401).
  const [previous, setPrevious] = useState(token);
  const [expired, setExpired] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const queryClient = useQueryClient();
  if (previous !== token) {
    setPrevious(token);
    if (token === null) setExpired(true);
  }

  // Asked once, only when the tab starts without a token. A tab that holds one is a token tab
  // for good, so its calls, a refused token's included, are exactly v1's.
  useEffect(() => {
    if (session.status !== 'checking') return;
    if (token !== null) {
      sessions.set({ status: 'token_only' });
      return;
    }
    // Aborted on cleanup, so StrictMode's second mount or an unmount leaves no call behind.
    const abort = new AbortController();
    void probeSession(client, abort.signal).then((state) => {
      if (!abort.signal.aborted) sessions.set(state);
    });
    return () => {
      abort.abort();
    };
  }, [client, sessions, token, session.status]);

  // An OIDC enrolment refusal must stay visible even when the browser still has an old cookie.
  const enrolmentRefused = route.name === 'sign_in' && route.error === 'totp_enrolment_required';
  const inConsole = token !== null || (signedIn && !enrolmentRefused);

  useEffect(() => {
    const outside =
      session.status === 'signed_out' || enrolmentRefused ? 'Sign in · Relay' : 'API token · Relay';
    document.title = inConsole ? titleFor(route) : outside;
  }, [enrolmentRefused, inConsole, route, session.status]);
  // The clicked run link carries the run's id into the run page's heading (REQ-351).
  useEffect(() => {
    document.addEventListener('click', nameRunLink, true);
    const unsubscribe = router.subscribe('onResolved', clearRunLink);
    const restore = handleSkippedTransitions();
    return () => {
      document.removeEventListener('click', nameRunLink, true);
      unsubscribe();
      restore();
    };
  }, [router]);
  useEffect(() => {
    if (inConsole && route.name === 'sign_in' && !window.location.hash.startsWith('#/invite/')) {
      // A session lands on its overview (REQ-248); a token tab on v1's list.
      void router.navigate({ to: signedIn ? '/' : '/workflows', replace: true });
    }
  }, [inConsole, route.name, router, signedIn]);

  // A chat link page left for a provider sign-in opens again once that sign-in lands here.
  useEffect(() => {
    if (!signedIn) return;
    const link = takeChatLink();
    if (link !== null) window.location.hash = link;
  }, [signedIn]);

  const tokenPage = (
    <TokenPage
      expired={expired}
      check={(value, signal) => checkToken(client, value, signal)}
      onSubmit={(value) => {
        setExpired(false);
        tokens.set(value);
      }}
    />
  );

  if (token === null) {
    // Until the api answers, and on an api without sign-in, the v1 token prompt.
    if (session.status === 'checking' || session.status === 'token_only') return tokenPage;
    if (!inConsole) {
      return (
        <Suspense fallback={null}>
          <SignInPage
            methods={session.methods}
            ended={!enrolmentRefused && session.status === 'signed_out' && session.ended}
            error={route.name === 'sign_in' ? route.error : null}
            onSignedIn={(view, runEventSession) => {
              // An invite waiting on this sign-in opens next (D-2127). It lives outside the
              // router, so the address moves first and the sign-in redirect below stands aside.
              const invite = takePendingInvite();
              if (invite !== null) window.location.hash = `#/invite/${encodeURIComponent(invite)}`;
              sessions.set({
                status: 'signed_in',
                methods: session.methods,
                session: view,
                runEventSession,
              });
              if (invite === null && route.name === 'sign_in') {
                void router.navigate({ to: '/', replace: true });
              }
            }}
            onUseToken={() => {
              sessions.set({ status: 'token_only' });
              if (route.name === 'sign_in')
                void router.navigate({ to: '/workflows', replace: true });
            }}
          />
        </Suspense>
      );
    }
  }

  const userName =
    session.status === 'signed_in'
      ? session.session.user.display_name?.trim() || session.session.user.email
      : '';
  // The account menu's second line: who, and the role here when the session has one.
  const userDetail =
    session.status === 'signed_in'
      ? [
          session.session.user.email,
          role === undefined ? null : role.charAt(0).toUpperCase() + role.slice(1),
        ]
          .filter((part) => part !== null && part !== userName)
          .join(' · ') || undefined
      : undefined;
  const user =
    token !== null ? (
      <>
        <span className="text-sm text-fg-muted">API token</span>
        <Button
          variant="secondary"
          onClick={() => {
            setExpired(false);
            setPrevious(null);
            tokens.clear();
          }}
        >
          Forget token
        </Button>
      </>
    ) : session.status === 'signed_in' ? (
      <>
        {/* A Help chunk that won't load (an old tab after a deploy) costs the button only. */}
        <SectionBoundary fallback="Help couldn’t load. Reload the page to use it.">
          <Suspense
            fallback={
              <span className={TOP_ICON_BUTTON}>
                <CircleQuestionMark {...ICON} size={16} />
                <span className="sr-only">Help</span>
              </span>
            }
          >
            <HelpMenu />
          </Suspense>
        </SectionBoundary>
        <ThemeButton />
      </>
    ) : null;
  const account =
    token === null && session.status === 'signed_in' ? (
      <Suspense
        fallback={
          <span className={ACCOUNT_BUTTON}>
            {/* Holds the initials square's place until the menu loads, so the bar keeps its width (D-3024). */}
            <span aria-hidden="true" className="size-7 shrink-0 rounded-control bg-subtle" />
            <span className="sr-only">{userName}</span>
          </span>
        }
      >
        <UserMenu
          name={userName}
          detail={userDetail}
          signingOut={signingOut}
          onSignOut={() => {
            if (!confirmSigningOut(queryClient)) return;
            const methods = session.methods;
            const generation = sessions.generation();
            setSigningOut(true);
            setSignOutFailed(false);
            // Polls stop first, so a late 401 can't read as the session having ended.
            void queryClient.cancelQueries();
            // The cookie is HttpOnly, so only the api can end it: signed out only once it has,
            // or the next person at this browser would be let back in on a reload.
            client
              .request('/auth/logout', { method: 'POST', cookieOnly: true })
              .then(() => {
                // The session may have ended meanwhile and a new one begun, which this must keep.
                const current = sessions.get().status === 'signed_in';
                if (current && sessions.generation() === generation)
                  sessions.set({ status: 'signed_out', methods, ended: false });
                notifyRunEventSignOut(session.runEventSession);
              })
              .catch(() => {
                setSignOutFailed(true);
              })
              .finally(() => {
                setSigningOut(false);
              });
          }}
        />
      </Suspense>
    ) : null;

  const section = sectionOf(route);
  // Health is an owner's or admin's on production (REQ-433); single mode's member holds every
  // right. The builder hides the sidebar, so it doesn't mount there either (D-3131).
  const showQueue =
    signedIn &&
    cachedBoot?.profile === 'production' &&
    (role === undefined || role === 'admin' || role === 'owner') &&
    route.name !== 'builder' &&
    // The System health landing shows the whole report and reads it itself (REQ-433, D-3220).
    !(route.name === 'settings' && route.page === 'admin') &&
    // An admin's overview shows Queue and workers from its own read (D-3199), so the same rule holds.
    !(route.name === 'overview' && (role === 'admin' || role === 'owner'));
  const nav = mainNav({ signedIn, route, section, boot: cachedBoot, role, operator: operatorNav });

  // Keyed by route, so moving to another page clears a caught error.
  const page = (
    <PageErrorBoundary key={JSON.stringify(route)}>
      <Outlet />
    </PageErrorBoundary>
  );
  const shell = (
    <CountedShell
      signedIn={signedIn}
      nav={nav}
      // Only a signed-in session asks for the badge: token tabs keep exactly v1's calls.
      environment={
        signedIn ? (
          <>
            <SessionEnvironment />
            <LiveIndicator />
          </>
        ) : null
      }
      user={user}
      account={account}
      workspace={signedIn ? <SidebarWorkspace rail={collapsed && !phone} /> : null}
      footer={showQueue ? <QueueFooter /> : null}
      // A session's choice, saved per user; a token tab keeps the full sidebar (D-3133).
      collapsed={signedIn && collapsed}
      onCollapsedChange={signedIn ? setCollapsed : undefined}
      // The top bar names the page for a session; a token tab keeps v1's bar (D-2282).
      title={signedIn ? barCrumbsFor(route, view, crumbName) : undefined}
      // Only a session gets the builder; a token tab's notice keeps the frame (REQ-315).
      focus={signedIn && route.name === 'builder'}
    >
      {signOutFailed && <p role="alert">Couldn&apos;t sign out. Try again.</p>}
      {signedIn ? (
        <SetupGate methods={session.methods} session={session.session}>
          <TwoStepGate methods={session.methods} session={session.session}>
            {page}
          </TwoStepGate>
        </SetupGate>
      ) : (
        page
      )}
    </CountedShell>
  );
  // Adaptive polling, the pause and the announcer are v2's; a token tab polls exactly like v1.
  return signedIn ? (
    <LiveProvider
      key={session.runEventSession}
      session={session.runEventSession}
      onSessionEnded={sessions.ended}
    >
      <AnnouncerProvider>
        <ViewShortcut />
        {shell}
        <KeyboardShortcuts nav={nav} />
      </AnnouncerProvider>
    </LiveProvider>
  ) : (
    shell
  );
}
