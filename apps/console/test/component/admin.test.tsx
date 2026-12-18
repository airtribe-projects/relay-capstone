// @vitest-environment jsdom
import '../support/dom.js';
import { FLAG_REGISTRY, resolveProfile } from '@relay/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterContextProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { ApiProvider } from '../../src/api/api-context.js';
import { createApiClient } from '../../src/api/api-fetch.js';
import { createTokenStore } from '../../src/api/token-store.js';
import { createQueryClient } from '../../src/app/query-client.js';
import { createConsoleRouter } from '../../src/app/route-tree.js';
import { AdminPage } from '../../src/routes/admin-page.js';
import { axeViolations } from '../support/axe.js';
import { apiError, fakeFetch, json } from '../support/fake-api.js';
import { renderConsole, renderSignedIn } from '../support/render.js';

it('REQ-432: Settings opens Admin with keyboard links grouped by purpose', async () => {
  const user = userEvent.setup();
  renderSignedIn({ hash: '#/workflows' });
  const settings = await screen.findByRole('link', { name: 'Settings' });
  settings.focus();
  await user.keyboard('{Enter}');

  expect(
    await screen.findByRole('heading', { name: 'System health', level: 1 }),
  ).toBeInTheDocument();
  const nav = within(screen.getByRole('navigation', { name: 'Admin' }));
  expect(nav.getAllByRole('heading').map((heading) => heading.textContent)).toEqual([
    'Workspace',
    'Build and run',
    'Data and control',
  ]);
  expect(nav.getByRole('link', { name: 'System health' })).toHaveAttribute('aria-current', 'page');
  const members = nav.getByRole('link', { name: 'Members and roles' });
  nav.getByRole('link', { name: 'System health' }).focus();
  await user.tab();
  expect(members).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(
    await screen.findByRole('heading', { name: 'Members and roles', level: 1 }),
  ).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Members and roles' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  expect(await axeViolations(document.body)).toEqual([]);
});

it('REQ-437: a section switch fades in a new content pane and never the nav', async () => {
  const user = userEvent.setup();
  renderSignedIn({ hash: '#/settings/admin' });
  const navEl = await screen.findByRole('navigation', { name: 'Admin' });
  const before = (await screen.findByRole('heading', { level: 1 })).closest('.section-fade');
  expect(before).not.toBeNull();
  expect(navEl.closest('.section-fade')).toBeNull();
  await user.click(within(navEl).getByRole('link', { name: 'Members and roles' }));
  const heading = await screen.findByRole('heading', { name: 'Members and roles', level: 1 });
  expect(heading.closest('.section-fade')).not.toBe(before);
  expect(screen.getByRole('navigation', { name: 'Admin' }).closest('.section-fade')).toBeNull();
});

it('REQ-437: the Admin page head names where the section applies', async () => {
  renderSignedIn({ hash: '#/settings/admin/limits' });
  const heading = await screen.findByRole('heading', { name: 'Limits', level: 1 });
  const head = heading.closest('[data-page-header]');
  expect(head?.querySelector('[data-eyebrow]')).toHaveTextContent('Settings · Data and control');
  expect(
    within(screen.getByRole('navigation', { name: 'Admin' })).queryByRole('heading', { level: 1 }),
  ).toBeNull();
});

it('REQ-437: filters Admin navigation links by label', async () => {
  const user = userEvent.setup();
  renderSignedIn({ hash: '#/settings/admin' });
  const nav = within(await screen.findByRole('navigation', { name: 'Admin' }));
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'retention');

  expect(nav.getByRole('link', { name: 'Data and retention' })).toBeInTheDocument();
  expect(nav.queryByRole('link', { name: 'System health' })).not.toBeInTheDocument();
  expect(nav.getByText('1 setting')).toHaveAttribute('aria-live', 'polite');
});

it('REQ-437: filters Admin navigation by group label', async () => {
  const user = userEvent.setup();
  renderSignedIn({ hash: '#/settings/admin' });
  const nav = within(await screen.findByRole('navigation', { name: 'Admin' }));
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'build');

  expect(nav.getByRole('heading', { name: 'Build and run' })).toBeInTheDocument();
  expect(nav.getByRole('link', { name: 'API keys' })).toBeInTheDocument();
  expect(nav.getByRole('link', { name: 'Schedules' })).toBeInTheDocument();
  expect(nav.queryByRole('heading', { name: 'Workspace' })).not.toBeInTheDocument();
});

it('REQ-437: reports no matching Admin settings', async () => {
  const user = userEvent.setup();
  renderSignedIn({ hash: '#/settings/admin' });
  const nav = within(await screen.findByRole('navigation', { name: 'Admin' }));
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'nonesuch');

  expect(nav.getByText('No settings match “nonesuch”.')).toBeInTheDocument();
  expect(nav.getByText('0 settings')).toHaveAttribute('aria-live', 'polite');
  expect(nav.queryByRole('link')).not.toBeInTheDocument();
});

it('REQ-437: Escape clears the Admin navigation filter without moving focus', async () => {
  const user = userEvent.setup();
  renderSignedIn({ hash: '#/settings/admin' });
  const nav = within(await screen.findByRole('navigation', { name: 'Admin' }));
  const search = screen.getByRole('searchbox', { name: 'Search settings' });
  await user.type(search, 'retention');
  const hash = window.location.hash;
  await user.keyboard('{Escape}');

  expect(search).toHaveFocus();
  expect(search).toHaveValue('');
  expect(window.location.hash).toBe(hash);
  expect(nav.getByRole('link', { name: 'System health' })).toBeInTheDocument();
});

it('REQ-437: marks matching text without changing link names', async () => {
  const user = userEvent.setup();
  renderSignedIn({ hash: '#/settings/admin' });
  const nav = within(await screen.findByRole('navigation', { name: 'Admin' }));
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'lim');

  const link = nav.getByRole('link', { name: 'Limits' });
  expect(within(link).getByText('Lim', { selector: 'mark' })).toBeInTheDocument();
});

it('REQ-432: keyboard navigation lets the Admin heading scroll into view after restoration', async () => {
  const user = userEvent.setup();
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  const scroll = vi.spyOn(window, 'scrollTo');
  try {
    renderSignedIn({ hash: '#/settings/admin' });
    await screen.findByText('You can manage this workspace.');
    screen.getByRole('link', { name: 'Limits' }).focus();
    focus.mockClear();
    scroll.mockClear();
    await user.keyboard('{Enter}');
    const heading = await screen.findByRole('heading', { name: 'Limits' });
    await waitFor(() => {
      expect(heading).toHaveFocus();
      expect(focus).toHaveBeenLastCalledWith();
      expect(scroll).toHaveBeenCalledBefore(focus);
    });
  } finally {
    focus.mockRestore();
    scroll.mockRestore();
  }
});

it('REQ-432: opening a settings page directly leaves focus alone, so the title shows no ring', async () => {
  renderSignedIn({ hash: '#/settings/admin' });
  const heading = await screen.findByRole('heading', { name: 'System health' });
  await screen.findByText('You can manage this workspace.');
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(heading).not.toHaveFocus();
});

it('REQ-432: Back to the settings page opened first moves focus to its heading', async () => {
  const user = userEvent.setup();
  renderSignedIn({ hash: '#/settings/admin' });
  await screen.findByText('You can manage this workspace.');
  screen.getByRole('link', { name: 'Limits' }).focus();
  await user.keyboard('{Enter}');
  await waitFor(() => {
    expect(screen.getByRole('heading', { name: 'Limits' })).toHaveFocus();
  });
  window.history.back();
  await waitFor(() => {
    expect(screen.getByRole('heading', { name: 'System health' })).toHaveFocus();
  });
});

