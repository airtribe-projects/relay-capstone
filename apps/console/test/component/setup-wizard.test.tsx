// @vitest-environment jsdom
import '../support/dom.js';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { json } from '../support/fake-api.js';
import { renderSignedIn, TEST_SESSION } from '../support/render.js';

const path = '/workspace/setup';
const token = `rly_inv_${'t'.repeat(43)}`;
const flag = (value: boolean) => ({
  name: 'RELAY_SETUP_WIZARD',
  value,
  source: 'env',
  graded: 'forced_off',
  description: 'Setup',
});

it.each([
  { profile: 'graded', enabled: true },
  { profile: 'production', enabled: false },
])(
  'REQ-431: setup stays hidden for $profile with flag value $enabled',
  async ({ profile, enabled }) => {
    const { calls } = renderSignedIn({
      hash: '#/workflows',
      routes: { 'GET /ops/flags': () => json(200, { profile, flags: [flag(enabled)] }) },
    });
    await screen.findByText(`Environment: ${profile}`);
    expect(screen.queryByRole('region', { name: 'Set up your workspace' })).toBeNull();
    expect(calls.some((call) => call.path === path)).toBe(false);
  },
);

it.each(['local', 'oidc'] as const)(
  'REQ-431: the owner can confirm %s sign-in, invite with REQ-435 when OIDC is configured, and resume after skipping',
  async (method) => {
    const user = userEvent.setup();
    let workspaceName = 'Default workspace';
    let progress: {
      step: string;
      paused: boolean;
      version: number;
      workflow_id: string | null;
    } = { step: 'name', paused: false, version: 0, workflow_id: null };
    const { calls } = renderSignedIn({
      hash: '#/settings/admin',
      routes: {
        'GET /auth/methods': () => json(200, { local: true, oidc: method === 'oidc' }),
        'GET /auth/session': () => json(200, { ...TEST_SESSION, method }),
        'GET /ops/flags': () => json(200, { profile: 'production', flags: [flag(true)] }),
        [`GET ${path}`]: () => json(200, { name: workspaceName, progress }),
        [`PUT ${path}`]: () => json(200, { name: workspaceName, progress }),
        'POST /workspace/invites': () =>
          json(201, { token, expires_at: '2026-12-05T12:00:00.000Z' }),
      },
    });
    const name = await screen.findByRole('textbox', { name: 'Workspace name' });
    await user.clear(name);
    await user.type(name, 'Operations');
    workspaceName = 'Operations';
    progress = { ...progress, step: 'sign_in', version: 1 };
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('heading', { level: 1, name: 'How will people sign in?' });
    const methods = screen.getByRole('list', { name: 'Sign-in methods' });
    const current = within(methods).getByText('You signed in with this').closest('li');
    expect(current).toHaveTextContent(
      method === 'local' ? 'Email and password' : 'Single sign-on (OIDC)',
    );
    // Local sign-in is always on here; OIDC shows as Available only when the server runs it.
    const other = within(methods)
      .getAllByRole('listitem')
      .find((row) => row !== current);
    expect(other).toHaveTextContent(method === 'local' ? 'Not set up' : 'Available');
    progress = { ...progress, step: 'invite', version: 2 };
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('heading', { name: 'Invite teammates' });
    if (method === 'oidc') {
      await user.type(screen.getByLabelText('Invite email'), 'new@example.com');
      await user.click(screen.getByRole('button', { name: 'Create invitation' }));
      expect(await screen.findByDisplayValue(token)).toBeVisible();
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/workspace/invites',
          body: JSON.stringify({ email: 'new@example.com', role: 'viewer' }),
        }),
      );
      await user.click(screen.getByRole('button', { name: 'Dismiss token' }));
    } else {
      expect(
        screen.getByText(
          'Teammate invitations require OIDC or SAML sign-in, or a multi-tenant install.',
        ),
      ).toBeVisible();
    }
    progress = { ...progress, paused: true, version: 3 };
    await user.click(screen.getByRole('button', { name: 'Skip setup for now' }));
    const resume = await screen.findByRole('button', { name: 'Resume setup' });
    expect(screen.getByText('Operations')).toBeVisible();
    progress = { ...progress, paused: false, version: 4 };
    await user.click(resume);
    await screen.findByRole('heading', { name: 'Invite teammates' });
    progress = { ...progress, step: 'workflow', version: 5 };
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      await screen.findByRole('radio', { name: /Start with a featured workflow/ }),
    ).toBeChecked();
    await user.click(screen.getByRole('radio', { name: /Start with a blank workflow/ }));
    progress = { ...progress, step: 'complete', version: 6, workflow_id: 'wf_new' };
    await user.click(screen.getByRole('button', { name: 'Finish setup' }));
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Set up your workspace' })).toBeNull();
    });
    await waitFor(() => {
      expect(window.location.hash).toBe('#/workflows/wf_new/builder');
    });
    expect(calls).toContainEqual(
      expect.objectContaining({
        method: 'PUT',
        path,
        body: JSON.stringify({ action: 'finish', choice: 'blank', version: 5 }),
      }),
    );
  },
);

