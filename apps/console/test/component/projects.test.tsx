// @vitest-environment jsdom
import '../support/dom.js';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ProjectCreate, ProjectUpdate, type Project } from '@relay/contract';
import { describe, expect, it } from 'vitest';
import { axeViolations } from '../support/axe.js';
import { apiError, json, type Responder } from '../support/fake-api.js';
import { summaryFor } from '../support/fixtures.js';
import { renderSignedIn } from '../support/render.js';

const SETTINGS = '#/settings/admin/projects';

const project = (id: string, parent: string | null, is_default = false): Project => ({
  id: `prj_${id}`,
  workspace_id: 'ws_default',
  name: id,
  parent_id: parent === null ? null : `prj_${parent}`,
  is_default,
});

const flags = (profile: string, value: boolean): Response =>
  json(200, {
    profile,
    flags: [
      {
        name: 'RELAY_WORKSPACE_PROJECTS',
        value,
        source: 'env',
        graded: 'forced_off',
        description: 'Projects',
      },
    ],
  });

function projectsApi(initial: Project[]): {
  routes: Record<string, Responder>;
  current: () => Project[];
} {
  let projects = initial;
  const replace = (next: Project): void => {
    projects = projects.map((p) => (p.id === next.id ? next : p));
  };
  return {
    current: () => projects,
    routes: {
      'GET /ops/flags': () => flags('production', true),
      'GET /projects': () => json(200, { projects }),
      'POST /projects': (call) => {
        const body = ProjectCreate.parse(JSON.parse(call.body ?? '{}'));
        const created = {
          ...project('new', null),
          name: body.name,
          parent_id: body.parent_id ?? null,
        };
        projects = [...projects, created];
        return json(201, created);
      },
      'PATCH /projects/prj_b': (call) => {
        const body = ProjectUpdate.parse(JSON.parse(call.body ?? '{}'));
        const before = projects.find((p) => p.id === 'prj_b') ?? project('b', null);
        const next = {
          ...before,
          ...(body.name === undefined ? {} : { name: body.name }),
          ...(body.parent_id === undefined ? {} : { parent_id: body.parent_id }),
        };
        replace(next);
        return json(200, next);
      },
      'DELETE /projects/prj_a': () =>
        apiError(409, 'project_not_deletable', 'This project still holds projects'),
      'DELETE /projects/prj_e': () => {
        projects = projects.filter((p) => p.id !== 'prj_e');
        return new Response(null, { status: 204 });
      },
    },
  };
}