it('REQ-432: moving to Features, a page of its own, moves focus to its heading', async () => {
  const user = userEvent.setup();
  renderSignedIn({ hash: '#/settings/admin' });
  await screen.findByText('You can manage this workspace.');
  screen.getByRole('link', { name: 'Features' }).focus();
  await user.keyboard('{Enter}');
  await waitFor(() => {
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });
});

it('REQ-432: reopening Admin in the same session verifies a promoted role', async () => {
  const user = userEvent.setup();
  let admin = false;
  renderSignedIn({
    hash: '#/settings/admin',
    routes: {
      'GET /audit-events?limit=1': () =>
        admin
          ? json(200, { events: [], next_cursor: null })
          : apiError(403, 'forbidden', 'Editor role'),
    },
  });
  await screen.findByText('Your workspace access is read-only here.');
  expect(screen.queryByRole('link', { name: 'API keys' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('link', { name: 'Workflows' }));
  await screen.findByRole('heading', { name: 'Workflows' });
  admin = true;
  await user.click(screen.getByRole('link', { name: 'Settings' }));
  expect(await screen.findByText('You can manage this workspace.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'API keys' })).toBeInTheDocument();
});

it('REQ-432: a failed Admin settings check retries 503s and can recover in place', async () => {
  const user = userEvent.setup();
  let recovered = false;
  const { calls } = renderSignedIn({
    hash: '#/settings/admin',
    routes: {
      'GET /ops/flags': () =>
        recovered
          ? json(200, { profile: 'production', flags: [] })
          : apiError(503, 'database_unavailable', 'Unavailable', { 'retry-after': '0' }),
      'GET /audit-events?limit=1': () => json(200, { events: [], next_cursor: null }),
    },
  });
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Could not verify Admin settings');
  expect(calls.filter(({ path }) => path === '/ops/flags')).toHaveLength(4);
  expect(screen.queryByText('Your workspace access is read-only here.')).not.toBeInTheDocument();
  recovered = true;
  await user.click(within(alert).getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('You can manage this workspace.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'API keys' })).toBeInTheDocument();
});

it.each(['members', 'api-keys', 'secrets', 'inbound-webhooks', 'outbound-webhooks', 'schedules'])(
  'REQ-432: the legacy %s URL redirects under Admin without adding a history entry',
  async (page) => {
    const length = window.history.length;
    renderSignedIn({ hash: `#/settings/${page}` });
    await waitFor(() => {
      expect(window.location.hash).toBe(`#/settings/admin/${page}`);
    });
    expect(window.history.length).toBe(length + 1);
  },
);

it.each([
  {
    profile: 'production',
    capability: 'false',
    message: 'Only admins and owners can manage API keys.',
  },
  { profile: 'graded', capability: 'true', message: 'Admin is read-only in the core profile.' },
  { profile: 'unknown', capability: 'true', message: 'Could not verify the deployment profile.' },
])(
  'REQ-432: $profile with admin permission $capability cannot open management controls',
  async ({ profile, capability, message }) => {
    const { calls } = renderSignedIn({
      hash: '#/settings/admin/api-keys',
      routes: {
        'GET /ops/flags': () => json(200, { profile, flags: [] }),
        'GET /audit-events?limit=1': () =>
          capability === 'true'
            ? json(200, { events: [], next_cursor: null })
            : apiError(403, 'forbidden', 'Viewer role'),
      },
    });
    expect(await screen.findByText(message)).toBeInTheDocument();
    const nav = within(screen.getByRole('navigation', { name: 'Admin' }));
    for (const name of ['API keys', 'Secrets', 'Outbound webhooks'])
      expect(nav.queryByRole('link', { name })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create API key' })).not.toBeInTheDocument();
    expect(calls.some(({ path }) => path === '/api-keys')).toBe(false);
    expect(calls.some(({ path }) => path === '/audit-events?limit=1')).toBe(
      profile === 'production',
    );
  },
);

it('REQ-432: a read-only session can inspect a schedule without pause or resume controls', async () => {
  const { calls } = renderSignedIn({
    hash: '#/settings/admin/schedules',
    routes: {
      'GET /audit-events?limit=1': () => apiError(403, 'forbidden', 'Viewer role'),
      'GET /catalog/workflows?limit=50': () =>
        json(200, {
          workflows: [
            {
              id: 'nightly',
              name: 'Nightly',
              version: 1,
              trigger: { type: 'schedule', path: null },
              description: null,
              usage: null,
              needs_approval: false,
              side_effects: [],
              ai_steps: 0,
            },
          ],
          next_cursor: null,
        }),
      'GET /workflows/nightly/schedule': () =>
        json(200, {
          workflow_id: 'nightly',
          cron: '0 0 * * *',
          timezone: 'UTC',
          paused: false,
          overlap: 'skip',
          catch_up: 'once',
          next_fire_at: null,
          last_fired_at: null,
        }),
    },
  });
  expect(await screen.findByText('0 0 * * *')).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: /^(pause|resume) schedule$/i }),
  ).not.toBeInTheDocument();
  expect(calls.some(({ method }) => method === 'POST')).toBe(false);
});

it('REQ-432: System shows the boot profile and flag sources, and Limits needs no runtime API', async () => {
  const user = userEvent.setup();
  const { calls } = renderSignedIn({
    hash: '#/settings/admin/system',
    routes: {
      'GET /ops/flags': () =>
        json(200, {
          profile: 'graded',
          flags: [
            {
              name: 'OTEL_ENABLED',
              value: true,
              source: 'env',
              graded: 'settable',
              description: 'Tracing',
            },
            {
              name: 'RELAY_API_KEYS',
              value: false,
              source: 'default',
              graded: 'forced_off',
              description: 'API keys',
            },
          ],
        }),
    },
  });
  const system = within(await screen.findByRole('region', { name: 'System' }));
  expect(await system.findByText('RELAY_PROFILE')).toBeInTheDocument();
  expect(system.getByText('graded')).toBeInTheDocument();
  expect(system.getByText('Environment variable')).toBeInTheDocument();
  expect(system.getByText('Profile default')).toBeInTheDocument();
  expect(system.getByText('On')).toBeInTheDocument();
  expect(system.getByText('Off')).toBeInTheDocument();
  expect(system.queryByRole('combobox')).not.toBeInTheDocument();
  expect(await axeViolations(document.body)).toEqual([]);
  await user.click(screen.getByRole('link', { name: 'Limits' }));
  expect(
    await screen.findByText('Runtime settings are unavailable in this version.'),
  ).toBeInTheDocument();
  expect(calls.some(({ path }) => path.startsWith('/admin/settings'))).toBe(false);
});

it('REQ-432: a demo-token tab cannot use Admin and keeps its existing navigation', async () => {
  const { calls } = renderConsole({ hash: '#/settings/admin/system' });
  expect(await screen.findByText('Settings need a signed-in session.')).toBeInTheDocument();
  expect(
    within(screen.getByRole('navigation', { name: 'Main' }))
      .getAllByRole('link')
      .map((link) => link.textContent),
  ).toEqual(['Workflows', 'Runs', 'Approvals']);
  expect(screen.queryByRole('navigation', { name: 'Admin' })).not.toBeInTheDocument();
  expect(calls).toHaveLength(0);
});

const featuresPath = '/admin/features';

function featureRegistry() {
  return FLAG_REGISTRY.map(({ name, description, graded, defaults }) => ({
    name,
    description,
    graded,
    default: defaults.production,
  }));
}

it('REQ-443: System renders and rechecks Admin access after returning from Features', async () => {
  let canManage = true;
  const { fetch, calls } = fakeFetch({
    'GET /ops/flags': () => json(200, { profile: 'production', flags: [] }),
    [`GET ${featuresPath}`]: () =>
      json(200, { profile: 'production', flags: [], registry: featureRegistry() }),
    'GET /audit-events?limit=1': () =>
      canManage
        ? json(200, { events: [], next_cursor: null })
        : apiError(403, 'forbidden', 'Viewer role'),
  });
  const tokens = createTokenStore(window.sessionStorage);
  const services = { client: createApiClient({ fetch, tokens }), tokens };
  const queryClient = createQueryClient();
  const router = createConsoleRouter(
    createMemoryHistory({ initialEntries: ['/settings/admin/system'] }),
  );
  const view = (page: 'system' | 'features') => (
    <ApiProvider services={services}>
      <QueryClientProvider client={queryClient}>
        <RouterContextProvider router={router}>
          <AdminPage page={page} />
        </RouterContextProvider>
      </QueryClientProvider>
    </ApiProvider>
  );
  // Exercise the same mounted page instance without the shell's keyed error boundary.
  const { rerender } = render(view('system'));
  expect(await screen.findByText('RELAY_PROFILE')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'API keys' })).toBeInTheDocument();
  rerender(view('features'));
  expect(await screen.findByRole('article', { name: 'RELAY_API_KEYS' })).toBeInTheDocument();
  expect(await screen.findByRole('link', { name: 'API keys' })).toBeInTheDocument();

  const auditCalls = () => calls.filter(({ path }) => path === '/audit-events?limit=1').length;
  const previousAuditCalls = auditCalls();
  canManage = false;
  rerender(view('system'));
  expect(await screen.findByText('RELAY_PROFILE')).toBeInTheDocument();
  expect(auditCalls()).toBeGreaterThan(previousAuditCalls);
  expect(screen.queryByRole('link', { name: 'API keys' })).not.toBeInTheDocument();
});

it('REQ-443: Features under System lists registry flags with live API values and profile defaults', async () => {
  const user = userEvent.setup();
  const boot = resolveProfile({ RELAY_PROFILE: 'production', RELAY_API_KEYS: 'false' }, 'api');
  if (!boot.ok) throw new Error('Invalid test boot configuration');
  const { calls } = renderSignedIn({
    hash: '#/settings/admin/system',
    routes: {
      'GET /ops/flags': () => json(200, { profile: boot.profile, flags: boot.flags }),
      [`GET ${featuresPath}`]: () =>
        json(200, {
          profile: boot.profile,
          flags: boot.flags,
          registry: featureRegistry(),
        }),
      'GET /audit-events?limit=1': () => apiError(403, 'forbidden', 'Viewer role'),
    },
  });
  await screen.findByText('RELAY_PROFILE');
  const systemGroup = screen.getByRole('heading', {
    name: 'Data and control',
    level: 2,
  }).parentElement;
  if (systemGroup === null) throw new Error('Missing Data and control navigation group');
  const featuresLink = within(systemGroup).getByRole('link', { name: 'Features' });
  featuresLink.focus();
  await user.keyboard('{Enter}');
  const features = within(await screen.findByRole('region', { name: 'Features' }));
  expect(featuresLink).toHaveAttribute('aria-current', 'page');
  expect(window.location.hash).toBe('#/settings/admin/features');
  expect(await features.findAllByRole('heading', { level: 2 })).toHaveLength(FLAG_REGISTRY.length);
  for (const { name, description } of FLAG_REGISTRY) {
    const flag = within(features.getByRole('article', { name }));
    expect(flag.getByText(description)).toBeInTheDocument();
  }

  const keys = within(features.getByRole('article', { name: 'RELAY_API_KEYS' }));
  expect(keys.getByText('Current value').nextElementSibling).toHaveTextContent(/^Off$/);
  expect(keys.getByText('Source').nextElementSibling).toHaveTextContent('Environment variable');
  expect(keys.getByText('Default').nextElementSibling).toHaveTextContent(/^On$/);
  expect(keys.getByText('Profiles').nextElementSibling).toHaveTextContent('Production only');
  const tracing = within(features.getByRole('article', { name: 'OTEL_ENABLED' }));
  expect(tracing.getByText('Source').nextElementSibling).toHaveTextContent('Profile default');
  expect(tracing.getByText('Profiles').nextElementSibling).toHaveTextContent('Core and production');
  const worker = within(features.getByRole('article', { name: 'RELAY_SSRF_GUARD' }));
  expect(worker.getByText('Current value').nextElementSibling).toHaveTextContent(/^Unavailable$/);
  expect(worker.getByText('Source').nextElementSibling).toHaveTextContent(/^Unavailable$/);
  expect(worker.getByText('Default').nextElementSibling).toHaveTextContent(/^On$/);
  expect(features.getByText(/environment variable named in its heading/)).toBeInTheDocument();
  expect(features.queryByRole('button')).not.toBeInTheDocument();
  expect(features.queryByRole('switch')).not.toBeInTheDocument();
  expect(calls.every(({ method }) => method === 'GET')).toBe(true);
  expect(calls.some(({ path }) => path === '/settings/runtime')).toBe(false);
  expect(await axeViolations(document.body)).toEqual([]);
});

it('REQ-443: Features validates the production response and retries in a viewer session', async () => {
  const user = userEvent.setup();
  let valid = false;
  const boot = resolveProfile({ RELAY_PROFILE: 'production', OTEL_ENABLED: 'true' }, 'api');
  if (!boot.ok) throw new Error('Invalid test boot configuration');
  const { calls } = renderSignedIn({
    hash: '#/settings/admin/features',
    routes: {
      'GET /ops/flags': () => json(200, { profile: boot.profile, flags: boot.flags }),
      [`GET ${featuresPath}`]: () =>
        json(200, {
          profile: boot.profile,
          flags: valid ? boot.flags : [{ value: 'true' }],
          registry: featureRegistry(),
        }),
      'GET /audit-events?limit=1': () => apiError(403, 'forbidden', 'Viewer role'),
    },
  });
  const alert = within(await screen.findByRole('alert'));
  expect(alert.getByText('Could not verify the deployment flags.')).toBeInTheDocument();
  expect(screen.queryByRole('article', { name: 'OTEL_ENABLED' })).not.toBeInTheDocument();
  valid = true;
  await user.click(alert.getByRole('button', { name: 'Retry' }));
  const tracing = within(await screen.findByRole('article', { name: 'OTEL_ENABLED' }));
  expect(tracing.getByText('Current value').nextElementSibling).toHaveTextContent(/^On$/);
  expect(tracing.getByText('Default').nextElementSibling).toHaveTextContent(/^Off$/);
  const keys = within(screen.getByRole('article', { name: 'RELAY_API_KEYS' }));
  expect(keys.getByText('Default').nextElementSibling).toHaveTextContent(/^On$/);
  expect(calls.filter(({ path }) => path === featuresPath)).toHaveLength(2);
  expect(calls.every(({ method }) => method === 'GET')).toBe(true);
  expect(calls.some(({ path }) => path === '/settings/runtime')).toBe(false);
});

it('REQ-443: graded shows Features availability without requesting the production route', async () => {
  const { calls } = renderSignedIn({
    hash: '#/settings/admin/features',
    routes: { 'GET /ops/flags': () => json(200, { profile: 'graded', flags: [] }) },
  });
  expect(await screen.findByText('Features are available in production.')).toBeInTheDocument();
  expect(screen.getByText('Admin is read-only in the core profile.')).toBeInTheDocument();
  expect(screen.queryByRole('article')).not.toBeInTheDocument();
  expect(calls.some(({ path }) => path === featuresPath)).toBe(false);
});

it('REQ-443: Features reports an error when the API omits the registry', async () => {
  renderSignedIn({
    hash: '#/settings/admin/features',
    routes: { [`GET ${featuresPath}`]: () => json(200, { profile: 'production', flags: [] }) },
  });
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Could not verify the deployment flags.',
  );
  expect(screen.queryByRole('article')).not.toBeInTheDocument();
});

it('REQ-443: an expired session on the Features request returns to sign-in and clears the cache', async () => {
  const { queryClient } = renderSignedIn({
    hash: '#/settings/admin/features',
    routes: {
      [`GET ${featuresPath}`]: () => apiError(401, 'unauthorized', 'Session expired'),
    },
  });
  queryClient.setQueryData(['previous-session-data'], true);

  expect(await screen.findByRole('heading', { name: 'Sign in to Relay' })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('Your session ended. Sign in again.');
  expect(queryClient.getQueryCache().getAll()).toEqual([]);
});

it('REQ-443: Features renders flags while the management access check is pending or fails', async () => {
  let completeAudit: (response: Response) => void = () => undefined;
  const audit = new Promise<Response>((resolve) => {
    completeAudit = resolve;
  });
  const { calls, queryClient } = renderSignedIn({
    hash: '#/settings/admin/features',
    routes: {
      [`GET ${featuresPath}`]: () =>
        json(200, { profile: 'production', flags: [], registry: featureRegistry() }),
      'GET /audit-events?limit=1': () => audit,
    },
  });
  const flag = await screen.findByRole('article', { name: 'RELAY_API_KEYS' });
  const nav = within(screen.getByRole('navigation', { name: 'Admin' }));
  await waitFor(() => {
    expect(calls.some(({ path }) => path === '/audit-events?limit=1')).toBe(true);
  });
  expect(nav.queryByRole('link', { name: 'API keys' })).not.toBeInTheDocument();

  completeAudit(apiError(500, 'internal_error', 'Could not load audit events'));
  await waitFor(() => {
    expect(queryClient.isFetching()).toBe(0);
  });
  expect(flag).toBeInTheDocument();
  expect(nav.queryByRole('link', { name: 'API keys' })).not.toBeInTheDocument();
});

it('REQ-443: Features shows the API error code and request ID and can retry', async () => {
  const user = userEvent.setup();
  let available = false;
  renderSignedIn({
    hash: '#/settings/admin/features',
    routes: {
      [`GET ${featuresPath}`]: () =>
        available
          ? json(200, { profile: 'production', flags: [], registry: featureRegistry() })
          : apiError(503, 'database_unavailable', 'Database unavailable', {
              'x-request-id': 'req-features',
              'retry-after': '0',
            }),
    },
  });
  const alert = within(await screen.findByRole('alert'));
  expect(alert.getByText('Database unavailable')).toBeInTheDocument();
  expect(alert.getByText('database_unavailable')).toBeInTheDocument();
  expect(alert.getByText('req-features')).toBeInTheDocument();
  available = true;
  await user.click(alert.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('article', { name: 'RELAY_API_KEYS' })).toBeInTheDocument();
});

it('REQ-443: a demo-token tab cannot open Features or fetch settings', async () => {
  const { calls } = renderConsole({ hash: '#/settings/admin/features' });
  expect(await screen.findByText('Settings need a signed-in session.')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Features' })).not.toBeInTheDocument();
  expect(calls).toHaveLength(0);
});

const storedLimit = {
  key: 'hook_ip',
  scope: 'workspace',
  value: 450,
  source: 'workspace',
  levels: ['org', 'workspace'],
  workspace_override: true,
  readonly: false,
  version: 4,
  workspace_value: 450,
  changed_by: 'usr_operator',
  changed_at: '2026-12-04T12:30:00.000Z',
  org_value: null,
  org_version: 0,
  org_changed_by: null,
  org_changed_at: null,
};

const limits = [
  storedLimit,
  {
    ...storedLimit,
    key: 'hook_workflow',
    value: 700,
    source: 'env',
  },
  {
    ...storedLimit,
    key: 'api_key',
    value: 600,
    source: 'default',
    version: 0,
    changed_by: null,
    changed_at: null,
  },
  { key: 'profile', scope: 'boot', value: 'production', source: 'env', readonly: true },
  { key: 'rate_window_seconds', scope: 'boot', value: 60, source: 'default', readonly: true },
];

const runtimePath = '/settings/runtime';

it('REQ-450: Limits names an organization value and says when a workspace cannot override it', async () => {
  const bound = {
    ...storedLimit,
    value: 200,
    source: 'org',
    workspace_override: false,
    readonly: true,
    org_value: 200,
    org_version: 2,
    org_changed_by: 'usr_org_admin',
    org_changed_at: '2026-12-05T09:00:00.000Z',
  };
  const inherited = { ...storedLimit, key: 'api_key', value: 900, source: 'org', org_value: 900 };
  renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: { [`GET ${runtimePath}`]: () => json(200, [bound, inherited]) },
  });
  const locked = within(await screen.findByRole('article', { name: 'Hooks per client address' }));
  expect(locked.getByText('Organization')).toBeInTheDocument();
  expect(
    locked.getByText('Set by the organization. Workspaces cannot override it.'),
  ).toBeInTheDocument();
  expect(locked.queryByRole('spinbutton')).not.toBeInTheDocument();
  // The value shown is the org's, so its author and time are too, not the workspace row's.
  // No roster here, so the org admin is named without their raw id.
  expect(locked.getByText('Another member')).toBeInTheDocument();
  expect(locked.queryByText('usr_org_admin')).not.toBeInTheDocument();
  expect(locked.queryByText('usr_operator')).not.toBeInTheDocument();
  expect(
    locked.getByText((_, el) => el?.getAttribute('datetime') === bound.org_changed_at).textContent,
  ).not.toBe(bound.org_changed_at);
  const open = within(screen.getByRole('article', { name: 'Requests per API key' }));
  expect(open.getByText('Organization')).toBeInTheDocument();
  expect(open.getByRole('spinbutton')).toBeEnabled();
});

it('REQ-450: Clear restores inheritance by sending null at the current version', async () => {
  const user = userEvent.setup();
  let current: Omit<typeof storedLimit, 'workspace_value' | 'org_value' | 'org_version'> & {
    workspace_value: number | null;
    org_value: number;
    org_version: number;
  } = {
    ...storedLimit,
    workspace_value: storedLimit.workspace_value,
    org_value: 300,
    org_version: 2,
  };
  const { calls } = renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: {
      [`GET ${runtimePath}`]: () => json(200, [current, ...limits.slice(1)]),
      [`PUT ${runtimePath}/hook_ip`]: () => {
        current = { ...current, value: 300, source: 'org', workspace_value: null, version: 5 };
        return json(200, current);
      },
    },
  });
  const row = within(await screen.findByRole('article', { name: 'Hooks per client address' }));
  await user.click(row.getByRole('button', { name: 'Clear workspace value' }));
  expect(await row.findByText('Organization')).toBeInTheDocument();
  expect(row.queryByRole('button', { name: 'Clear workspace value' })).not.toBeInTheDocument();
  expect(calls.filter(({ method }) => method === 'PUT').map(({ body }) => body)).toEqual([
    JSON.stringify({ version: 4, value: null }),
  ]);
});

