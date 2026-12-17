// @vitest-environment jsdom
import '../support/dom.js';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Approval, MyOrgs } from '@relay/contract';
import { afterEach, describe, expect, it } from 'vitest';
import { json } from '../support/fake-api.js';
import { renderSignedIn } from '../support/render.js';

const PENDING = '/approvals?status=pending&limit=50';

function approval(id: string): Approval {
  return {
    id,
    run_id: `run_${id}`,
    workflow_id: 'wf_expense_approval',
    node_id: 'finance_gate',
    step_seq: 2,
    message: `Expense needs approval (${id})`,
    status: 'pending',
    decided_by: null,
    decided_at: null,
    created_at: '2026-11-30T11:00:00.000Z',
  };
}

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

afterEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset['theme'];
});

describe('top bar (app preview)', () => {
  it('REQ-241: the bar is one row of the title, search, environment chip and icon buttons, with the avatar alone (D-3311)', async () => {
    renderSignedIn({ hash: '#/runs' });
    const banner = await screen.findByRole('banner');
    expect(banner).toHaveClass('flex-nowrap', 'h-14');
    expect(banner).not.toHaveClass('flex-wrap');
    expect(await within(banner).findByText('prod')).toBeInTheDocument();
    expect(await within(banner).findByRole('button', { name: 'Help' })).toBeInTheDocument();
    expect(within(banner).getByRole('button', { name: 'Live updates' })).toBeInTheDocument();
    const account = await within(banner).findByRole('button', { name: 'Ops' });
    // The initials square is all that shows; the name is the button's, for screen readers.
    expect(account.querySelector('[data-avatar]')).not.toBeNull();
    expect(within(account).getByText('Ops')).toHaveClass('sr-only');
  });

  it('REQ-241, REQ-247: the bell links to Approvals with the count the sidebar already reads (D-3311)', async () => {
    const { calls } = renderSignedIn({
      hash: '#/runs',
      routes: {
        [`GET ${PENDING}`]: () =>
          json(200, { approvals: [approval('apr_1'), approval('apr_2')], next_cursor: null }),
      },
    });
    const banner = await screen.findByRole('banner');
    const bell = await within(banner).findByRole('link', { name: 'Approvals, 2 waiting' });
    expect(bell).toHaveAttribute('href', '#/approvals');
    expect(bell).toHaveTextContent('2');
    expect(calls.filter((c) => c.path === PENDING)).toHaveLength(1);
  });

  it('REQ-241: the theme button flips light and dark through the saved preference (D-3311)', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/runs' });
    const banner = await screen.findByRole('banner');
    await user.click(within(banner).getByRole('button', { name: 'Switch to dark theme' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    await user.click(await within(banner).findByRole('button', { name: 'Switch to light theme' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });

  it('REQ-241, REQ-731: on a multi install the switcher is the sidebar workspace card, not a header button (D-3312)', async () => {
    renderSignedIn({
      hash: '#/runs',
      routes: {
        'GET /ops/flags': () => json(200, TENANCY_FLAGS),
        'GET /me/orgs': () => json(200, MY_ORGS),
      },
    });
    const trigger = await screen.findByRole('combobox', {
      name: /^Northwind Trading, Production workspace, switch organization or workspace$/,
    });
    expect(trigger).toHaveAttribute('data-workspace-card');
    expect(trigger).toHaveTextContent('Production workspace');
    expect(within(screen.getByRole('banner')).queryByRole('combobox')).toBeNull();
    expect(trigger.closest('section')).toHaveAccessibleName('Workspace');
    await waitFor(() => {
      expect(
        screen.queryAllByRole('combobox', { name: /switch organization or workspace$/ }),
      ).toHaveLength(1);
    });
  });
});
