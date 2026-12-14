// @vitest-environment jsdom
import '../support/dom.js';
import { screen, waitFor, within } from '@testing-library/react';
import type { MyOrgs } from '@relay/contract';
import { describe, expect, it } from 'vitest';
import { json } from '../support/fake-api.js';
import { renderConsole, renderSignedIn } from '../support/render.js';

const MY_ORGS: MyOrgs = {
  orgs: [
    {
      id: 'org_1',
      slug: 'northwind',
      name: 'Northwind Trading',
      role: 'owner',
      personal: false,
      workspaces: [
        { id: 'ws_1', slug: 'prod', name: 'Production', role: 'owner', archived: false },
        { id: 'ws_2', slug: 'stage', name: 'Staging', role: 'admin', archived: false },
      ],
    },
  ],
  last_used: { org_id: 'org_1', workspace_id: 'ws_1' },
  can_create_org: true,
};
const TENANCY_FLAGS = {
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
};

const card = () => document.querySelector<HTMLElement>('[data-workspace-card]');

describe('sidebar workspace card', () => {
  it('REQ-241: single mode names the one workspace and the profile under the brand row, reading nothing more', async () => {
    const { calls } = renderSignedIn({ hash: '#/runs' });
    await screen.findByRole('heading', { level: 1, name: 'Runs' });
    await waitFor(() => {
      expect(card()).not.toBeNull();
    });
    const box = card();
    if (box === null) throw new Error('no card');
    expect(box).toHaveTextContent('Single workspace');
    expect(box).toHaveTextContent('Production profile');
    // The preview's card: a bordered row under the brand row, md and up only.
    expect(box).toHaveClass('hidden', 'md:flex', 'border', 'rounded-control');
    // Skipped by screen readers like the brand row: the environment badge names the profile.
    expect(box).toHaveAttribute('aria-hidden', 'true');
    expect(box.previousElementSibling).toHaveTextContent('relay');
    expect(calls.some((c) => c.path.startsWith('/me/'))).toBe(false);
  });

  it('REQ-241, REQ-731: multi mode shows the org and the workspace from the switcher’s own read', async () => {
    const { calls } = renderSignedIn({
      hash: '#/runs',
      routes: {
        'GET /ops/flags': () => json(200, TENANCY_FLAGS),
        'GET /me/orgs': () => json(200, MY_ORGS),
      },
    });
    await waitFor(() => {
      expect(card()).toHaveTextContent('Northwind Trading');
    });
    const box = card();
    if (box === null) throw new Error('no card');
    expect(box).toHaveTextContent('Production workspace');
    expect(within(box).getByText('NT')).toBeInTheDocument();
    // The header's switcher still opens the menu; both read /me/orgs once between them.
    await screen.findByRole('combobox', {
      name: /^Northwind Trading, Production workspace, switch organization or workspace$/,
    });
    expect(calls.filter((c) => c.path === '/me/orgs')).toHaveLength(1);
  });

  it('REQ-241, REQ-257: a token tab has no workspace card', async () => {
    renderConsole({ hash: '#/workflows', routes: { 'GET /workflows': () => json(200, []) } });
    await screen.findByRole('navigation', { name: 'Main' });
    expect(card()).toBeNull();
  });

  it('REQ-241: a workspace whose name already ends in "workspace" is not named twice (D-2990)', async () => {
    const personal: MyOrgs = {
      ...MY_ORGS,
      orgs: [
        {
          id: 'org_2',
          slug: 'personal',
          name: 'Ops',
          role: 'owner',
          personal: true,
          workspaces: [
            {
              id: 'ws_9',
              slug: 'default',
              name: 'Default Workspace',
              role: 'owner',
              archived: false,
            },
          ],
        },
      ],
      last_used: { org_id: 'org_2', workspace_id: 'ws_9' },
    };
    renderSignedIn({
      hash: '#/runs',
      routes: {
        'GET /ops/flags': () => json(200, TENANCY_FLAGS),
        'GET /me/orgs': () => json(200, personal),
      },
    });
    await waitFor(() => {
      expect(card()).toHaveTextContent('Default Workspace');
    });
    expect(card()?.textContent).not.toMatch(/workspace\s+workspace/i);
  });
});