it('REQ-434: the System health landing shows the provisioned workspace identity without a workspace call (D-3220)', async () => {
  const { calls } = renderSignedIn({ hash: '#/settings/admin' });
  const overview = within(await screen.findByRole('region', { name: 'System health' }));
  expect(await overview.findByText('Default workspace')).toBeInTheDocument();
  expect(await overview.findByText('ws_default')).toBeInTheDocument();
  expect(overview.queryByRole('textbox')).not.toBeInTheDocument();
  expect(
    await overview.findByText(
      (_, el) => el?.tagName === 'P' && /^Overall: OK, checked/.test(el.textContent),
    ),
  ).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(calls.some(({ path }) => path.startsWith('/workspace') || path === runtimePath)).toBe(
    false,
  );
});

it('REQ-434: the System health landing names the selected workspace by its own ID', async () => {
  const workspaces = [
    { id: 'ws_prod', slug: 'prod', name: 'Prod', role: 'owner', archived: false },
  ];
  const org = {
    id: 'org_1',
    slug: 'acme',
    name: 'Acme',
    role: 'owner',
    personal: false,
    workspaces,
  };
  renderSignedIn({
    hash: '#/settings/admin',
    routes: {
      'GET /me/orgs': () =>
        json(200, {
          orgs: [org],
          last_used: { org_id: 'org_1', workspace_id: 'ws_prod' },
          can_create_org: true,
        }),
    },
  });
  const overview = within(await screen.findByRole('region', { name: 'System health' }));
  expect(await overview.findByText('ws_prod')).toBeInTheDocument();
  expect(overview.queryByText('ws_default')).not.toBeInTheDocument();
});

