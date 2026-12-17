// @vitest-environment jsdom
import '../support/dom.js';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Account, MyOrgs } from '@relay/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, json, type Recorded, type Responder } from '../support/fake-api.js';
import { pageHeading, renderConsole, renderSignedIn } from '../support/render.js';
import { signInWithCode } from '../support/sign-in.js';
import { clearFreshSignIn, markFreshSignIn } from '../../src/app/fresh-sign-in.js';
import { clearTwoStepCheck, isTwoStepRequired } from '../../src/app/two-step-prompt.js';

const ACCOUNT: Account = {
  id: 'usr_1',
  email: 'ops@example.com',
  display_name: 'Ops',
  email_verified: true,
  has_password: true,
  totp_enabled: false,
  totp_required: false,
  identities: [],
  sole_owner_of: [],
  created_at: '2026-12-01T10:00:00.000Z',
};
const REQUIRED: Account = { ...ACCOUNT, totp_required: true };
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const ENROLMENT = () => ({
  secret: SECRET,
  otpauth_uri: `otpauth://totp/Relay:ops%40example.com?secret=${SECRET}`,
  expires_at: new Date(Date.now() + 600_000).toISOString(),
});
const SKIP_KEY = 'relay.two-step-skip.usr_1';

const accountReads = (calls: Recorded[]): number =>
  calls.filter((c) => c.method === 'GET' && c.path === '/account').length;

function open(account: Account | null, routes: Record<string, Responder> = {}, hash = '#/') {
  return renderSignedIn({
    hash,
    routes: {
      ...(account === null ? {} : { 'GET /account': () => json(200, account) }),
      ...routes,
    },
  });
}

const guide = () => screen.findByRole('heading', { level: 1, name: 'Set up two-step sign-in' });

afterEach(() => {
  clearFreshSignIn();
  clearTwoStepCheck();
  window.localStorage.clear();
  vi.useRealTimers();
});

