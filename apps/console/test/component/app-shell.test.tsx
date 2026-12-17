// @vitest-environment jsdom
import '../support/dom.js';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FlagsResponse, SessionView } from '@relay/contract';
import { createMemoryHistory } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../../src/api/api-fetch.js';
import { createSessionStore } from '../../src/api/session-store.js';
import { createTokenStore } from '../../src/api/token-store.js';
import { App } from '../../src/app/app.js';
import { createQueryClient } from '../../src/app/query-client.js';
import { axeViolations } from '../support/axe.js';
import { apiError, fakeFetch, json, type Responder } from '../support/fake-api.js';
import { LANDING_ROUTES, renderConsole } from '../support/render.js';
import { workflowFor } from '../support/fixtures.js';
import { signInWithCode } from '../support/sign-in.js';

const SESSION: SessionView = {
  user: { id: 'usr_1', email: 'ops@example.com', display_name: 'Ops' },
  method: 'local',
  created_at: '2026-11-29T10:00:00.000Z',
  expires_at: '2026-11-29T22:00:00.000Z',
  idle_timeout_seconds: 1_800,
};
const FLAGS: FlagsResponse = { profile: 'production', flags: [] };

/** A signed-in session, as main.tsx wires it. */
function renderSignedIn(
  routes: Record<string, Responder>,
  hash = '#/workflows',
  session: SessionView = SESSION,
) {
  window.location.hash = hash;
  const tokens = createTokenStore(window.sessionStorage);
  const sessions = createSessionStore();
  const fake = fakeFetch({
    ...LANDING_ROUTES,
    'GET /auth/methods': () => json(200, { local: true, oidc: false }),
    'GET /auth/session': () => json(200, session),
    'GET /workflows': () => json(200, []),
    ...routes,
  });
  const client = createApiClient({ fetch: fake.fetch, tokens, onSessionEnded: sessions.ended });
  render(<App services={{ client, tokens, sessions }} queryClient={createQueryClient()} />);
  return { calls: fake.calls };
}

const nav = () => screen.getByRole('navigation', { name: 'Main' });
const current = () =>
  within(nav())
    .getAllByRole('link')
    .filter((a) => a.getAttribute('aria-current') === 'page')
    .map((a) => a.textContent);