it('REQ-434: the System health landing shows no workspace ID until the workspaces are read', async () => {
  let answer: (r: Response) => void = () => undefined;
  renderSignedIn({
    hash: '#/settings/admin',
    routes: {
      'GET /me/orgs': () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    },
  });
  const overview = within(await screen.findByRole('region', { name: 'System health' }));
  await overview.findByText('Workspace ID');
  expect(overview.queryByText('ws_default')).not.toBeInTheDocument();
  answer(
    json(200, {
      orgs: [
        {
          id: 'org_1',
          slug: 'acme',
          name: 'Acme',
          role: 'owner',
          personal: false,
          workspaces: [
            { id: 'ws_prod', slug: 'prod', name: 'Prod', role: 'owner', archived: false },
          ],
        },
      ],
      last_used: { org_id: 'org_1', workspace_id: 'ws_prod' },
      can_create_org: true,
    }),
  );
  expect(await overview.findByText('ws_prod')).toBeInTheDocument();
});

it('REQ-434: an environment value over a workspace one credits no workspace author', async () => {
  renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: { [`GET ${runtimePath}`]: () => json(200, limits) },
  });
  const env = within(await screen.findByRole('article', { name: 'Hooks per workflow' }));
  expect(env.getByText('Environment variable')).toBeInTheDocument();
  expect(env.queryByText('Another member')).toBeNull();
  expect(
    env.queryByText((_, el) => el?.getAttribute('datetime') === storedLimit.changed_at),
  ).toBeNull();
});