describe('two-step guide after sign-in (REQ-799)', () => {
  it('REQ-799: an optional user can skip once; the next sign-in in 14 days asks nothing, after that it asks again', async () => {
    const user = userEvent.setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-13T10:00:00.000Z'));
    markFreshSignIn();
    open(ACCOUNT);
    await guide();
    await user.click(await screen.findByRole('button', { name: 'Skip for now' }));
    expect(await pageHeading('Overview')).toBeInTheDocument();
    expect(window.localStorage.getItem(SKIP_KEY)).toBe('2026-12-13T10:00:00.000Z');
    cleanup();

    vi.setSystemTime(new Date('2026-12-26T10:00:00.000Z'));
    markFreshSignIn();
    const again = open(ACCOUNT);
    expect(await pageHeading('Overview')).toBeInTheDocument();
    await waitFor(() => {
      expect(accountReads(again.calls)).toBe(1);
    });
    expect(screen.queryByRole('button', { name: 'Skip for now' })).toBeNull();
    cleanup();

    vi.setSystemTime(new Date('2026-12-28T10:00:00.000Z'));
    markFreshSignIn();
    open(ACCOUNT);
    await guide();
    expect(await screen.findByRole('button', { name: 'Skip for now' })).toBeInTheDocument();
  });

  it('REQ-799: a required user gets the guide with no Skip, on every page, and can still sign out', async () => {
    const user = userEvent.setup();
    let signedIn = true;
    markFreshSignIn();
    open(REQUIRED, {
      'GET /auth/session': () =>
        signedIn
          ? json(
              200,
              {
                user: { id: 'usr_1', email: 'ops@example.com', display_name: 'Ops' },
                method: 'local',
                created_at: '2026-11-29T10:00:00.000Z',
                expires_at: '2026-11-29T22:00:00.000Z',
                idle_timeout_seconds: 1_800,
              },
              { 'x-relay-event-session': 'a'.repeat(64) },
            )
          : apiError(401, 'unauthorized', 'No active session'),
      'POST /auth/logout': () => {
        signedIn = false;
        return new Response(null, { status: 204 });
      },
    });
    await guide();
    expect(await screen.findByText(/Required: an organization you share/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Skip for now' })).toBeNull();
    window.location.hash = '#/approvals';
    await waitFor(() => {
      expect(document.title).toBe('Approvals · Relay');
    });
    expect(await guide()).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ops' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in to Relay' })).toBeInTheDocument();
  });

  it('REQ-799: a page refused until two-step is on shows the guide without Skip, then loads', async () => {
    const user = userEvent.setup();
    let enabled = false;
    const view = open(
      ACCOUNT,
      {
        'GET /account': () => json(200, { ...ACCOUNT, totp_enabled: enabled }),
        'GET /runs': () =>
          enabled
            ? json(200, { runs: [], next_cursor: null })
            : apiError(403, 'totp_enrolment_required', 'Turn on TOTP on your account page first.'),
        'POST /account/totp': () => json(201, ENROLMENT()),
        'POST /account/totp/confirm': () => {
          enabled = true;
          return new Response(null, { status: 204 });
        },
      },
      '#/runs',
    );
    await guide();
    // The page under the person's focus is gone, so focus moves to the guide's first step.
    expect(await screen.findByRole('heading', { name: 'Why two-step' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Skip for now' })).toBeNull();
    expect(await screen.findByText(/Required: an organization you share/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Current password'), 'my-password-1');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(await screen.findByRole('button', { name: 'It’s added' }));
    await user.click(await screen.findByRole('textbox', { name: 'Digit 1 of 6' }));
    await user.keyboard('123456{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    expect(await pageHeading('Runs')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText('Turn on TOTP on your account page first.')).toBeNull();
    });
    expect(view.calls.filter((c) => c.path === '/runs').length).toBeGreaterThanOrEqual(2);
  });

  it('REQ-799: signing out drops a refusal, so the next person in the tab starts clean', async () => {
    const user = userEvent.setup();
    let signedIn = true;
    const view = open(
      REQUIRED,
      {
        'GET /runs': () =>
          apiError(403, 'totp_enrolment_required', 'Turn on TOTP on your account page first.'),
        'GET /auth/session': () =>
          signedIn
            ? json(
                200,
                {
                  user: { id: 'usr_1', email: 'ops@example.com', display_name: 'Ops' },
                  method: 'local',
                  created_at: '2026-11-29T10:00:00.000Z',
                  expires_at: '2026-11-29T22:00:00.000Z',
                  idle_timeout_seconds: 1_800,
                },
                { 'x-relay-event-session': 'a'.repeat(64) },
              )
            : apiError(401, 'unauthorized', 'No active session'),
        'POST /auth/logout': () => {
          signedIn = false;
          return new Response(null, { status: 204 });
        },
      },
      '#/runs',
    );
    await guide();
    expect(isTwoStepRequired(view.queryClient)).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Ops' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    await screen.findByRole('heading', { name: 'Sign in to Relay' });
    expect(isTwoStepRequired(view.queryClient)).toBe(false);
    expect(window.sessionStorage.getItem('relay.two-step-check')).toBeNull();
  });

  it('REQ-799: a provider sign-in keeps the mark across the page load that brings it back', async () => {
    markFreshSignIn(true);
    expect(window.sessionStorage.getItem('relay.two-step-check')).toBe('1');
    // The tab reloads: memory is gone, only the stored mark is left.
    clearTwoStepCheck();
    window.sessionStorage.setItem('relay.two-step-check', '1');
    open(ACCOUNT);
    await guide();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Skip for now' }));
    await waitFor(() => {
      expect(window.sessionStorage.getItem('relay.two-step-check')).toBeNull();
    });
  });

  it('REQ-799: a sign-in over a still signed-in cookie keeps its own two-step mark', async () => {
    const user = userEvent.setup();
    // The enrolment refusal shows the sign-in page over the old cookie; another account signs in.
    open(
      ACCOUNT,
      {
        'POST /auth/login': () =>
          json(200, {
            user: { id: 'usr_1', email: 'ops@example.com', display_name: 'Ops' },
            method: 'local',
            created_at: '2026-11-29T11:00:00.000Z',
            expires_at: '2026-11-29T23:00:00.000Z',
            idle_timeout_seconds: 1_800,
          }),
      },
      '#/sign-in?error=totp_enrolment_required',
    );
    await signInWithCode(user, {
      email: 'ops@example.com',
      password: 'correct horse battery staple',
      code: '123456',
    });
    expect(await guide()).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Skip for now' })).toBeInTheDocument();
  });

  it('REQ-799: two-step on, or a provider-only account, reads the account once and shows the page', async () => {
    for (const account of [
      { ...REQUIRED, totp_enabled: true },
      { ...REQUIRED, has_password: false },
    ]) {
      markFreshSignIn();
      const view = open(account);
      expect(await pageHeading('Overview')).toBeInTheDocument();
      await waitFor(() => {
        expect(accountReads(view.calls)).toBe(1);
      });
      expect(screen.queryByRole('heading', { name: 'Set up two-step sign-in' })).toBeNull();
      // Decided: nothing keeps watching the account, so a broad re-read leaves it alone.
      await view.queryClient.invalidateQueries();
      await pageHeading('Overview');
      expect(accountReads(view.calls)).toBe(1);
      cleanup();
    }
  });

  it('REQ-799: the demo account, the core profile, a token tab and a plain reload read no account', async () => {
    markFreshSignIn();
    const demo = open(REQUIRED, {
      'GET /auth/methods': () =>
        json(200, { local: true, oidc: false, demo_account: { email: 'ops@example.com' } }),
    });
    expect(await pageHeading('Overview')).toBeInTheDocument();
    expect(accountReads(demo.calls)).toBe(0);
    cleanup();

    markFreshSignIn();
    const graded = open(REQUIRED, {
      'GET /ops/flags': () => json(200, { profile: 'graded', flags: [] }),
    });
    await pageHeading(/./);
    expect(accountReads(graded.calls)).toBe(0);
    cleanup();

    markFreshSignIn();
    const token = renderConsole({ hash: '#/workflows' });
    await pageHeading('Workflows');
    expect(accountReads(token.calls)).toBe(0);
    cleanup();
    clearTwoStepCheck();

    const reload = open(REQUIRED);
    expect(await pageHeading('Overview')).toBeInTheDocument();
    expect(accountReads(reload.calls)).toBe(0);
    expect(screen.queryByRole('heading', { name: 'Set up two-step sign-in' })).toBeNull();
  });

  it('REQ-799: opening the guide on purpose clears a skip', async () => {
    window.localStorage.setItem(SKIP_KEY, new Date().toISOString());
    open(ACCOUNT, {}, '#/two-step');
    await guide();
    await waitFor(() => {
      expect(window.localStorage.getItem(SKIP_KEY)).toBeNull();
    });
  });

  it('REQ-799: someone in two orgs sees the two-step guide first, then the org ask', async () => {
    const user = userEvent.setup();
    const orgs: MyOrgs = {
      orgs: [
        {
          id: 'org_1',
          slug: 'acme',
          name: 'Acme',
          role: 'admin',
          personal: false,
          workspaces: [
            { id: 'ws_1', slug: 'prod', name: 'Production', role: 'editor', archived: false },
          ],
        },
        {
          id: 'org_2',
          slug: 'ada',
          name: 'Ada',
          role: 'owner',
          personal: true,
          workspaces: [{ id: 'ws_9', slug: 'main', name: 'Main', role: 'owner', archived: false }],
        },
      ],
      last_used: { org_id: 'org_1', workspace_id: 'ws_1' },
      can_create_org: true,
    };
    let answer: (() => void) | undefined;
    markFreshSignIn();
    open(ACCOUNT, {
      // The account answers late, after the orgs: the picker still waits for the check.
      'GET /account': () =>
        new Promise<Response>((resolve) => {
          answer = () => {
            resolve(json(200, ACCOUNT));
          };
        }),
      'GET /me/orgs': () => json(200, orgs),
      'GET /ops/flags': () =>
        json(200, {
          profile: 'production',
          flags: [
            {
              name: 'RELAY_TENANCY',
              value: true,
              source: 'env',
              graded: 'forced_off',
              description: 'Multi-tenant mode',
            },
          ],
        }),
    });
    await screen.findByRole('combobox', { name: /Acme, Production workspace/ }, { timeout: 3_000 });
    await waitFor(() => {
      expect(answer).toBeDefined();
    });
    expect(screen.queryByRole('alertdialog', { name: 'Choose an organization' })).toBeNull();
    answer?.();
    await guide();
    expect(screen.queryByRole('alertdialog', { name: 'Choose an organization' })).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Skip for now' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Choose an organization' });
    expect(within(ask).getByRole('radio', { name: /Acme/ })).toBeChecked();
  });
});