describe('REQ-451: Settings > Projects', () => {
  it('REQ-451: an admin sees the tree nested and creates a project inside another', async () => {
    const user = userEvent.setup();
    const api = projectsApi([
      project('default', null, true),
      project('a', null),
      project('b', 'a'),
    ]);
    const { calls, container } = renderSignedIn({ hash: SETTINGS, routes: api.routes });
    const a = await screen.findByRole('form', { name: 'a' });
    expect(
      within(screen.getByRole('navigation', { name: 'Admin' })).getByRole('link', {
        name: 'Projects',
      }),
    ).toHaveAttribute('aria-current', 'page');
    // b's form sits inside a's list item, one level down.
    expect(a.closest('li')?.querySelector('form[aria-label="b"]')).not.toBeNull();
    expect(screen.queryByLabelText('Parent of default')).toBeNull();
    expect(
      within(screen.getByRole('form', { name: 'default' })).queryByRole('button', {
        name: 'Delete',
      }),
    ).toBeNull();
    // D-3302: the new project form opens in a dialog from the tree panel's bar.
    await user.click(screen.getByRole('button', { name: 'New project' }));
    await user.type(await screen.findByLabelText('Project name'), 'Invoices');
    await user.selectOptions(screen.getByLabelText('Inside'), 'prj_b');
    await user.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByText('Created Invoices.')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole('form', { name: 'New project' })).not.toBeInTheDocument();
    });
    expect(screen.getByText('Created Invoices.')).toHaveFocus();
    // Cancel closes the next one without a call and returns to its button.
    const posts = calls.filter(({ method }) => method === 'POST').length;
    await user.click(screen.getByRole('button', { name: 'New project' }));
    await user.type(await screen.findByLabelText('Project name'), 'Drafts');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'New project' })).toHaveFocus();
    });
    expect(calls.filter(({ method }) => method === 'POST')).toHaveLength(posts);
    expect(calls).toContainEqual(
      expect.objectContaining({
        method: 'POST',
        path: '/projects',
        body: JSON.stringify({ name: 'Invoices', parent_id: 'prj_b' }),
      }),
    );
    expect(await axeViolations(container)).toEqual([]);
  });

  it('REQ-451: the tree and the new project form sit in titled panels', async () => {
    const api = projectsApi([project('default', null, true), project('a', null)]);
    renderSignedIn({ hash: SETTINGS, routes: api.routes });
    const tree = await screen.findByRole('list', { name: 'Projects' });
    const panel = tree.closest<HTMLElement>('[data-panel]');
    expect(panel).toHaveAccessibleName('All projects');
    expect(
      within(panel ?? document.createElement('div')).getByText('2 projects'),
    ).toBeInTheDocument();
    expect(
      within(panel ?? document.createElement('div')).getByRole('button', { name: 'New project' }),
    ).toBeEnabled();
    expect(screen.queryByLabelText('Project name')).toBeNull();
  });

  it('REQ-451: renames and moves with one save that sends only the changes', async () => {
    const user = userEvent.setup();
    const api = projectsApi([
      project('default', null, true),
      project('a', null),
      project('b', 'a'),
      project('e', null),
    ]);
    const { calls } = renderSignedIn({ hash: SETTINGS, routes: api.routes });
    const b = within(await screen.findByRole('form', { name: 'b' }));
    // b can't go under itself.
    expect(within(b.getByLabelText('Parent of b')).queryByRole('option', { name: 'b' })).toBeNull();
    await user.selectOptions(b.getByLabelText('Parent of b'), 'prj_e');
    await user.click(b.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved b.')).toBeInTheDocument();
    const moved = within(await screen.findByRole('form', { name: 'b' }));
    await user.clear(moved.getByLabelText('Name of b'));
    await user.type(moved.getByLabelText('Name of b'), 'Billing');
    await user.click(moved.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved Billing.')).toBeInTheDocument();
    const patches = calls.filter((c) => c.method === 'PATCH').map((c) => c.body);
    expect(patches).toEqual([
      JSON.stringify({ parent_id: 'prj_e' }),
      JSON.stringify({ name: 'Billing' }),
    ]);
    expect(api.current().find((p) => p.id === 'prj_b')).toMatchObject({
      name: 'Billing',
      parent_id: 'prj_e',
    });
  });

  it('REQ-451: shows the api refusal when a delete is not allowed, and deletes an empty one', async () => {
    const user = userEvent.setup();
    const api = projectsApi([
      project('default', null, true),
      project('a', null),
      project('e', null),
    ]);
    renderSignedIn({ hash: SETTINGS, routes: api.routes });
    const a = within(await screen.findByRole('form', { name: 'a' }));
    await user.click(a.getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete project' }));
    expect(await screen.findByText(/still holds projects/)).toBeInTheDocument();
    await user.click(
      within(screen.getByRole('form', { name: 'e' })).getByRole('button', { name: 'Delete' }),
    );
    await user.click(screen.getByRole('button', { name: 'Delete project' }));
    expect(await screen.findByText('Deleted e.')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole('form', { name: 'e' })).toBeNull();
    });
  });

  it('REQ-451: a refused move shows the api error and reads the tree again', async () => {
    const user = userEvent.setup();
    const api = projectsApi([
      project('default', null, true),
      project('a', null),
      project('b', 'a'),
    ]);
    const { calls } = renderSignedIn({
      hash: SETTINGS,
      routes: {
        ...api.routes,
        'PATCH /projects/prj_b': () =>
          apiError(409, 'project_move_invalid', 'That move would nest projects too deeply'),
      },
    });
    const b = within(await screen.findByRole('form', { name: 'b' }));
    await user.selectOptions(b.getByLabelText('Parent of b'), '');
    await user.click(b.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/nest projects too deeply/)).toBeInTheDocument();
    await waitFor(() => {
      expect(calls.filter((c) => c.method === 'GET' && c.path === '/projects')).toHaveLength(2);
    });
    expect(screen.queryByText(/^Saved/)).toBeNull();
  });

  it('REQ-451: a picked parent that disappears in a refresh is refused, not saved as top level', async () => {
    const user = userEvent.setup();
    const api = projectsApi([
      project('default', null, true),
      project('a', null),
      project('b', 'a'),
      project('e', null),
    ]);
    const { calls } = renderSignedIn({ hash: SETTINGS, routes: api.routes });
    const b = within(await screen.findByRole('form', { name: 'b' }));
    await user.selectOptions(b.getByLabelText('Parent of b'), 'prj_e');
    await user.click(
      within(screen.getByRole('form', { name: 'e' })).getByRole('button', { name: 'Delete' }),
    );
    await user.click(screen.getByRole('button', { name: 'Delete project' }));
    await waitFor(() => {
      expect(screen.queryByRole('form', { name: 'e' })).toBeNull();
    });
    expect(b.getByLabelText('Parent of b')).toHaveValue('prj_e');
    await user.click(b.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText('The parent picked for b is no longer available. Pick another.'),
    ).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'PATCH')).toEqual([]);
  });

  it('REQ-451: after a save, focus moves to the outcome', async () => {
    const user = userEvent.setup();
    const api = projectsApi([
      project('default', null, true),
      project('a', null),
      project('b', 'a'),
    ]);
    renderSignedIn({ hash: SETTINGS, routes: api.routes });
    const b = within(await screen.findByRole('form', { name: 'b' }));
    await user.selectOptions(b.getByLabelText('Parent of b'), '');
    await user.click(b.getByRole('button', { name: 'Save' }));
    const status = await screen.findByText('Saved b.');
    await waitFor(() => {
      expect(status).toHaveFocus();
    });
  });

  it('REQ-451: a member without admin access reads the tree with no controls', async () => {
    const api = projectsApi([project('default', null, true), project('a', null)]);
    renderSignedIn({
      hash: SETTINGS,
      routes: {
        ...api.routes,
        'GET /audit-events?limit=1': () => apiError(403, 'forbidden', 'No'),
      },
    });
    const list = await screen.findByRole('list', { name: 'Projects' });
    expect(within(list).getByText('a')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create project' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New project' })).toBeNull();
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('REQ-451: names the flag when projects are off, and reads no projects', async () => {
    const { calls } = renderSignedIn({
      hash: SETTINGS,
      routes: { 'GET /ops/flags': () => flags('production', false) },
    });
    expect(
      await screen.findByText(/Projects are disabled for this deployment/),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('navigation', { name: 'Admin' })).queryByRole('link', {
        name: 'Projects',
      }),
    ).toBeNull();
    expect(calls.some((c) => c.path === '/projects')).toBe(false);
  });
});