it('REQ-434: Limits sits in one panel of rows, with boot settings in their own panel', async () => {
  renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: { [`GET ${runtimePath}`]: () => json(200, limits) },
  });
  const row = await screen.findByRole('article', { name: 'Hooks per client address' });
  expect(row.closest('[data-panel]')).toHaveAccessibleName('Settings in effect');
  expect(
    screen.getByRole('heading', { name: 'Hooks per client address', level: 3 }),
  ).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Boot settings' })).toHaveAttribute('data-panel');
});

it('REQ-434: Limits shows effective values, provenance and read-only env and boot settings', async () => {
  renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: { [`GET ${runtimePath}`]: () => json(200, limits) },
  });
  const stored = within(await screen.findByRole('article', { name: 'Hooks per client address' }));
  expect(stored.getByText('450')).toBeInTheDocument();
  expect(stored.getByText('Workspace')).toBeInTheDocument();
  expect(stored.getByText('Another member')).toBeInTheDocument();
  // Local time on screen, the stored UTC value in datetime.
  expect(
    stored.getByText((_, el) => el?.getAttribute('datetime') === storedLimit.changed_at)
      .textContent,
  ).not.toBe(storedLimit.changed_at);
  const env = within(screen.getByRole('article', { name: 'Hooks per workflow' }));
  expect(env.getByText('700')).toBeInTheDocument();
  expect(env.getByText('Environment variable')).toBeInTheDocument();
  expect(env.getByText('RELAY_RATE_HOOK_WORKFLOW')).toBeInTheDocument();
  expect(env.queryByRole('spinbutton')).not.toBeInTheDocument();
  const defaults = within(screen.getByRole('article', { name: 'Requests per API key' }));
  expect(defaults.getByText('Default')).toBeInTheDocument();
  expect(defaults.getByRole('spinbutton')).toHaveValue(600);
  const boot = within(screen.getByRole('region', { name: 'Boot settings' }));
  expect(boot.getByText('RELAY_PROFILE')).toBeInTheDocument();
  expect(boot.getByText('RELAY_RATE_WINDOW_SECONDS')).toBeInTheDocument();
  expect(boot.getByText('60')).toBeInTheDocument();
  expect(boot.queryByRole('spinbutton')).not.toBeInTheDocument();
  expect(await axeViolations(document.body)).toEqual([]);
});

it.each([
  { name: 'Hooks per client address', key: 'hook_ip', version: 4 },
  { name: 'Requests per API key', key: 'api_key', version: 0 },
])(
  'REQ-434: saves $key within the registry bounds at version $version',
  async ({ name, key, version }) => {
    const user = userEvent.setup();
    let current = limits;
    const { calls } = renderSignedIn({
      hash: '#/settings/admin/limits',
      routes: {
        [`GET ${runtimePath}`]: () => json(200, current),
        [`PUT ${runtimePath}/${key}`]: () => {
          const updated = {
            ...storedLimit,
            key,
            value: 1_000_000,
            version: version + 1,
            changed_by: 'usr_1',
          };
          current = current.map((setting) => (setting.key === key ? updated : setting));
          return json(200, updated);
        },
      },
    });
    const row = within(await screen.findByRole('article', { name }));
    const input = row.getByRole('spinbutton');
    const save = row.getByRole('button', { name: 'Save' });
    expect(input).toHaveAttribute('min', '1');
    expect(input).toHaveAttribute('max', '1000000');
    for (const invalid of ['', '0', '1000001', '2.5']) {
      await user.clear(input);
      if (invalid !== '') await user.type(input, invalid);
      expect(save).toBeDisabled();
    }
    expect(calls.filter(({ method }) => method === 'PUT')).toHaveLength(0);
    await user.clear(input);
    await user.type(input, '1000000');
    await user.click(save);
    expect(await row.findByText('You')).toBeInTheDocument();
    expect(row.getByText('1000000')).toBeInTheDocument();
    const writes = calls.filter(({ method }) => method === 'PUT');
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      path: `${runtimePath}/${key}`,
      body: JSON.stringify({ version, value: 1_000_000 }),
    });
    expect(writes[0]?.headers.get('x-relay-csrf')).toBe('1');
  },
);

