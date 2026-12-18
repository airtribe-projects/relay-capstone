// @vitest-environment jsdom
import '../support/dom.js';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Run, RunList } from '@relay/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axeViolations } from '../support/axe.js';
import { json } from '../support/fake-api.js';
import { runOf, summaryFor, summaryOf } from '../support/fixtures.js';
import { pageHeading, renderConsole, renderSignedIn } from '../support/render.js';

afterEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.view;
});

const runs = ['run_a', 'run_b', 'run_c'].map((id) =>
  runOf('wf_expense_approval', { run_id: id, status: 'succeeded' }),
);
const page = (list: Run[]): RunList => ({ runs: list.map(summaryOf), next_cursor: null });
const runsRoute = { 'GET /runs': () => json(200, page(runs)) };

/** Opens the palette and waits for focus to land in its search: Base UI moves it a frame later. */
async function openPalette(
  user: ReturnType<typeof userEvent.setup>,
  keys = '{Control>}k{/Control}',
): Promise<HTMLElement> {
  await user.keyboard(keys);
  const dialog = await screen.findByRole('dialog', { name: 'Command palette' });
  const search = within(dialog).getByRole('combobox', { name: 'Command' });
  await waitFor(() => {
    expect(search).toHaveFocus();
  });
  return dialog;
}

const runLink = (id: string) => screen.getByRole('link', { name: new RegExp(`^${id}`) });

// A whole run id as the api issues it, typed in capitals: the palette opens it in lower case.
const RUN_TYPED = 'run_1B2C3D4E-0000-4000-8000-00000000000A';