it('REQ-431: a setup another tab finished replaces the wizard without a stale conflict banner', async () => {
  const user = userEvent.setup();
  let progress: { step: string; paused: boolean; version: number; workflow_id: string | null } = {
    step: 'workflow',
    paused: false,
    version: 5,
    workflow_id: null,
  };
  renderSignedIn({
    hash: '#/workflows',
    routes: {
      'GET /ops/flags': () => json(200, { profile: 'production', flags: [flag(true)] }),
      [`GET ${path}`]: () => json(200, { name: 'Operations', progress }),
      [`PUT ${path}`]: () => {
        progress = { ...progress, step: 'complete', version: 6, workflow_id: 'wf_other' };
        return json(409, {
          error: {
            code: 'revision_conflict',
            message: 'Setup changed. Read the current step and try again.',
          },
        });
      },
    },
  });
  await user.click(await screen.findByRole('button', { name: 'Finish setup' }));
  await waitFor(() => {
    expect(screen.queryByRole('region', { name: 'Set up your workspace' })).toBeNull();
  });
  expect(screen.queryByText('Setup changed. Read the current step and try again.')).toBeNull();
});

it('REQ-431, REQ-435: an invitation that answers after the page was hidden never shows its token', async () => {
  const user = userEvent.setup();
  let finish!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const progress = { step: 'invite', paused: false, version: 2, workflow_id: null };
  renderSignedIn({
    hash: '#/settings/admin',
    routes: {
      'GET /auth/methods': () => json(200, { local: true, oidc: true }),
      'GET /auth/session': () => json(200, { ...TEST_SESSION, method: 'oidc' }),
      'GET /ops/flags': () => json(200, { profile: 'production', flags: [flag(true)] }),
      [`GET ${path}`]: () => json(200, { name: 'Operations', progress }),
      'POST /workspace/invites': () => response,
    },
  });
  await user.type(await screen.findByLabelText('Invite email'), 'new@example.com');
  const issue = screen.getByRole('button', { name: 'Create invitation' });
  await user.click(issue);
  fireEvent(window, new Event('pagehide'));
  fireEvent(window, new Event('pageshow'));
  finish(json(201, { token, expires_at: '2026-12-05T12:00:00.000Z' }));
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Create invitation' })).toBeEnabled();
  });
  expect(screen.queryByDisplayValue(token)).toBeNull();
});

it('REQ-431, REQ-435: with SAML on and OIDC off, the invite step still offers invitations', async () => {
  const progress = { step: 'invite', paused: false, version: 2, workflow_id: null };
  renderSignedIn({
    hash: '#/settings/admin',
    routes: {
      'GET /auth/methods': () => json(200, { local: true, oidc: false, saml: true }),
      'GET /auth/session': () => json(200, { ...TEST_SESSION, method: 'local' }),
      'GET /ops/flags': () => json(200, { profile: 'production', flags: [flag(true)] }),
      [`GET ${path}`]: () => json(200, { name: 'Operations', progress }),
    },
  });
  expect(await screen.findByLabelText('Invite email')).toBeVisible();
  expect(screen.queryByText(/Teammate invitations require/)).toBeNull();
});