it('REQ-434: Save stays off until the value changes, so saving never pins the default (D-3256)', async () => {
  const user = userEvent.setup();
  const { calls } = renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: { [`GET ${runtimePath}`]: () => json(200, limits) },
  });
  const row = within(await screen.findByRole('article', { name: 'Requests per API key' }));
  expect(row.getByText('Default')).toBeInTheDocument();
  const save = row.getByRole('button', { name: 'Save' });
  expect(save).toBeDisabled();
  const input = row.getByRole('spinbutton');
  await user.clear(input);
  await user.type(input, '500');
  expect(save).toBeEnabled();
  await user.clear(input);
  await user.type(input, '600');
  expect(save).toBeDisabled();
  expect(calls.filter(({ method }) => method === 'PUT')).toEqual([]);
});

it('REQ-434: reopening Runtime limits during a save cannot restore a stale version', async () => {
  const user = userEvent.setup();
  let finishWrite: (response: Response) => void = () => undefined;
  const pendingWrite = new Promise<Response>((resolve) => {
    finishWrite = resolve;
  });
  let finishOldRead: (response: Response) => void = () => undefined;
  const pendingOldRead = new Promise<Response>((resolve) => {
    finishOldRead = resolve;
  });
  let reads = 0;
  let current = storedLimit;
  const { calls, queryClient } = renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: {
      [`GET ${runtimePath}`]: () => {
        reads += 1;
        return reads === 2 ? pendingOldRead : json(200, [current]);
      },
      [`PUT ${runtimePath}/hook_ip`]: () => {
        if (current.version === 4) return pendingWrite;
        current = { ...current, version: 6, value: 520 };
        return json(200, current);
      },
    },
  });
  const input = await screen.findByRole('spinbutton');
  await user.clear(input);
  await user.type(input, '500');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => {
    expect(calls.filter(({ method }) => method === 'PUT')).toHaveLength(1);
  });
  await user.click(screen.getByRole('link', { name: 'System health' }));
  await screen.findByText('Default workspace');
  await user.click(screen.getByRole('link', { name: 'Limits' }));
  await waitFor(() => {
    expect(reads).toBe(2);
  });

  current = { ...storedLimit, version: 5, value: 500 };
  finishWrite(json(200, current));
  await waitFor(() => {
    expect(queryClient.isMutating()).toBe(0);
  });
  finishOldRead(json(200, [storedLimit]));
  await waitFor(() => {
    expect(screen.getByRole('spinbutton')).toBeEnabled();
  });
  expect(screen.getByRole('spinbutton')).toHaveValue(500);
  expect(reads).toBe(3);

  await user.clear(screen.getByRole('spinbutton'));
  await user.type(screen.getByRole('spinbutton'), '520');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Setting saved.')).toBeInTheDocument();
  expect(calls.filter(({ method }) => method === 'PUT').map(({ body }) => body)).toEqual([
    JSON.stringify({ version: 4, value: 500 }),
    JSON.stringify({ version: 5, value: 520 }),
  ]);
});

it('REQ-434: a 409 reloads the current version before a fresh save', async () => {
  const user = userEvent.setup();
  let current = storedLimit;
  const { calls } = renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: {
      [`GET ${runtimePath}`]: () => json(200, [current, ...limits.slice(1)]),
      [`PUT ${runtimePath}/hook_ip`]: ({ body }) => {
        if (body === JSON.stringify({ version: 4, value: 500 })) {
          current = { ...current, value: 520, version: 5, changed_by: 'usr_other' };
          return apiError(409, 'revision_conflict', 'Setting changed');
        }
        current = { ...current, value: 530, version: 6 };
        return json(200, current);
      },
    },
  });
  const row = within(await screen.findByRole('article', { name: 'Hooks per client address' }));
  await user.clear(row.getByRole('spinbutton'));
  await user.type(row.getByRole('spinbutton'), '500');
  await user.click(row.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText(/latest settings were loaded/i)).toBeInTheDocument();
  expect(row.getByRole('spinbutton')).toHaveValue(520);
  expect(row.getByText('Another member')).toBeInTheDocument();
  expect(calls.filter(({ method }) => method === 'PUT')).toHaveLength(1);
  await user.clear(row.getByRole('spinbutton'));
  await user.type(row.getByRole('spinbutton'), '530');
  await user.click(row.getByRole('button', { name: 'Save' }));
  expect(await row.findByText('530')).toBeInTheDocument();
  expect(calls.filter(({ method }) => method === 'PUT').map(({ body }) => body)).toEqual([
    JSON.stringify({ version: 4, value: 500 }),
    JSON.stringify({ version: 5, value: 530 }),
  ]);
});

it.each([
  { profile: 'production', message: 'Only admins and owners can view runtime settings.' },
  { profile: 'graded', message: 'Runtime settings are unavailable in this version.' },
])(
  'REQ-434: $profile without management access makes no runtime settings calls',
  async ({ profile, message }) => {
    const { calls } = renderSignedIn({
      hash: '#/settings/admin/limits',
      routes: {
        'GET /ops/flags': () => json(200, { profile, flags: [] }),
        'GET /audit-events?limit=1': () => apiError(403, 'forbidden', 'Viewer role'),
      },
    });
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(calls.some(({ path }) => path.startsWith(runtimePath))).toBe(false);
  },
);

it('REQ-434: a failed conflict reload hides editors until a fresh read succeeds', async () => {
  const user = userEvent.setup();
  let reloadFailed = false;
  let current = storedLimit;
  renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: {
      [`GET ${runtimePath}`]: () =>
        reloadFailed ? apiError(403, 'forbidden', 'Read denied') : json(200, [current]),
      [`PUT ${runtimePath}/hook_ip`]: () => {
        reloadFailed = true;
        current = { ...storedLimit, version: 5, value: 700, readonly: true };
        return apiError(409, 'revision_conflict', 'Setting changed');
      },
    },
  });
  const input = await screen.findByRole('spinbutton');
  await user.clear(input);
  await user.type(input, '500');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const error = await screen.findByRole('alert');
  expect(error).toHaveTextContent('Read denied');
  expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
  expect(await screen.findByText('A setting changed before you could save.')).toBeInTheDocument();

  reloadFailed = false;
  await user.click(within(error).getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('700')).toBeInTheDocument();
  expect(screen.getByText('Read-only')).toBeInTheDocument();
  expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
});

it('REQ-434: a rejected save leaves the current value and draft available for review', async () => {
  const user = userEvent.setup();
  renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: {
      [`GET ${runtimePath}`]: () => json(200, [storedLimit]),
      [`PUT ${runtimePath}/hook_ip`]: () => apiError(403, 'forbidden', 'Write denied'),
    },
  });
  const input = await screen.findByRole('spinbutton');
  await user.clear(input);
  await user.type(input, '500');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Write denied');
  expect(screen.getByText('450')).toBeInTheDocument();
  expect(input).toHaveValue(500);
});

it('REQ-434: a demo-token tab makes no calls when opened directly at Runtime limits', async () => {
  const { calls } = renderConsole({ hash: '#/settings/admin/limits' });
  expect(await screen.findByText('Settings need a signed-in session.')).toBeInTheDocument();
  expect(screen.queryByRole('navigation', { name: 'Admin' })).not.toBeInTheDocument();
  expect(calls).toHaveLength(0);
});