describe('REQ-451: the workflows list by project', () => {
  const tree = [project('default', null, true), project('a', null), project('b', 'a')];
  const pageOf = (ids: string[]) =>
    json(200, { workflows: ids.map(summaryFor), next_cursor: null });
  const routes: Record<string, Responder> = {
    'GET /ops/flags': () => flags('production', true),
    'GET /projects': () => json(200, { projects: tree }),
    'GET /workflows?limit=50': () => pageOf(['wf_expense_approval', 'wf_support_triage']),
    'GET /workflows?limit=50&project_id=prj_a': () => pageOf(['wf_expense_approval']),
    'GET /workflows?limit=50&project_id=prj_a&include_subprojects=true': () =>
      pageOf(['wf_expense_approval', 'wf_support_triage']),
  };

  it('REQ-451: the projects rail is the whole tree as folders; opening one marks it and narrows the list (D-3314)', async () => {
    const user = userEvent.setup();
    const { calls, container } = renderSignedIn({ hash: '#/workflows', routes });
    const rail = await screen.findByRole('navigation', { name: 'Project folders' });
    // All workflows first with the list's count, then every project in tree order; a nested
    // folder names its parent, since the indent is only visual.
    const links = within(rail).getAllByRole('link');
    await waitFor(() => {
      expect(links[0]).toHaveAccessibleName('All workflows, 2 workflows');
    });
    expect(links.map((l) => l.textContent.replace(/\d*,.*$/, ''))).toEqual([
      'All workflows',
      'default',
      'a',
      'b',
    ]);
    expect(links[3]).toHaveAccessibleName('b, in a');
    expect(links[0]).toHaveAttribute('aria-current', 'page');
    expect(within(rail).getByRole('link', { name: 'b, in a' })).toHaveAttribute(
      'href',
      '#/workflows?project=prj_b',
    );
    await user.click(within(rail).getByRole('link', { name: 'a' }));
    await waitFor(() => {
      expect(within(rail).getByRole('link', { name: 'a, 1 workflows' })).toHaveAttribute(
        'aria-current',
        'page',
      );
    });
    await waitFor(() => {
      expect(screen.queryByText('wf_support_triage')).toBeNull();
    });
    expect(screen.getByText('wf_expense_approval')).toBeInTheDocument();
    // In a project the eyebrow names it, then counts what the list holds (D-2354).
    expect(document.querySelector('[data-eyebrow]')).toHaveTextContent(
      /^Project · a · 1 workflow · \d+ published$/,
    );
    // Inside one project the row's mono line names it.
    expect(screen.getByText('wf_expense_approval').parentElement).toHaveTextContent(/ · a$/);
    await user.click(screen.getByRole('link', { name: 'Include nested projects' }));
    expect(await screen.findByText('wf_support_triage')).toBeInTheDocument();
    // With nested projects a row may sit in a child, so the line claims no project.
    expect(screen.getByText('wf_support_triage').parentElement).not.toHaveTextContent(/ · a$/);
    expect(calls.map((c) => c.path)).toContain(
      '/workflows?limit=50&project_id=prj_a&include_subprojects=true',
    );
    expect(await axeViolations(container)).toEqual([]);
  });

  it('REQ-451: the list waits for the projects read, so the projects column never pushes it aside', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls } = renderSignedIn({
      hash: '#/workflows',
      routes: {
        ...routes,
        'GET /projects': async () => {
          await gate;
          return json(200, { projects: tree });
        },
      },
    });
    await waitFor(() => {
      expect(calls.some((c) => c.path === '/workflows?limit=50')).toBe(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The list has answered; while the projects read is out only the skeleton holds the space.
    expect(screen.queryByText('wf_support_triage')).toBeNull();
    expect(screen.queryByRole('complementary', { name: 'Projects' })).toBeNull();
    release();
    expect(await screen.findByText('wf_support_triage')).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Projects' })).toBeInTheDocument();
  });

  it('REQ-451: a failed projects read still shows the list', async () => {
    renderSignedIn({
      hash: '#/workflows',
      routes: { ...routes, 'GET /projects': () => apiError(500, 'internal', 'boom') },
    });
    expect(await screen.findByText('wf_support_triage')).toBeInTheDocument();
  });

  it('REQ-451: with projects off the list ignores a project in the address and reads none', async () => {
    const { calls } = renderSignedIn({
      hash: '#/workflows?project=prj_a',
      routes: { ...routes, 'GET /ops/flags': () => flags('production', false) },
    });
    expect(await screen.findByText('wf_support_triage')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Project folders' })).toBeNull();
    expect(calls.some((c) => c.path === '/projects' || c.path.includes('project_id'))).toBe(false);
  });

  it('REQ-451: an address naming a project never reads the whole list first', async () => {
    const { calls } = renderSignedIn({ hash: '#/workflows?project=prj_a', routes });
    expect(await screen.findByText('wf_expense_approval')).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/workflows?limit=50')).toBe(false);
  });

  it('REQ-451: a failed flags read keeps a project address waiting with a retry, not the whole list', async () => {
    const user = userEvent.setup();
    let flagsUp = false;
    const { calls } = renderSignedIn({
      hash: '#/workflows?project=prj_a',
      routes: {
        ...routes,
        'GET /ops/flags': () =>
          flagsUp ? flags('production', true) : apiError(400, 'bad_request', 'Flags unavailable'),
      },
    });
    const alert = within(await screen.findByRole('alert'));
    expect(alert.getByText('bad_request')).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/workflows?limit=50')).toBe(false);
    flagsUp = true;
    await user.click(alert.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('wf_expense_approval')).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/workflows?limit=50')).toBe(false);
  });

  it('REQ-451: a project that is not in the workspace says so and links back', async () => {
    const { calls } = renderSignedIn({ hash: '#/workflows?project=prj_gone', routes });
    expect(await screen.findByText(/isn’t in this workspace/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Show all workflows' })).toHaveAttribute(
      'href',
      '#/workflows',
    );
    expect(calls.some((c) => c.path.includes('project_id=prj_gone'))).toBe(false);
  });

  it('REQ-451: graded never shows projects, even if a flag says on', async () => {
    const { calls } = renderSignedIn({
      hash: '#/workflows',
      routes: { ...routes, 'GET /ops/flags': () => flags('graded', true) },
    });
    expect(await screen.findByText('wf_support_triage')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Project folders' })).toBeNull();
    expect(calls.some((c) => c.path === '/projects')).toBe(false);
  });
});