describe('command palette and shortcuts (REQ-254)', () => {
  it('REQ-254: workflow matches hold every word in any order, at most five, between Pages and Actions, and the arrows walk them as drawn (D-3217)', async () => {
    const user = userEvent.setup();
    const base = summaryFor('wf_expense_approval');
    const many = Array.from({ length: 7 }, (_, i) => ({
      ...base,
      id: `wf_settings_${String(i)}`,
      name: `Settings approval ${String(i)}`,
    }));
    renderSignedIn({
      hash: '#/workflows',
      routes: { 'GET /workflows': () => json(200, [...many, { ...base, name: 'Deploy gate' }]) },
    });
    await pageHeading('Workflows');
    const dialog = await openPalette(user);
    await user.keyboard('approval SETTINGS');
    const group = await within(dialog).findByRole('group', { name: 'Workflows' });
    expect(
      within(group)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(many.slice(0, 5).map((w) => w.name));
    await user.clear(within(dialog).getByRole('combobox'));
    await user.keyboard('settings');
    const pages = within(dialog).getByRole('group', { name: 'Pages' });
    const lastPage = within(pages).getAllByRole('option').length;
    await user.keyboard('{ArrowDown}'.repeat(lastPage));
    const first = within(within(dialog).getByRole('group', { name: 'Workflows' })).getAllByRole(
      'option',
    )[0];
    expect(first).toHaveAttribute('aria-selected', 'true');
    expect(within(dialog).getByRole('combobox')).toHaveAttribute(
      'aria-activedescendant',
      first?.id,
    );
    expect(await axeViolations(dialog)).toEqual([]);
  });

  it('REQ-254: while the workflow list loads, the palette says it is searching, not that nothing matches (D-3217)', async () => {
    const user = userEvent.setup();
    let answer: (() => void) | undefined;
    const expense = summaryFor('wf_expense_approval');
    renderSignedIn({
      hash: '#/workflows',
      routes: {
        'GET /workflows': () =>
          new Promise<Response>((resolve) => {
            answer = () => {
              resolve(json(200, [expense]));
            };
          }),
      },
    });
    await pageHeading('Workflows');
    const dialog = await openPalette(user);
    await user.keyboard(expense.name.split(' ')[0] ?? '');
    expect(within(dialog).getByRole('status')).toHaveTextContent('Searching workflows…');
    await waitFor(() => {
      expect(answer).toBeDefined();
    });
    answer?.();
    await within(dialog).findByRole('option', { name: expense.name });
    expect(within(dialog).getByRole('status')).toHaveTextContent('');
  });

  it('REQ-254: the palette is drawn as the app preview: no visible title, page rows under Pages, key hints at the foot (D-3217)', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/workflows' });
    await pageHeading('Workflows');
    const dialog = await openPalette(user);
    // The name stays for a screen reader, but nothing visible says Command palette.
    expect(within(dialog).getByText('Command palette')).toHaveClass('sr-only');
    expect(within(dialog).getByRole('combobox')).toHaveAttribute(
      'placeholder',
      'Jump to a page, workflow or run id',
    );
    const pages = within(dialog).getByRole('group', { name: 'Pages' });
    const runs = within(pages).getByRole('option', { name: /^Runs/ });
    expect(runs.querySelectorAll('svg')).toHaveLength(2);
    expect(within(runs).getByText('G R').tagName).toBe('KBD');
    expect(within(dialog).getByRole('group', { name: 'Actions' })).toBeInTheDocument();
    expect(within(dialog).queryByText(/^Go to /)).toBeNull();
    const foot = within(dialog).getByText('move').closest('[aria-hidden]');
    expect(foot).toHaveTextContent('↑ ↓ moveEnter openEsc close');
    expect(dialog).toHaveAccessibleDescription(
      'Type to filter. Up and Down to move, Enter to open, Escape to close.',
    );
    expect(await axeViolations(dialog)).toEqual([]);
  });

  it('REQ-254: a typed word finds workflows by name in a Workflows group, and opens one (D-3217)', async () => {
    const user = userEvent.setup();
    const expense = summaryFor('wf_expense_approval');
    const { calls } = renderSignedIn({
      hash: '#/runs',
      routes: {
        ...runsRoute,
        'GET /workflows': () =>
          json(200, [expense, { ...expense, id: 'wf_deploy_gate', name: 'Deploy gate' }]),
      },
    });
    await pageHeading('Runs');
    const dialog = await openPalette(user);
    // Nothing is read until a word is typed.
    expect(calls.filter((c) => c.path === '/workflows')).toHaveLength(0);
    await user.keyboard('expense');
    const group = await within(dialog).findByRole('group', { name: 'Workflows' });
    expect(
      within(group)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([expense.name]);
    await user.click(within(group).getByRole('option', { name: expense.name }));
    await waitFor(() => {
      expect(window.location.hash).toBe(`#/workflows/${expense.id}`);
    });
    expect(calls.filter((c) => c.method === 'GET' && c.path === '/workflows')).toHaveLength(1);
  });

  it('REQ-254: a whole run id typed offers that run in a Runs group (D-3217)', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/workflows', routes: runsRoute });
    await pageHeading('Workflows');
    const dialog = await openPalette(user);
    // Part of an id is not a run: nothing is offered under Runs.
    await user.keyboard('run_1b2c3d4e');
    expect(within(dialog).queryByRole('group', { name: 'Runs' })).toBeNull();
    await user.clear(within(dialog).getByRole('combobox'));
    await user.keyboard(RUN_TYPED);
    const group = within(dialog).getByRole('group', { name: 'Runs' });
    expect(
      within(group).getByRole('option', { name: RUN_TYPED.toLowerCase() }),
    ).toBeInTheDocument();
    expect(await axeViolations(dialog)).toEqual([]);
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(window.location.hash).toBe(`#/runs/${RUN_TYPED.toLowerCase()}`);
    });
  });

  it('REQ-254: Ctrl+K opens the palette with focus in its search, and Enter on a match goes there', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/workflows', routes: runsRoute });
    await pageHeading('Workflows');
    const dialog = await openPalette(user);
    await user.keyboard('runs');
    const options = within(dialog).getAllByRole('option');
    expect(options[0]).toHaveAccessibleName('Runs, shortcut G R');
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Enter}');
    await pageHeading('Runs');
    expect(window.location.hash).toBe('#/runs');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // The new page takes focus, so the next Tab starts there and not at the top of the document.
    await waitFor(() => {
      expect(document.getElementById('main')).toHaveFocus();
    });
  });

  it('REQ-254: a click runs a command, and picking the page already open keeps focus where it was', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/workflows' });
    await pageHeading('Workflows');
    const nav = screen.getByRole('link', { name: 'Workflows' });
    nav.focus();
    let dialog = await openPalette(user);
    const entries = window.history.length;
    await user.click(within(dialog).getByRole('option', { name: /^Workflows/ }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(nav).toHaveFocus();
    });
    // No push for the page already open, so Back doesn't seem to do nothing.
    expect(window.history.length).toBe(entries);
    dialog = await openPalette(user);
    await user.click(within(dialog).getByRole('option', { name: /^Appearance/ }));
    await screen.findByLabelText('View');
    expect(window.location.hash).toBe('#/settings/appearance');
  });

  it('REQ-254: arrows move the choice, every typed word must match, and no match says so', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/workflows' });
    await pageHeading('Workflows');
    const dialog = await openPalette(user, '{Meta>}k{/Meta}');
    await user.keyboard('appearance go');
    expect(
      within(dialog)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Appearance']);
    await user.clear(within(dialog).getByRole('combobox'));
    await user.keyboard('go to');
    await user.keyboard('{ArrowDown}');
    expect(within(dialog).getByRole('option', { name: /^Workflows/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await user.keyboard('zzz');
    expect(within(dialog).queryAllByRole('option')).toHaveLength(0);
    expect(within(dialog).getByRole('status')).toHaveTextContent('No command matches.');
    expect(await axeViolations(dialog)).toEqual([]);
  });

  it('REQ-254: Escape closes the palette and focus goes back where it was', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/runs', routes: runsRoute });
    await pageHeading('Runs');
    await screen.findByRole('table');
    const link = runLink('run_b');
    link.focus();
    await openPalette(user);
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(link).toHaveFocus();
  });

  it('REQ-254: the palette switches the view like Shift+D', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/workflows' });
    await pageHeading('Workflows');
    await openPalette(user);
    await user.keyboard('simple{Enter}');
    expect(document.documentElement).toHaveAttribute('data-view', 'simple');
    expect(window.localStorage.getItem('relay.appearance.view')).toBe('simple');
  });

  it('REQ-254: jumps go through the router, so a key still being issued can refuse them', async () => {
    const user = userEvent.setup();
    const pendingKey = new Promise<Response>(() => undefined);
    renderSignedIn({
      hash: '#/settings/admin/api-keys',
      routes: {
        'GET /api-keys': () => json(200, { api_keys: [] }),
        'POST /api-keys': () => pendingKey,
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Create key' }));
    await user.type(await screen.findByLabelText('Key name'), 'Deploy');
    await user.click(screen.getByLabelText('runs:read'));
    await user.click(screen.getByRole('button', { name: 'Create API key' }));
    // D-3302: the create dialog may close while the key is being created.
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByLabelText('Key name')).not.toBeInTheDocument();
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      document.body.focus();
      await user.keyboard('gw');
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(window.location.hash).toBe('#/settings/admin/api-keys');
      await openPalette(user);
      await user.keyboard('go runs{Enter}');
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(window.location.hash).toBe('#/settings/admin/api-keys');
      expect(screen.getByRole('button', { name: 'Create key' })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
    } finally {
      confirm.mockRestore();
    }
  });

  it('REQ-254: a jump the guarded page allows still lands focus on the new page', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: '#/settings/admin/api-keys',
      routes: { 'GET /api-keys': () => json(200, { api_keys: [] }) },
    });
    await screen.findByRole('button', { name: 'Create key' });
    await user.keyboard('gw');
    await pageHeading('Workflows');
    await waitFor(() => {
      expect(document.getElementById('main')).toHaveFocus();
    });
    await openPalette(user);
    await user.keyboard('go runs{Enter}');
    await pageHeading('Runs');
    await waitFor(() => {
      expect(document.getElementById('main')).toHaveFocus();
    });
  });

  it('REQ-254: a click outside closes the palette', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/workflows' });
    await pageHeading('Workflows');
    await openPalette(user);
    await user.click(document.body);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('REQ-254: Ctrl+K opens the palette from a text field too', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/runs', routes: runsRoute });
    await pageHeading('Runs');
    await user.click(screen.getByRole('textbox', { name: 'Find a run by id' }));
    await openPalette(user);
  });

  it('REQ-254: the letter after G must come within 1.5 s', async () => {
    const user = userEvent.setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      renderSignedIn({ hash: '#/workflows' });
      await pageHeading('Workflows');
      await user.keyboard('g');
      vi.setSystemTime(Date.now() + 1_600);
      await user.keyboard('a');
      expect(window.location.hash).toBe('#/workflows');
    } finally {
      vi.useRealTimers();
    }
  });

  it('REQ-254: G then a letter typed into a field types it and goes nowhere', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/runs', routes: runsRoute });
    await pageHeading('Runs');
    const search = screen.getByRole('textbox', { name: 'Find a run by id' });
    await user.keyboard('g');
    search.focus();
    await user.keyboard('w');
    expect(search).toHaveValue('w');
    expect(window.location.hash).toMatch(/^#\/runs/);
  });

  it('REQ-254: G then a letter jumps to that nav page', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/workflows', routes: runsRoute });
    await pageHeading('Workflows');
    await user.keyboard('gr');
    await pageHeading('Runs');
    expect(window.location.hash).toBe('#/runs');
    await user.keyboard('ga');
    await pageHeading('Approvals');
    // A letter with no G before it is not a jump.
    await user.keyboard('w');
    expect(window.location.hash).toBe('#/approvals');
  });

  it('REQ-254: J and K move focus down and up the list rows and stop at the ends', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/runs', routes: runsRoute });
    await pageHeading('Runs');
    await screen.findByRole('table');
    await user.keyboard('j');
    expect(runLink('run_a')).toHaveFocus();
    await user.keyboard('jj');
    expect(runLink('run_c')).toHaveFocus();
    await user.keyboard('j');
    expect(runLink('run_c')).toHaveFocus();
    await user.keyboard('k');
    expect(runLink('run_b')).toHaveFocus();
  });

  it('REQ-254: J on a page with no list says so politely', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/settings/appearance' });
    await screen.findByLabelText('View');
    await user.keyboard('j');
    expect(
      await screen.findByText('No list on this page', { selector: '[aria-live] *, [aria-live]' }),
    ).toBeInTheDocument();
  });

  it('REQ-254: single-key shortcuts never fire while typing in a field', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/runs', routes: runsRoute });
    await pageHeading('Runs');
    const search = screen.getByRole('textbox', { name: 'Find a run by id' });
    await user.click(search);
    await user.keyboard('gw?j');
    expect(search).toHaveFocus();
    expect(window.location.hash).toMatch(/^#\/runs/);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('REQ-254: ? lists the shortcuts, with a G key for each nav page', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/workflows' });
    await pageHeading('Workflows');
    await user.keyboard('?');
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(within(dialog).getByText('G then R')).toBeInTheDocument();
    expect(within(dialog).getByText('Go to Audit log')).toBeInTheDocument();
    expect(within(dialog).getByText('Ctrl K or ⌘ K')).toBeInTheDocument();
    expect(await axeViolations(dialog)).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('REQ-254: keys that confirm IME text neither move the choice nor run it', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/workflows', routes: runsRoute });
    await pageHeading('Workflows');
    const dialog = await openPalette(user);
    await user.keyboard('go to');
    const search = within(dialog).getByRole('combobox', { name: 'Command' });
    const selected = () => within(dialog).getByRole('option', { selected: true }).textContent;
    const before = selected();
    fireEvent.keyDown(search, { key: 'ArrowDown', isComposing: true });
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true });
    expect(selected()).toBe(before);
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/workflows');
  });

  it('REQ-254: the Enter that confirms IME text in Safari (keyCode 229) runs nothing', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/workflows', routes: runsRoute });
    await pageHeading('Workflows');
    const dialog = await openPalette(user);
    await user.keyboard('go to');
    const search = within(dialog).getByRole('combobox', { name: 'Command' });
    // Safari ends the composition before this keydown, so only keyCode marks it.
    fireEvent.keyDown(search, { key: 'Enter', keyCode: 229, isComposing: false });
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/workflows');
  });

  it('REQ-254: the palette has a Close button, also when nothing matches', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/workflows', routes: runsRoute });
    await pageHeading('Workflows');
    const dialog = await openPalette(user);
    await user.keyboard('zzz');
    expect(within(dialog).getByRole('status')).toHaveTextContent('No command matches.');
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('REQ-254: opening the shortcut list from the palette puts focus inside the list', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/workflows', routes: runsRoute });
    await pageHeading('Workflows');
    await openPalette(user);
    await user.keyboard('keyboard shortcuts{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus();
    });
  });

  it('REQ-254: a token tab keeps v1 keys: no palette, no jumps', async () => {
    const user = userEvent.setup();
    renderConsole({
      hash: '#/workflows',
      routes: { 'GET /workflows': () => json(200, { workflows: [] }) },
    });
    await screen.findByRole('heading', { level: 1, name: 'Workflows' });
    await user.keyboard('{Control>}k{/Control}?gr');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(window.location.hash).toBe('#/workflows');
  });
});