describe('app shell', () => {
  it('REQ-241: the main navigation lists each section and marks the current one', async () => {
    renderConsole({ hash: '#/workflows', routes: { 'GET /workflows': () => json(200, []) } });
    const links = within(nav()).getAllByRole('link');
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Workflows', '#/workflows'],
      ['Runs', '#/runs'],
      ['Approvals', '#/approvals'],
    ]);
    expect(current()).toEqual(['Workflows']);
    // A detail page counts as its section.
    window.location.hash = '#/runs/run_1';
    await waitFor(() => {
      expect(current()).toEqual(['Runs']);
    });
    window.location.hash = '#/approvals';
    await waitFor(() => {
      expect(current()).toEqual(['Approvals']);
    });
    window.location.hash = '#/nowhere';
    await waitFor(() => {
      expect(current()).toEqual([]);
    });
  });

  it('REQ-241: each page names the browser tab, page first', async () => {
    renderConsole({ hash: '#/workflows', routes: { 'GET /workflows': () => json(200, []) } });
    await waitFor(() => {
      expect(document.title).toBe('Workflows · Relay');
    });
    window.location.hash = '#/runs?workflowId=wf_expense_approval';
    await waitFor(() => {
      expect(document.title).toBe('Runs of wf_expense_approval · Relay');
    });
    window.location.hash = '#/runs/run_1';
    await waitFor(() => {
      expect(document.title).toBe('Run run_1 · Relay');
    });
    window.location.hash = '#/workflows/wf_a';
    await waitFor(() => {
      expect(document.title).toBe('Workflow wf_a · Relay');
    });
    window.location.hash = '#/approvals';
    await waitFor(() => {
      expect(document.title).toBe('Approvals · Relay');
    });
    window.location.hash = '#/nowhere';
    await waitFor(() => {
      expect(document.title).toBe('Page not found · Relay');
    });
  });

  it('REQ-241: each page title is the one level-1 heading', async () => {
    renderConsole({
      hash: '#/workflows',
      routes: {
        'GET /workflows': () => json(200, []),
        'GET /approvals?status=pending': () => json(200, []),
      },
    });
    const main = screen.getByRole('main');
    expect(
      within(main)
        .getAllByRole('heading', { level: 1 })
        .map((h) => h.textContent),
    ).toEqual(['Workflows']);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    const pages: [hash: string, name: string][] = [
      ['#/approvals', 'Pending approvals'],
      ['#/nowhere', 'Page not found'],
    ];
    for (const [hash, name] of pages) {
      window.location.hash = hash;
      expect(await screen.findByRole('heading', { level: 1, name })).toBeInTheDocument();
      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    }
  });

  it('REQ-241: the skip link moves focus to the page without changing the route', async () => {
    const user = userEvent.setup();
    renderConsole({ hash: '#/workflows', routes: { 'GET /workflows': () => json(200, []) } });
    await user.tab();
    const skip = screen.getByRole('link', { name: 'Skip to main content' });
    expect(skip).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('main')).toHaveFocus();
    expect(window.location.hash).toBe('#/workflows');
  });

  it('REQ-241: a token tab shows the token and asks for nothing beyond v1', async () => {
    const { calls } = renderConsole({
      hash: '#/workflows',
      routes: { 'GET /workflows': () => json(200, []), 'GET /ops/flags': () => json(200, FLAGS) },
    });
    const banner = screen.getByRole('banner');
    expect(within(banner).getByText('API token')).toBeInTheDocument();
    expect(within(banner).getByRole('button', { name: 'Forget token' })).toBeInTheDocument();
    await waitFor(() => {
      expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /workflows']);
    });
    expect(within(banner).queryByText(/Environment/)).not.toBeInTheDocument();
  });

  it('REQ-241: a signed-in session shows who and the environment the api runs as', async () => {
    const { calls } = renderSignedIn({ 'GET /ops/flags': () => json(200, FLAGS) });
    const banner = await screen.findByRole('banner');
    expect(await within(banner).findByText('prod')).toBeInTheDocument();
    expect(banner).toHaveTextContent('Environment: production');
    expect(banner).toHaveTextContent('Ops');
    // The user menu is a lazy chunk; its fallback shows the name as text first.
    expect(await within(banner).findByRole('button', { name: 'Ops' })).toBeInTheDocument();
    expect(calls.filter((c) => c.path === '/ops/flags')).toHaveLength(1);
  });

  it('REQ-241: when the flags call fails the badge is left out, with no banner and no retry', async () => {
    const { calls } = renderSignedIn({
      'GET /ops/flags': () => apiError(503, 'database_unavailable', 'down'),
    });
    expect(await screen.findByRole('button', { name: 'Ops' })).toBeInTheDocument();
    await waitFor(() => {
      expect(calls.filter((c) => c.path === '/ops/flags')).toHaveLength(1);
    });
    expect(within(screen.getByRole('banner')).queryByText(/Environment/)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('REQ-241: a page that mounts after the flags call failed reads the failure, not the api again', async () => {
    const { calls } = renderSignedIn({
      'GET /ops/flags': () => apiError(503, 'database_unavailable', 'down'),
    });
    const flagCalls = () => calls.filter((c) => c.path === '/ops/flags');
    await waitFor(() => {
      expect(flagCalls()).toHaveLength(1);
    });
    await screen.findByRole('heading', { level: 1, name: 'Workflows' });
    // Another reader of the flags mounts only now, after the failure is cached.
    window.location.hash = '#/new';
    await screen.findByRole('heading', { level: 1, name: 'How do you want to start?' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(flagCalls()).toHaveLength(1);
    // The page shows the failure and leaves the next read to its own Try again.
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(flagCalls()).toHaveLength(1);
    await userEvent.setup().click(retry);
    await waitFor(() => {
      expect(flagCalls()).toHaveLength(2);
    });
  });

  it('REQ-241, REQ-084: the shell has no axe violations when signed in', async () => {
    renderSignedIn({ 'GET /ops/flags': () => json(200, FLAGS) });
    await screen.findByText('prod');
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('REQ-241, REQ-084: the shell has no axe violations with a token', async () => {
    renderConsole({ hash: '#/workflows', routes: { 'GET /workflows': () => json(200, []) } });
    await screen.findByRole('heading', { level: 1, name: 'Workflows' });
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('REQ-241: the next session asks for the badge again, so none carries over', async () => {
    const user = userEvent.setup();
    let signedIn = true;
    const { calls } = renderSignedIn({
      'GET /ops/flags': () => json(200, FLAGS),
      'GET /auth/session': () =>
        signedIn ? json(200, SESSION) : apiError(401, 'unauthorized', 'No active session'),
      'POST /auth/logout': () => {
        signedIn = false;
        return new Response(null, { status: 204 });
      },
      'POST /auth/login': () => json(200, SESSION),
    });
    await screen.findByText('prod');
    await user.click(screen.getByRole('button', { name: 'Ops' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in to Relay' })).toBeInTheDocument();
    await waitFor(() => {
      expect(document.title).toBe('Sign in · Relay');
    });
    await signInWithCode(user, {
      email: 'ops@example.com',
      password: 'correct horse battery staple',
      code: '123456',
    });
    expect(await screen.findByText('prod')).toBeInTheDocument();
    expect(calls.filter((c) => c.path === '/ops/flags')).toHaveLength(2);
  });

  it('REQ-241: the account menu shows who, picks the theme in place and ends with Sign out', async () => {
    const user = userEvent.setup();
    renderSignedIn({ 'GET /ops/flags': () => json(200, FLAGS) }, '#/workflows', {
      ...SESSION,
      workspace_role: 'owner',
    });
    await user.click(await screen.findByRole('button', { name: 'Ops' }));
    const menu = await screen.findByRole('menu');
    expect(menu.querySelector('[data-account-head]')).toHaveTextContent(
      'Opsops@example.com · Owner',
    );
    const items = [...menu.querySelectorAll('[role^="menuitem"]')].map((item) => item.textContent);
    expect(items).toEqual(['System', 'Light', 'Dark', 'Account', 'Appearance', 'Sign out']);
    const dark = within(menu).getByRole('menuitemradio', { name: 'Dark' });
    expect(within(menu).getByRole('menuitemradio', { name: 'System' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await user.click(dark);
    // The theme applies at once and the menu stays open to try another.
    expect(document.documentElement.dataset['theme']).toBe('dark');
    expect(window.localStorage.getItem('relay.appearance.theme')).toBe('dark');
    expect(dark).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await user.click(within(menu).getByRole('menuitemradio', { name: 'System' }));
    expect(document.documentElement.dataset['theme']).toBe('system');
  });

  it('REQ-241: the token prompt names the tab after itself', async () => {
    renderConsole({ token: null });
    expect(await screen.findByLabelText('API token')).toBeInTheDocument();
    await waitFor(() => {
      expect(document.title).toBe('API token · Relay');
    });
  });

  it('REQ-241: a modified click on the skip link is left to the browser', async () => {
    const user = userEvent.setup();
    renderConsole({ hash: '#/workflows', routes: { 'GET /workflows': () => json(200, []) } });
    const skip = screen.getByRole('link', { name: 'Skip to main content' });
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
    skip.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(screen.getByRole('main')).not.toHaveFocus();
    await user.click(skip);
    expect(screen.getByRole('main')).toHaveFocus();
  });

  // D-2990, D-3313: the sidebar column and the phone tab bar are the exemptions; the title stays pinned (REQ-702).
  it('REQ-241: nothing in the console source is sticky or fixed (D-390)', () => {
    // jsdom's import.meta.url isn't a file URL, so find the source from the working directory.
    const src = join(process.cwd().replace(/\/apps\/console$/, ''), 'apps/console/src');
    const sources = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.(tsx?|css)$/.test(f))
      // The shared dialog frame (REQ-795) holds the popup and backdrop classes the dialogs use.
      .filter((f) => f.split('\\').join('/') !== 'components/dialog-frame.ts')
      .map((f) => readFileSync(join(src, f), 'utf8'));
    expect(sources.length).toBeGreaterThan(10);
    for (const file of sources) {
      // A modal's backdrop and popup cover the viewport by design, and only while open (D-334);
      // nothing else may be fixed.
      if (/<(Alert)?Dialog\.Popup\b/.test(file)) continue;
      // The toast stack sits in one corner while a toast is up, and each can be dismissed
      // (D-589): only the viewport's own class list is exempt, not the rest of its file.
      // The sidebar column stays in view beside the page, never over it (D-2990): only its own
      // class list is exempt, so the top bar and everything else still scroll with the page.
      const source = file
        .replace(/(<Toast\.Viewport\b[^>]*?)className="[^"]*"/, '$1')
        .replace(/const SIDEBAR_COLUMN =\s*'[^']*'/, '')
        // The phone tab bar sits on the bottom edge as the preview's tabs do (D-3313); the page pads
        // itself clear, and only the bar's own class list is exempt.
        .replace(/const TAB_BAR =\s*'[^']*'/, '');
      // Every class list, whether written in className or kept in a constant.
      for (const [, classes] of source.matchAll(/["'`]([^"'`\n]*)["'`]/g)) {
        expect(classes?.split(/\s+/) ?? []).not.toEqual(
          expect.arrayContaining([expect.stringMatching(/^([a-z-]+:)*(sticky|fixed)$/)]),
        );
      }
      expect(source).not.toMatch(/position:\s*(sticky|fixed)/);
    }
  });

  it('REQ-241: a signed-in nav groups its sections under Build, AI and Admin labels, each link with an icon', async () => {
    renderSignedIn({ 'GET /ops/flags': () => json(200, FLAGS) });
    const main = await screen.findByRole('navigation', { name: 'Main' });
    await within(main).findByRole('link', { name: 'Templates, Off' });
    // Labels and links in DOM order: the four everyday sections first, then each group.
    const order = [...main.querySelectorAll('a, [data-nav-group]')].map((el) =>
      el.tagName === 'A' ? el.textContent : `[${el.textContent}]`,
    );
    expect(order).toEqual([
      'Overview',
      'Workflows',
      'Runs',
      'Approvals',
      '[Build]',
      'Builder',
      'Templates, Off',
      'Integrations',
      '[AI]',
      'Usage and cost, Off',
      'Request log, Off',
      'Evals, Off',
      'AI add-ons, Off',
      '[Admin]',
      'Settings',
      // The organization's own pages run in production without the projects flag (D-3221).
      'Organization',
      'Audit log',
    ]);
    // A label is mono caps and only shows where the nav is a column (md and up).
    const label = within(main).getByText('Build');
    expect(label).toHaveClass('label-caps', 'hidden', 'md:block');
    // Every link carries one decorative icon, so its name stays the bare label.
    for (const link of within(main).getAllByRole('link')) {
      const icons = link.querySelectorAll('svg');
      expect(icons).toHaveLength(1);
      expect(icons[0]).toHaveAttribute('aria-hidden', 'true');
    }
    // Rows are 32px, muted until current (brand C nav).
    const workflows = within(main).getByRole('link', { name: 'Workflows' });
    expect(workflows).toHaveClass('min-h-8', 'text-fg-muted', 'aria-[current=page]:text-fg');
  });

  it("REQ-241: the Off mark is the app preview's neutral badge: mono 11/18, at least 20 px wide, on the subtle fill", async () => {
    renderSignedIn({ 'GET /ops/flags': () => json(200, FLAGS) });
    const main = await screen.findByRole('navigation', { name: 'Main' });
    const templates = await within(main).findByRole('link', { name: 'Templates, Off' });
    const off = templates.querySelector('[data-nav-off]');
    expect(off).toHaveTextContent(/^Off$/);
    expect(off).toHaveClass('ml-auto', 'min-w-5', 'font-mono', 'text-2xs', 'leading-4.5');
    expect(off).toHaveClass('bg-subtle', 'text-fg-muted');
    expect(off).not.toHaveClass('label-caps', 'border');
  });

  it('REQ-241: a viewer gets no Builder or Audit log, and Tab walks the nav in the order shown', async () => {
    const user = userEvent.setup();
    renderSignedIn({ 'GET /ops/flags': () => json(200, FLAGS) }, '#/workflows', {
      ...SESSION,
      workspace_role: 'viewer',
    });
    const main = await screen.findByRole('navigation', { name: 'Main' });
    await within(main).findByRole('link', { name: 'Templates, Off' });
    const links = within(main).getAllByRole('link');
    expect(links.map((a) => a.textContent)).not.toContain('Builder');
    expect(links.map((a) => a.textContent)).not.toContain('Audit log');
    links[0]?.focus();
    const reached = [document.activeElement];
    for (let i = 1; i < links.length; i++) {
      await user.tab();
      reached.push(document.activeElement);
    }
    expect(reached).toEqual(links);
  });

  it('REQ-241: on a workflow page the top bar crumbs name the workflow once it loads, the section muted before it (D-3323)', async () => {
    const wf = workflowFor('wf_expense_approval');
    renderSignedIn({ [`GET /workflows/${wf.id}`]: () => json(200, wf) }, `#/workflows/${wf.id}`);
    const banner = await screen.findByRole('banner');
    await waitFor(() => {
      expect(banner.querySelector('[data-page-title]')).toHaveTextContent(`Workflows / ${wf.name}`);
    });
    const crumbs = banner.querySelector('[data-page-title]');
    if (crumbs === null) throw new Error('no crumbs');
    const parts = [...crumbs.children];
    // The parent and its slash hide on a phone; the page itself stays, in bold.
    expect(parts[0]).toHaveClass('max-md:hidden');
    expect(parts.at(-1)).toHaveTextContent(wf.name);
    expect(parts.at(-1)).toHaveClass('font-semibold');
  });

  it('REQ-241: a session gets the sidebar layout, the page title in the top bar, and a search box that opens the palette', async () => {
    const user = userEvent.setup();
    renderSignedIn({ 'GET /runs': () => json(200, { runs: [], next_cursor: null }) }, '#/runs');
    await screen.findByRole('heading', { level: 1, name: 'Runs' });
    const banner = screen.getByRole('banner');
    expect(banner.querySelector('[data-page-title]')).toHaveTextContent('Runs');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    // The nav and its product row share one viewport-tall column from md up (D-2990).
    expect(nav.parentElement).toHaveClass('md:flex', 'md:flex-col', 'md:h-dvh');
    expect(nav.querySelector('[data-nav-mark]')).toHaveClass('bg-accent');
    await user.click(within(banner).getByRole('button', { name: /Search or jump to/ }));
    expect(await screen.findByRole('dialog', { name: 'Command palette' })).toBeVisible();
  });

  it("REQ-241: a token tab keeps v1's bar: no page title and no search box", async () => {
    renderConsole({
      hash: '#/runs',
      routes: { 'GET /runs': () => json(200, { runs: [], next_cursor: null }) },
    });
    const banner = await screen.findByRole('banner');
    expect(banner.querySelector('[data-page-title]')).toBeNull();
    expect(banner.querySelector('[data-search-box]')).toBeNull();
  });

  it('REQ-243: under StrictMode the console routes on the history it is given and adds no browser history of its own', async () => {
    window.location.hash = '';
    window.sessionStorage.setItem('relay.token', 't');
    const tokens = createTokenStore(window.sessionStorage);
    const fake = fakeFetch({ ...LANDING_ROUTES, 'GET /workflows': () => json(200, []) });
    const client = createApiClient({ fetch: fake.fetch, tokens });
    const listen = vi.spyOn(window, 'addEventListener');
    try {
      render(
        <StrictMode>
          <App
            services={{ client, tokens }}
            queryClient={createQueryClient()}
            history={createMemoryHistory({ initialEntries: ['/workflows'] })}
          />
        </StrictMode>,
      );
      expect(await screen.findByRole('heading', { name: 'Workflows' })).toBeInTheDocument();
      expect(listen.mock.calls.filter(([type]) => type === 'popstate')).toEqual([]);
    } finally {
      listen.mockRestore();
      window.sessionStorage.removeItem('relay.token');
    }
  });
});