it('REQ-431, REQ-435: a multi-tenant install with local sign-in only still offers invitations', async () => {
  const progress = { step: 'invite', paused: false, version: 2, workflow_id: null };
  const tenancy = { ...flag(true), name: 'RELAY_TENANCY', description: 'Multi-tenant mode' };
  renderSignedIn({
    hash: '#/settings/admin',
    routes: {
      'GET /auth/methods': () => json(200, { local: true, oidc: false, saml: false }),
      'GET /auth/session': () => json(200, { ...TEST_SESSION, method: 'local' }),
      'GET /ops/flags': () => json(200, { profile: 'production', flags: [flag(true), tenancy] }),
      [`GET ${path}`]: () => json(200, { name: 'Operations', progress }),
    },
  });
  expect(await screen.findByLabelText('Invite email')).toBeVisible();
  expect(screen.queryByText(/Teammate invitations/)).toBeNull();
});

it('REQ-431: a step strip marks where setup is, and each step slides in from the next one', async () => {
  const user = userEvent.setup();
  let progress = { step: 'name', paused: false, version: 0, workflow_id: null };
  renderSignedIn({
    hash: '#/settings/admin',
    routes: {
      'GET /ops/flags': () => json(200, { profile: 'production', flags: [flag(true)] }),
      [`GET ${path}`]: () => json(200, { name: 'Default workspace', progress }),
      [`PUT ${path}`]: () => json(200, { name: 'Default workspace', progress }),
    },
  });
  const strip = await screen.findByRole('list', { name: 'Setup progress' });
  const steps = () => [...strip.querySelectorAll('li')];
  expect(steps()).toHaveLength(4);
  expect(steps()[0]).toHaveAttribute('aria-current', 'step');
  expect(steps()[0]).toHaveTextContent('Step 1 of 4: Workspace');
  // D-2488: the number shows; the rest of the phrase is for screen readers only.
  expect(within(steps()[0] ?? strip).getByText('1')).not.toHaveClass('sr-only');
  expect(strip.closest('section')?.firstElementChild).toBe(strip);
  const body = screen.getByRole('textbox', { name: 'Workspace name' }).closest('.step-slide');
  expect(body).not.toBeNull();
  progress = { ...progress, step: 'sign_in', version: 1 };
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await screen.findByRole('heading', { level: 1, name: 'How will people sign in?' });
  const next = screen.getByRole('list', { name: 'Setup progress' });
  const now = [...next.querySelectorAll('li')];
  expect(now[1]).toHaveAttribute('aria-current', 'step');
  expect(now[0]).not.toHaveAttribute('aria-current');
  expect(now[0]).toHaveAttribute('data-done', '');
  expect(screen.getByRole('button', { name: 'Continue' }).closest('.step-slide')).not.toBe(body);
});

it('REQ-431: Back returns to the step before with the saved name, and that step slides in from the left', async () => {
  const user = userEvent.setup();
  let progress = { step: 'sign_in', paused: false, version: 1, workflow_id: null };
  const { calls } = renderSignedIn({
    hash: '#/settings/admin',
    routes: {
      'GET /ops/flags': () => json(200, { profile: 'production', flags: [flag(true)] }),
      [`GET ${path}`]: () => json(200, { name: 'Operations', progress }),
      [`PUT ${path}`]: () => json(200, { name: 'Operations', progress }),
    },
  });
  await screen.findByRole('heading', { level: 1, name: 'How will people sign in?' });
  const confirm = screen.getByRole('button', { name: 'Continue' });
  expect(confirm.closest('.step-slide')).not.toHaveAttribute('data-direction', 'back');
  progress = { ...progress, step: 'name', version: 2 };
  await user.click(screen.getByRole('button', { name: 'Back' }));
  const name = await screen.findByRole('textbox', { name: 'Workspace name' });
  expect(name).toHaveValue('Operations');
  expect(name.closest('.step-slide')).toHaveAttribute('data-direction', 'back');
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  expect(calls).toContainEqual(
    expect.objectContaining({
      method: 'PUT',
      path,
      body: JSON.stringify({ action: 'back', version: 1 }),
    }),
  );
  progress = { ...progress, step: 'sign_in', version: 3 };
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await screen.findByRole('heading', { level: 1, name: 'How will people sign in?' });
  const again = screen.getByRole('button', { name: 'Continue' });
  expect(again.closest('.step-slide')).not.toHaveAttribute('data-direction', 'back');
});