it('REQ-436: Security shows effective policy and reloads an edited setting on conflict', async () => {
  const user = userEvent.setup();
  let current = { ...storedLimit, key: 'session_idle_minutes', value: 30 };
  let requirement = { ...storedLimit, key: 'require_totp_for_admins', value: 1 };
  const { calls } = renderSignedIn({
    hash: '#/settings/admin',
    routes: {
      [`GET ${runtimePath}`]: () =>
        json(200, [
          ...limits,
          current,
          { ...storedLimit, key: 'session_absolute_hours', value: 12, source: 'env' },
          requirement,
        ]),
      [`PUT ${runtimePath}/session_idle_minutes`]: () => {
        current = { ...current, value: 15, version: 5 };
        return apiError(409, 'revision_conflict', 'Setting changed');
      },
      [`PUT ${runtimePath}/require_totp_for_admins`]: () => {
        requirement = { ...requirement, value: 0, version: 5 };
        return json(200, requirement);
      },
    },
  });
  await user.click(await screen.findByRole('link', { name: 'Sign-in and security' }));
  const idle = within(
    await screen.findByRole('article', { name: 'Session idle timeout (minutes)' }),
  );
  expect(screen.queryByText('Hooks per client address')).not.toBeInTheDocument();
  const absolute = within(
    screen.getByRole('article', { name: 'Maximum session lifetime (hours)' }),
  );
  expect(absolute.getByText('RELAY_SESSION_ABSOLUTE_HOURS')).toBeInTheDocument();
  expect(absolute.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  const totp = within(screen.getByRole('article', { name: 'Require TOTP for admins and owners' }));
  expect(totp.getByRole('combobox')).toHaveValue('1');
  await user.clear(idle.getByRole('spinbutton'));
  await user.type(idle.getByRole('spinbutton'), '20');
  await user.click(idle.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText(/latest settings were loaded/i)).toBeInTheDocument();
  expect(idle.getByRole('spinbutton')).toHaveValue(15);
  await user.selectOptions(totp.getByRole('combobox'), '0');
  await user.click(totp.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Setting saved.')).toBeInTheDocument();
  expect(totp.getByText('Off', { selector: 'dd' })).toBeInTheDocument();
  expect(calls.filter(({ method }) => method === 'PUT').map(({ body }) => body)).toEqual([
    JSON.stringify({ version: 4, value: 20 }),
    JSON.stringify({ version: 4, value: 0 }),
  ]);
});

it.each(['graded', 'production'])(
  'REQ-436: Security refuses settings access without production workspace management ($profile)',
  async (profile) => {
    const { calls } = renderSignedIn({
      hash: '#/settings/admin/security',
      routes: {
        'GET /ops/flags': () => json(200, { profile, flags: [] }),
        'GET /audit-events?limit=1': () => apiError(403, 'forbidden', 'Viewer role'),
      },
    });
    expect(
      await screen.findByText(
        profile === 'graded'
          ? 'Security settings are unavailable in this version.'
          : 'Only admins and owners can view security settings.',
      ),
    ).toBeInTheDocument();
    expect(calls.some(({ path }) => path === runtimePath)).toBe(false);
  },
);

const hookIpHistory = {
  key: 'hook_ip',
  truncated: false,
  entries: [
    {
      version: 4,
      before: 300,
      after: 450,
      actor_type: 'user',
      actor_id: 'usr_operator',
      at: '2026-12-04T12:30:00.000000Z',
      rollback_to: null,
      rollback_before: null,
    },
    {
      version: 3,
      before: null,
      after: 300,
      actor_type: 'api_key',
      actor_id: 'key_ops',
      at: '2026-12-03T08:00:00.000000Z',
      rollback_to: null,
      rollback_before: null,
    },
  ],
};

it('REQ-444: History loads on first open, lists versions and rolls one back', async () => {
  const user = userEvent.setup();
  let current = limits;
  const { calls } = renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: {
      [`GET ${runtimePath}`]: () => json(200, current),
      [`GET ${runtimePath}/hook_ip/history`]: () => json(200, hookIpHistory),
      [`POST ${runtimePath}/hook_ip/rollback`]: () => {
        const updated = { ...storedLimit, value: 300, workspace_value: 300, version: 5 };
        current = current.map((s) => (s.key === 'hook_ip' ? updated : s));
        return json(200, updated);
      },
    },
  });
  const row = within(await screen.findByRole('article', { name: 'Hooks per client address' }));
  expect(calls.some(({ path }) => path.endsWith('/history'))).toBe(false);
  const toggle = row.getByRole('button', { name: 'Show history' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await user.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const history = within(await row.findByRole('region', { name: 'History' }));
  const items = history.getAllByRole('listitem');
  expect(items.map((item) => item.textContent)).toEqual([
    expect.stringContaining('Version 4: 300 to 450. Changed by another member at '),
    expect.stringContaining('Version 3: Not set to 300. Changed by API key key_ops at '),
  ]);
  // The newest version is already in place.
  const [newest] = items;
  if (newest === undefined) throw new Error('no history items');
  expect(within(newest).queryByRole('button', { name: /Roll back/ })).toBeNull();
  await user.click(history.getByRole('button', { name: 'Roll back to version 3' }));
  expect(await history.findByText('Rolled back to version 3.')).toBeInTheDocument();
  expect(calls.find(({ method }) => method === 'POST')).toMatchObject({
    path: `${runtimePath}/hook_ip/rollback`,
    body: JSON.stringify({ to_version: 3, version: 4 }),
  });
  expect(await row.findByText('300')).toBeInTheDocument();
  expect(await axeViolations(document.body)).toEqual([]);
});

it('REQ-444: after a save conflict the open history is read again, and only the version in place has no rollback', async () => {
  const user = userEvent.setup();
  let current = storedLimit;
  let history = hookIpHistory;
  const { calls } = renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: {
      [`GET ${runtimePath}`]: () => json(200, [current, ...limits.slice(1)]),
      [`GET ${runtimePath}/hook_ip/history`]: () => json(200, history),
      [`PUT ${runtimePath}/hook_ip`]: () => {
        current = { ...current, value: 520, version: 5 };
        history = {
          ...hookIpHistory,
          entries: [
            {
              version: 5,
              before: 450,
              after: 520,
              actor_type: 'user',
              actor_id: 'usr_operator',
              at: '2026-12-05T12:30:00.000000Z',
              rollback_to: null,
              rollback_before: null,
            },
            ...hookIpHistory.entries,
          ],
        };
        return apiError(409, 'revision_conflict', 'Setting changed');
      },
    },
  });
  const row = within(await screen.findByRole('article', { name: 'Hooks per client address' }));
  await user.click(row.getByRole('button', { name: 'Show history' }));
  const panel = within(await row.findByRole('region', { name: 'History' }));
  expect(panel.queryByRole('button', { name: 'Roll back to version 4' })).toBeNull();
  await user.clear(row.getByRole('spinbutton'));
  await user.type(row.getByRole('spinbutton'), '500');
  await user.click(row.getByRole('button', { name: 'Save' }));
  expect(await panel.findByText(/^Version 5/)).toBeInTheDocument();
  expect(calls.filter(({ path }) => path.endsWith('/history'))).toHaveLength(2);
  expect(panel.getByRole('button', { name: 'Roll back to version 4' })).toBeInTheDocument();
  expect(panel.queryByRole('button', { name: 'Roll back to version 5' })).toBeNull();
});

