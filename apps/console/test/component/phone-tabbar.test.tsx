// @vitest-environment jsdom
import '../support/dom.js';
import { screen, waitFor, within } from '@testing-library/react';
import type { MyOrgs } from '@relay/contract';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '../support/fake-api.js';
import { renderConsole, renderSignedIn, TEST_SESSION } from '../support/render.js';
import { axeViolations } from '../support/axe.js';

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
const MULTI = {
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
  'GET /me/orgs': () => json(200, MY_ORGS),
};

function phone(matches: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width: 47.99rem') ? matches : false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }));
}

beforeEach(() => {
  phone(true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('phone tab bar (app preview)', () => {
  it('REQ-241: a phone gets Home, Runs, Approvals, Workflows and More at the foot, with the current tab marked (D-3313)', async () => {
    renderSignedIn({ hash: '#/runs' });
    const tabs = await screen.findByRole('navigation', { name: 'Tabs' });
    const links = within(tabs).getAllByRole('link');
    expect(links.map((l) => l.textContent)).toEqual(['Home', 'Runs', 'Approvals', 'Workflows']);
    expect(within(tabs).getByRole('link', { name: 'Runs' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(tabs).getByRole('button', { name: 'More' })).toBeInTheDocument();
    expect(tabs).toHaveClass('fixed', 'bottom-0');
    // The strip under the bar gives way to the tabs.
    expect(screen.getByRole('navigation', { name: 'Main', hidden: true })).toHaveClass(
      'max-md:hidden',
    );
    expect(document.getElementById('main')).toHaveClass('pb-24');
  });

  it('REQ-241: More opens a sheet with every other page, and choosing one closes it (D-3313)', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/runs', routes: { 'GET /templates': () => json(200, []) } });
    const tabs = await screen.findByRole('navigation', { name: 'Tabs' });
    await user.click(within(tabs).getByRole('button', { name: 'More' }));
    const sheet = await screen.findByRole('dialog', { name: 'More' });
    expect(within(sheet).getByRole('link', { name: /Settings/ })).toBeInTheDocument();
    expect(within(sheet).queryByRole('link', { name: /^Runs/ })).toBeNull();
    expect(await axeViolations(sheet)).toEqual([]);
    await user.click(within(sheet).getByRole('link', { name: /Templates/ }));
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull();
  });

  it('REQ-241, REQ-257: a token tab keeps its strip, with no tab bar', async () => {
    renderConsole({ hash: '#/workflows', routes: { 'GET /workflows': () => json(200, []) } });
    await screen.findByRole('navigation', { name: 'Main' });
    expect(screen.queryByRole('navigation', { name: 'Tabs' })).toBeNull();
  });

  it('REQ-241: wider than a phone there is no tab bar', async () => {
    phone(false);
    renderSignedIn({ hash: '#/runs' });
    await screen.findByRole('navigation', { name: 'Main' });
    expect(screen.queryByRole('navigation', { name: 'Tabs' })).toBeNull();
  });

  it('REQ-241, REQ-731: on a phone the switcher stays mounted with the sheet shut, so its workspace effects keep running (D-3313)', async () => {
    renderSignedIn({ hash: '#/runs', routes: MULTI });
    await screen.findByRole('navigation', { name: 'Tabs' });
    await waitFor(() => {
      expect(document.querySelector('[data-workspace-card]')).not.toBeNull();
    });
    const card = document.querySelector('[data-workspace-card]');
    // Mounted but hidden: the sheet is where a phone sees it.
    expect(card?.closest('[hidden]')).not.toBeNull();
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull();
  });

  it('REQ-241, REQ-731: a laptop’s collapsed sidebar still gives the phone sheet the full workspace card (D-3313)', async () => {
    window.localStorage.setItem(`relay.sidebar.${TEST_SESSION.user.id}`, 'collapsed');
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/runs', routes: MULTI });
    const tabs = await screen.findByRole('navigation', { name: 'Tabs' });
    await user.click(within(tabs).getByRole('button', { name: 'More' }));
    const sheet = await screen.findByRole('dialog', { name: 'More' });
    const card = await within(sheet).findByRole('combobox', {
      name: /^Northwind Trading, Production workspace, switch organization or workspace$/,
    });
    expect(card).not.toHaveClass('hidden');
  });

  it('REQ-241: the sheet has a Close button, and closing hands focus back to More (D-3313)', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/runs' });
    const tabs = await screen.findByRole('navigation', { name: 'Tabs' });
    const more = within(tabs).getByRole('button', { name: 'More' });
    await user.click(more);
    const sheet = await screen.findByRole('dialog', { name: 'More' });
    await user.click(within(sheet).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull();
    });
    await waitFor(() => {
      expect(more).toHaveFocus();
    });
  });

  it('REQ-241: on a phone the tab carries the approvals count, so the top bar has no bell (D-3313)', async () => {
    renderSignedIn({ hash: '#/runs' });
    await screen.findByRole('navigation', { name: 'Tabs' });
    const bell = document.querySelector('[data-approvals-bell]');
    expect(bell?.parentElement).toHaveClass('max-md:hidden');
  });
});