it('REQ-431: each step follows the preview: its own title, full-width fields, Back on the left and the next move on the right', async () => {
  const user = userEvent.setup();
  let progress = { step: 'name', paused: false, version: 0, workflow_id: null };
  renderSignedIn({
    hash: '#/settings/admin',
    routes: {
      'GET /ops/flags': () => json(200, { profile: 'production', flags: [flag(true)] }),
      [`GET ${path}`]: () => json(200, { name: 'Operations', progress }),
      [`PUT ${path}`]: () => json(200, { name: 'Operations', progress }),
    },
  });
  const title = await screen.findByRole('heading', { level: 1, name: 'Name your workspace' });
  await waitFor(() => {
    expect(title).toHaveFocus();
  });
  const region = screen.getByRole('region', { name: 'Set up your workspace' });
  // The preview's bare panel: 520 px wide, a hairline box with no shadow.
  expect(region).toHaveClass('max-w-130', 'border-border');
  expect(region).not.toHaveClass('shadow-card');
  const field = screen.getByRole('textbox', { name: 'Workspace name' });
  expect(field).toHaveClass('w-full', 'min-h-9');
  expect(field.closest('label')).toHaveClass('text-label', 'font-medium');
  expect(field).toHaveAccessibleDescription('People see this name in the sidebar.');
  // The first step has no Back, but the next move still sits on the right.
  const next = screen.getByRole('button', { name: 'Continue' });
  const footer = next.closest('footer');
  expect(footer).toHaveClass('justify-between');
  expect(footer?.lastElementChild).toContainElement(next);
  expect(
    within(footer ?? region).getByRole('button', { name: 'Skip setup for now' }),
  ).toBeVisible();
  progress = { ...progress, step: 'sign_in', version: 1 };
  await user.click(next);
  await screen.findByRole('heading', { level: 1, name: 'How will people sign in?' });
  const back = screen.getByRole('button', { name: 'Back' });
  expect(back.closest('footer')?.firstElementChild).toBe(back);
  progress = { ...progress, step: 'invite', version: 2 };
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await screen.findByRole('heading', { level: 1, name: 'Invite teammates' });
  progress = { ...progress, step: 'workflow', version: 3 };
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  const last = await screen.findByRole('heading', { level: 1, name: 'Pick a first workflow' });
  // Every step's title takes focus as it opens, not just the first.
  await waitFor(() => {
    expect(last).toHaveFocus();
  });
  expect(screen.getByRole('radiogroup', { name: 'First workflow' })).toBeVisible();
});

it('REQ-431, REQ-435: an invitation in flight holds the step, and Enter in its email sends the invite, not the step', async () => {
  const user = userEvent.setup();
  let finish!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const progress = { step: 'invite', paused: false, version: 2, workflow_id: null };
  const { calls } = renderSignedIn({
    hash: '#/settings/admin',
    routes: {
      'GET /auth/methods': () => json(200, { local: true, oidc: true }),
      'GET /auth/session': () => json(200, { ...TEST_SESSION, method: 'oidc' }),
      'GET /ops/flags': () => json(200, { profile: 'production', flags: [flag(true)] }),
      [`GET ${path}`]: () => json(200, { name: 'Operations', progress }),
      'POST /workspace/invites': () => response,
    },
  });
  await user.type(await screen.findByLabelText('Invite email'), 'new@example.com{Enter}');
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
  });
  expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Skip setup for now' })).toBeDisabled();
  expect(calls.some((call) => call.method === 'POST' && call.path === '/workspace/invites')).toBe(
    true,
  );
  expect(calls.some((call) => call.method === 'PUT' && call.path === path)).toBe(false);
  finish(json(201, { token, expires_at: '2026-12-05T12:00:00.000Z' }));
  expect(await screen.findByDisplayValue(token)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
});