it('REQ-444: Changed by and History name a member by email, yourself as you, and show local time', async () => {
  const user = userEvent.setup();
  const mine = { ...storedLimit, key: 'api_key', changed_by: 'usr_1' };
  renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: {
      [`GET ${runtimePath}`]: () => json(200, [storedLimit, mine]),
      [`GET ${runtimePath}/hook_ip/history`]: () => json(200, hookIpHistory),
      'GET /workspace/members': () =>
        json(200, {
          current_user_id: 'usr_1',
          members: [
            { user_id: 'usr_1', email: 'ops@example.com', role: 'owner' },
            { user_id: 'usr_operator', email: 'operator@example.com', role: 'admin' },
          ],
        }),
    },
  });
  const row = within(await screen.findByRole('article', { name: 'Hooks per client address' }));
  expect(await row.findByText('operator@example.com')).toBeInTheDocument();
  expect(row.queryByText('usr_operator')).not.toBeInTheDocument();
  const at = row.getByText((_, el) => el?.getAttribute('datetime') === storedLimit.changed_at);
  expect(at.textContent).not.toBe(storedLimit.changed_at);
  const own = within(screen.getByRole('article', { name: 'Requests per API key' }));
  expect(own.getByText('You')).toBeInTheDocument();
  await user.click(row.getByRole('button', { name: 'Show history' }));
  const history = within(await row.findByRole('region', { name: 'History' }));
  const items = history.getAllByRole('listitem').map((item) => item.textContent);
  expect(items).toEqual([
    expect.stringContaining('Version 4: 300 to 450. Changed by operator@example.com at '),
    expect.stringContaining('Version 3: Not set to 300. Changed by API key key_ops at '),
  ]);
  for (const item of items) expect(item).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
});

it('REQ-444: while the roster loads, Changed by waits instead of saying another member', async () => {
  let answer: (r: Response) => void = () => undefined;
  renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: {
      [`GET ${runtimePath}`]: () => json(200, [storedLimit]),
      'GET /workspace/members': () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    },
  });
  const row = within(await screen.findByRole('article', { name: 'Hooks per client address' }));
  expect(row.getByText('…')).toBeInTheDocument();
  expect(row.queryByText('Another member')).not.toBeInTheDocument();
  answer(
    json(200, {
      current_user_id: 'usr_1',
      members: [{ user_id: 'usr_operator', email: 'operator@example.com', role: 'admin' }],
    }),
  );
  expect(await row.findByText('operator@example.com')).toBeInTheDocument();
});

it('REQ-444: Restore this section sends each current version, and a refusal or race is explained', async () => {
  const user = userEvent.setup();
  let answer = () => apiError(409, 'revision_conflict', 'Setting changed.');
  const { calls } = renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: {
      [`GET ${runtimePath}`]: () => json(200, limits),
      [`GET ${runtimePath}/hook_ip/history`]: () => json(200, hookIpHistory),
      [`POST ${runtimePath}/rollback`]: () => answer(),
    },
  });
  const row = within(await screen.findByRole('article', { name: 'Hooks per client address' }));
  await user.click(row.getByRole('button', { name: 'Show history' }));
  const history = within(await row.findByRole('region', { name: 'History' }));
  const restore = history.getByRole('button', { name: 'Restore this section to before version 3' });
  const reads = () => calls.filter(({ method, path }) => method === 'GET' && path === runtimePath);
  const readsBefore = reads().length;
  await user.click(restore);
  expect(await history.findByText(/changed before the rollback landed/)).toBeInTheDocument();
  // The message says the latest values were loaded, so they must have been.
  await waitFor(() => {
    expect(reads().length).toBeGreaterThan(readsBefore);
  });
  expect(calls.find(({ method }) => method === 'POST')).toMatchObject({
    path: `${runtimePath}/rollback`,
    body: JSON.stringify({
      section: 'limits',
      before: hookIpHistory.entries[1]?.at,
      versions: { hook_ip: 4, hook_workflow: 4, api_key: 0 },
    }),
  });
  answer = () =>
    apiError(422, 'range_too_large', "hook_ip's value at that time is not in the kept history");
  await user.click(restore);
  expect(await history.findByText(/not in the kept history/)).toBeInTheDocument();
  answer = () => apiError(403, 'forbidden', 'hook_ip is set by the organization');
  await user.click(restore);
  expect(await history.findByText('hook_ip is set by the organization')).toBeInTheDocument();
  expect(await axeViolations(document.body)).toEqual([]);
});

it('REQ-444: a value the organization binds shows its history without a rollback', async () => {
  const user = userEvent.setup();
  const bound = { ...storedLimit, source: 'org', workspace_override: false, readonly: true };
  renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: {
      [`GET ${runtimePath}`]: () => json(200, [bound]),
      [`GET ${runtimePath}/hook_ip/history`]: () => json(200, hookIpHistory),
    },
  });
  const row = within(await screen.findByRole('article', { name: 'Hooks per client address' }));
  await user.click(row.getByRole('button', { name: 'Show history' }));
  const history = within(await row.findByRole('region', { name: 'History' }));
  expect(history.getByRole('button', { name: 'Roll back to version 3' })).toBeDisabled();
  // A restore covers the section's other keys, so binding one doesn't block it.
  expect(
    history.getByRole('button', { name: 'Restore this section to before version 3' }),
  ).toBeEnabled();
});

it('REQ-444: an unchanged setting says so, and a long history says it is cut', async () => {
  const user = userEvent.setup();
  const empty: typeof hookIpHistory = { key: 'hook_ip', truncated: false, entries: [] };
  let answer = empty;
  renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: {
      [`GET ${runtimePath}`]: () => json(200, limits),
      [`GET ${runtimePath}/hook_ip/history`]: () => json(200, answer),
    },
  });
  const row = within(await screen.findByRole('article', { name: 'Hooks per client address' }));
  const toggle = row.getByRole('button', { name: 'Show history' });
  await user.click(toggle);
  const panel = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
  if (panel === null) throw new Error('aria-controls names no element');
  expect(
    await within(panel).findByText('This workspace has not changed this setting.'),
  ).toBeInTheDocument();
  await user.click(row.getByRole('button', { name: 'Hide history' }));
  answer = { ...hookIpHistory, truncated: true };
  await user.click(row.getByRole('button', { name: 'Show history' }));
  expect(await row.findByText('Showing the latest 100 versions.')).toBeInTheDocument();
});

it('REQ-434: the setting that saved shows a Saved mark beside its Save button, the others none', async () => {
  const user = userEvent.setup();
  let current = limits;
  renderSignedIn({
    hash: '#/settings/admin/limits',
    routes: {
      [`GET ${runtimePath}`]: () => json(200, current),
      [`PUT ${runtimePath}/api_key`]: () => {
        const updated = { ...storedLimit, key: 'api_key', value: 500, version: 1 };
        current = current.map((setting) => (setting.key === updated.key ? updated : setting));
        return json(200, updated);
      },
    },
  });
  const row = within(await screen.findByRole('article', { name: 'Requests per API key' }));
  expect(row.queryByText('Saved')).toBeNull();
  await user.clear(row.getByRole('spinbutton'));
  await user.type(row.getByRole('spinbutton'), '500');
  await user.click(row.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Setting saved.')).toBeInTheDocument();
  const mark = await row.findByText('Saved');
  // The page's status line already announces it; the mark is for the eye.
  expect(mark.closest('[data-saved-mark]')).toHaveAttribute('aria-hidden', 'true');
  expect(mark.closest('[data-saved-mark]')?.querySelector('svg.saved-check path')).toHaveAttribute(
    'pathLength',
    '1',
  );
  expect(document.querySelectorAll('[data-saved-mark] svg')).toHaveLength(1);
});
