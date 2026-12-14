// @vitest-environment jsdom
import '../support/dom.js';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ApprovalPage, RunList } from '@relay/contract';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { savePreference } from '../../src/app/settings.js';
import { GLOSSARY } from '../../src/copy/copy.js';
import { axeViolations } from '../support/axe.js';
import { json, type Responder } from '../support/fake-api.js';
import { runOf, summaryOf } from '../support/fixtures.js';
import { renderConsole, renderSignedIn } from '../support/render.js';

const none: ApprovalPage = { approvals: [], next_cursor: null };
function routes(runs: RunList = { runs: [], next_cursor: null }): Record<string, Responder> {
  return {
    'GET /runs': () => json(200, runs),
    'GET /approvals?status=approved&limit=50': () => json(200, none),
    'GET /approvals?status=rejected&limit=50': () => json(200, none),
  };
}

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  delete document.documentElement.dataset.view;
});

describe('help page (D-3320)', () => {
  it('REQ-364, REQ-365: #/help leads with the preview head, the getting-started tally and every glossary term', async () => {
    const run = runOf('wf_expense_approval', { run_id: 'run_h1', status: 'succeeded' });
    renderSignedIn({
      hash: '#/help',
      routes: routes({ runs: [summaryOf(run)], next_cursor: null }),
    });
    const h1 = await screen.findByRole('heading', {
      level: 1,
      name: 'Getting started and glossary',
    });
    expect(h1.closest('section')).toHaveTextContent(/^Help/);
    expect(document.title).toMatch(/^Help · /);
    const started = await screen.findByRole('region', { name: 'Getting started' });
    await waitFor(() => {
      expect(started).toHaveTextContent('1 of 4 done');
    });
    const items = within(started).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    const done = items.find((li) => li.dataset.state === 'done');
    if (done === undefined) throw new Error('no done item');
    expect(done).toHaveTextContent('Done: Start a run');
    const struck = within(done).getByRole('link');
    expect(struck).toHaveClass('line-through');
    // Any underline utility sets the same property and would wipe the strike out.
    expect(struck.className).not.toMatch(/(^|\s)(hover:)?(no-)?underline(\s|$)/);
    // A done item drops its hint; one to do keeps it.
    expect(done).not.toHaveTextContent('Run a published workflow');
    expect(items[0]).toHaveTextContent('To do: Open a workflow in the builder');
    expect(items[0]).toHaveTextContent('Pick a workflow and open its builder');
    const glossary = screen.getByRole('region', { name: 'Glossary' });
    expect(
      within(glossary)
        .getAllByRole('term')
        .map((t) => t.firstChild?.textContent),
    ).toEqual(GLOSSARY.map((g) => g.term));
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('REQ-365: an item still being checked says so and keeps its hint', async () => {
    const r = routes();
    // The approvals reads never answer, so the approval item stays unknown.
    r['GET /approvals?status=approved&limit=50'] = () => new Promise<Response>(() => undefined);
    renderSignedIn({ hash: '#/help', routes: r });
    const started = await screen.findByRole('region', { name: 'Getting started' });
    const item = await waitFor(() => {
      const found = started.querySelector('[data-state="unknown"]');
      if (!(found instanceof HTMLElement)) throw new Error('no unknown item');
      return found;
    });
    expect(item).toHaveTextContent('Checking: Approve or reject a step');
    expect(item).toHaveTextContent('A run that reaches an approval step waits');
  });

  it('REQ-364: a token tab gets no help page', async () => {
    renderConsole({ hash: '#/help' });
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Glossary' })).toBeNull();
  });

  it('REQ-359: the Developer view shows each term’s developer name; the Simple view leaves it out', async () => {
    savePreference('view', 'developer');
    renderSignedIn({ hash: '#/help', routes: routes() });
    const glossary = await screen.findByRole('region', { name: 'Glossary' });
    expect(within(glossary).getByText('run_id', { selector: 'code' })).toBeVisible();
  });

  it('REQ-359: in the Simple view the glossary is plain words only', async () => {
    savePreference('view', 'simple');
    renderSignedIn({ hash: '#/help', routes: routes() });
    const glossary = await screen.findByRole('region', { name: 'Glossary' });
    expect(within(glossary).queryByText('run_id')).toBeNull();
    expect(glossary.querySelector('code')).toBeNull();
  });

  it('REQ-254: the shortcut tiles open the shortcut list and the palette', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/help', routes: routes() });
    const tiles = await screen.findByRole('region', { name: 'Shortcuts' });
    expect(tiles).toHaveTextContent('G R Go to runs');
    expect(tiles).toHaveTextContent('J / K Next and previous row');
    await user.click(within(tiles).getByRole('button', { name: '? All shortcuts' }));
    expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await user.click(within(tiles).getByRole('button', { name: 'Ctrl K Search and jump' }));
    expect(await screen.findByRole('dialog')).toBeVisible();
  });

  it('REQ-364: the Help menu opens the help page first', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/runs', routes: routes() });
    await user.click(await screen.findByRole('button', { name: 'Help' }));
    const items = await screen.findAllByRole('menuitem');
    expect(items[0]).toHaveTextContent('Help page');
    expect(items[0]).toHaveAttribute('href', '#/help');
  });
});
