// @vitest-environment jsdom
import '../support/dom.js';
import '../support/react-flow.js';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { Workflow } from '@relay/contract';
import { hrefFor } from '../../src/app/router.js';
import { queryKeys } from '../../src/hooks/query-keys.js';
import { axeViolations } from '../support/axe.js';
import { apiError, json } from '../support/fake-api.js';
import { workflowFor } from '../support/fixtures.js';
import { renderConsole, renderSignedIn, TEST_SESSION } from '../support/render.js';

const WF = 'wf_support_triage';
const routes = { [`GET /workflows/${WF}`]: () => json(200, workflowFor(WF)) };

const follows = (a: Element, b: Element): boolean =>
  (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

/** Each fact in the strip as "term: value". */
function strip(): string[] {
  const dl = document.querySelector('[data-fact-strip]');
  if (dl === null) return [];
  return [...dl.querySelectorAll('dt')].map(
    (dt) => `${dt.textContent}: ${dt.nextElementSibling?.textContent ?? ''}`,
  );
}

afterEach(() => {
  window.localStorage.clear();
});

describe('workflow detail layout (REQ-302)', () => {
  it('REQ-302: a signed-in page opens with the id as eyebrow, the title, Edit in builder and the preview’s “…” menu (D-3315)', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: `#/workflows/${WF}`, routes });
    const title = await screen.findByRole('heading', { level: 1, name: 'Support ticket triage' });
    const header = title.closest('[data-page-header]');
    if (!(header instanceof HTMLElement)) throw new Error('no page header');
    expect(header.querySelector('[data-eyebrow]')).toHaveTextContent(WF);
    const actions = within(header);
    expect(actions.getByRole('link', { name: 'Edit in builder' })).toHaveAttribute(
      'href',
      `#/workflows/${WF}/builder`,
    );
    expect(await axeViolations(document.body)).toEqual([]);
    // The other pages about the workflow sit in the "…" menu, as the preview's header.
    await user.click(actions.getByRole('button', { name: 'More actions' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Runs of this workflow' })).toHaveAttribute(
      'href',
      hrefFor({ name: 'runs', workflowId: WF }),
    );
    expect(within(menu).getByRole('menuitem', { name: 'Test cases' })).toHaveAttribute(
      'href',
      hrefFor({ name: 'workflow_tests', workflowId: WF }),
    );
  });

  it('REQ-251, REQ-302: Run now sits in the head before Edit in builder, and the status carries the serving version (D-3324)', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: `#/workflows/${WF}`,
      routes: {
        ...routes,
        [`GET /workflows/${WF}/versions`]: () =>
          json(200, {
            workflow_id: WF,
            published_version: 4,
            draft_changed: false,
            versions: [
              { version: 4, created_at: '2026-11-28T10:00:00.000Z', serving: true, git: null },
            ],
            next_before: null,
          }),
      },
    });
    const title = await screen.findByRole('heading', { level: 1, name: 'Support ticket triage' });
    const header = title.closest('[data-page-header]');
    if (!(header instanceof HTMLElement)) throw new Error('no page header');
    const run = within(header).getByRole('button', { name: 'Run now' });
    expect(follows(run, within(header).getByRole('link', { name: 'Edit in builder' }))).toBe(true);
    // The old Run section below is gone: one Run now on the page.
    expect(screen.getAllByRole('button', { name: 'Run now' })).toHaveLength(1);
    expect(screen.queryByRole('heading', { level: 2, name: 'Run' })).toBeNull();
    expect(await screen.findByText('v4')).toHaveAttribute('data-serving-version');
    await user.click(run);
    expect(
      await screen.findByRole('alertdialog', { name: 'Run Support ticket triage now?' }),
    ).toBeVisible();
  });

  it('REQ-302: a failed versions reread hides the serving version rather than showing a stale one', async () => {
    let versionsUp = true;
    const { queryClient } = renderSignedIn({
      hash: `#/workflows/${WF}`,
      routes: {
        ...routes,
        [`GET /workflows/${WF}/versions`]: () =>
          versionsUp
            ? json(200, {
                workflow_id: WF,
                published_version: 1,
                draft_changed: false,
                versions: [
                  { version: 1, created_at: '2026-11-28T10:00:00.000Z', serving: true, git: null },
                ],
                next_before: null,
              })
            : apiError(400, 'bad_request', 'Versions unavailable'),
      },
    });
    expect(await screen.findByText('v1')).toHaveAttribute('data-serving-version');
    versionsUp = false;
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.versions(WF) }));
    await waitFor(() => {
      expect(document.querySelector('[data-serving-version]')).toBeNull();
    });
  });

  it('REQ-302: with a changed draft, Trigger describes the serving version, not the draft', async () => {
    const draft = workflowFor(WF);
    const serving = { ...draft.definition, trigger: { type: 'manual' as const } };
    renderSignedIn({
      hash: `#/workflows/${WF}`,
      routes: {
        ...routes,
        [`GET /workflows/${WF}/versions`]: () =>
          json(200, {
            workflow_id: WF,
            published_version: 1,
            draft_changed: true,
            versions: [
              { version: 1, created_at: '2026-11-28T10:00:00.000Z', serving: true, git: null },
            ],
            next_before: null,
          }),
        [`GET /workflows/${WF}/versions/1`]: () =>
          json(200, {
            version: 1,
            created_at: '2026-11-28T10:00:00.000Z',
            serving: true,
            git: null,
            workflow_id: WF,
            definition: serving,
          }),
      },
    });
    await waitFor(() => {
      expect(
        within(screen.getByRole('region', { name: 'Trigger' })).getByText('manual'),
      ).toBeVisible();
    });
    const panel = within(screen.getByRole('region', { name: 'Trigger' }));
    expect(panel.queryByText('Webhook URL')).not.toBeInTheDocument();
  });

  it('REQ-251: a draft’s Run now is off in the head and says why', async () => {
    const draft: Workflow = { ...workflowFor(WF), status: 'draft' };
    renderSignedIn({
      hash: `#/workflows/${WF}`,
      routes: { [`GET /workflows/${WF}`]: () => json(200, draft) },
    });
    const run = await screen.findByRole('button', { name: 'Run now' });
    expect(run).toBeDisabled();
    expect(run).toHaveAccessibleDescription("A draft can't run. Publish it first.");
    // No version serves a draft, so the status stands alone.
    expect(document.querySelector('[data-serving-version]')).toBeNull();
  });

  it('REQ-302: the facts sit in one quiet line under the title, as the preview’s chip row (D-3315)', async () => {
    renderSignedIn({ hash: `#/workflows/${WF}`, routes });
    await screen.findByRole('heading', { level: 1, name: 'Support ticket triage' });
    expect(strip()).toEqual([
      'Status: published',
      'Trigger: webhook',
      'Entry: classify',
      'Step cap: 50',
      'Timeout: 300 s',
      'AI token cap: 10000',
    ]);
  });

  it('REQ-302: a limit the definition leaves unset is left out of the strip, not shown as 0', async () => {
    const base = workflowFor(WF);
    const bare: Workflow = {
      ...base,
      definition: { ...base.definition, limits: { max_steps: base.definition.limits.max_steps } },
    };
    renderSignedIn({
      hash: `#/workflows/${WF}`,
      routes: { [`GET /workflows/${WF}`]: () => json(200, bare) },
    });
    await screen.findByRole('heading', { level: 1, name: 'Support ticket triage' });
    expect(strip()).toEqual([
      'Status: published',
      'Trigger: webhook',
      'Entry: classify',
      'Step cap: 50',
    ]);
    const dl = document.querySelector('[data-fact-strip]');
    expect(dl).not.toHaveTextContent(/undefined/);
    // Panels are hairlines; the card shadow is for step cards and KPI tiles (REQ-303).
    for (const tile of dl?.children ?? []) expect(tile).not.toHaveClass('shadow-card');
  });

  it('REQ-302: a viewer gets the same header without Edit in builder', async () => {
    renderSignedIn({
      hash: `#/workflows/${WF}`,
      routes: {
        ...routes,
        'GET /auth/session': () => json(200, { ...TEST_SESSION, workspace_role: 'viewer' }),
      },
    });
    const title = await screen.findByRole('heading', { level: 1, name: 'Support ticket triage' });
    const header = title.closest('[data-page-header]');
    if (!(header instanceof HTMLElement)) throw new Error('no page header');
    expect(within(header).getByRole('button', { name: 'More actions' })).toBeInTheDocument();
    expect(within(header).queryByRole('link', { name: 'Edit in builder' })).toBeNull();
  });

  it('REQ-302: the graph comes before the nodes table, and the JSON comes last', async () => {
    renderSignedIn({ hash: `#/workflows/${WF}`, routes });
    const graph = await screen.findByRole('heading', { level: 2, name: 'How it runs' });
    const nodes = screen.getByRole('heading', { level: 2, name: 'Nodes' });
    const json = screen.getByRole('heading', { level: 2, name: 'Definition', hidden: true });
    expect(follows(graph, nodes)).toBe(true);
    expect(follows(nodes, json)).toBe(true);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('REQ-302: the graph sits in the preview’s “How it runs” panel with its builder button, the description under it (D-3315)', async () => {
    renderSignedIn({ hash: `#/workflows/${WF}`, routes });
    const graph = await screen.findByRole('heading', { level: 2, name: 'How it runs' });
    const graphPanel = graph.closest('[data-panel]');
    if (!(graphPanel instanceof HTMLElement)) throw new Error('no graph panel');
    expect(within(graphPanel).getByRole('link', { name: 'Open in builder' })).toHaveAttribute(
      'href',
      hrefFor({ name: 'builder', workflowId: WF }),
    );
    expect(workflowFor(WF).description).not.toBeNull();
    expect(graphPanel).toHaveTextContent(workflowFor(WF).description ?? '');
    const nodes = screen.getByRole('heading', { level: 2, name: 'Nodes' });
    expect(nodes.closest('[data-panel]')).not.toBeNull();
  });

  it('REQ-250: a section strip, then recent runs beside the trigger, as the app preview lays out the page (D-2357)', async () => {
    const user = userEvent.setup();
    const run = {
      run_id: 'run_1',
      workflow_id: WF,
      workflow_name: 'Support ticket triage',
      status: 'succeeded',
      trigger_type: 'webhook',
      error: null,
      created_at: '2026-12-10T09:00:00.000Z',
      started_at: '2026-12-10T10:00:00.000Z',
      finished_at: '2026-12-10T10:00:02.000Z',
      duration_ms: 2000,
    };
    renderSignedIn({
      hash: `#/workflows/${WF}`,
      routes: {
        ...routes,
        [`GET /runs?workflowId=${WF}&limit=6`]: () => json(200, { runs: [run], next_cursor: null }),
      },
    });
    const nav = await screen.findByRole('navigation', { name: 'Workflow sections' });
    expect(within(nav).getByRole('link', { name: 'Overview' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(nav).getByRole('link', { name: 'Runs' })).toHaveAttribute(
      'href',
      hrefFor({ name: 'runs', workflowId: WF }),
    );
    const recent = (await screen.findByRole('heading', { level: 2, name: 'Recent runs' })).closest(
      '[data-panel]',
    );
    if (!(recent instanceof HTMLElement)) throw new Error('no recent runs panel');
    expect(await within(recent).findByRole('link', { name: 'run_1' })).toHaveAttribute(
      'href',
      hrefFor({ name: 'run', runId: 'run_1' }),
    );
    expect(within(recent).getByText('2.0 s')).toBeInTheDocument();
    // Started is when the run started, not when it was queued.
    expect(within(recent).getByRole('cell', { name: /, / }).querySelector('time')).toHaveAttribute(
      'datetime',
      '2026-12-10T10:00:00.000Z',
    );
    const trigger = screen
      .getByRole('heading', { level: 2, name: 'Trigger' })
      .closest('[data-panel]');
    if (!(trigger instanceof HTMLElement)) throw new Error('no trigger panel');
    // The webhook's address and a request to copy; the secret stays an environment variable.
    expect(trigger).toHaveTextContent(`/hooks/${WF}`);
    expect(trigger).toHaveTextContent('X-Relay-Secret: $RELAY_SECRET');
    expect(follows(recent, trigger)).toBe(true);
    // A section further down takes focus from the strip.
    const versions = await screen.findByRole('heading', { level: 2, name: 'Versions' });
    await user.click(within(nav).getByRole('button', { name: 'Versions' }));
    expect(versions).toHaveFocus();
    const history = await screen.findByRole('heading', { level: 2, name: 'Audit history' });
    await user.click(within(nav).getByRole('button', { name: 'Audit history' }));
    expect(history).toHaveFocus();
  });

  it('REQ-250: Recent runs asks for six rows and lists at most six, newest first', async () => {
    const at = (n: number): string => `2026-12-10T10:0${String(n)}:00.000Z`;
    // The api answers newest first: run_7 is the newest.
    const runs = [7, 6, 5, 4, 3, 2, 1].map((n) => ({
      run_id: `run_${String(n)}`,
      workflow_id: WF,
      workflow_name: 'Support ticket triage',
      status: 'succeeded',
      trigger_type: 'webhook',
      error: null,
      created_at: at(n),
      started_at: at(n),
      finished_at: at(n),
      duration_ms: 1000,
    }));
    const { calls } = renderSignedIn({
      hash: `#/workflows/${WF}`,
      routes: {
        ...routes,
        [`GET /runs?workflowId=${WF}&limit=6`]: () => json(200, { runs, next_cursor: null }),
      },
    });
    const recent = (await screen.findByRole('heading', { level: 2, name: 'Recent runs' })).closest(
      '[data-panel]',
    );
    if (!(recent instanceof HTMLElement)) throw new Error('no recent runs panel');
    await within(recent).findByRole('link', { name: 'run_7' });
    const ids = within(recent)
      .getAllByRole('link')
      .map((a) => a.textContent)
      .filter((t) => t.startsWith('run_'));
    expect(ids).toEqual(['run_7', 'run_6', 'run_5', 'run_4', 'run_3', 'run_2']);
    expect(calls.some((c) => c.path === `/runs?workflowId=${WF}&limit=6`)).toBe(true);
  });

  it('REQ-250: a manual trigger’s panel shows the trigger API call, with the input to fill in', async () => {
    const manual = workflowFor('wf_runaway');
    expect(manual.definition.trigger.type).toBe('manual');
    renderSignedIn({
      hash: '#/workflows/wf_runaway',
      routes: { 'GET /workflows/wf_runaway': () => json(200, manual) },
    });
    const heading = await screen.findByRole('heading', { level: 2, name: 'Trigger' });
    const panel = heading.closest('[data-panel]');
    if (!(panel instanceof HTMLElement)) throw new Error('no trigger panel');
    expect(panel).toHaveTextContent('/workflows/wf_runaway/trigger');
    expect(panel).toHaveTextContent('Authorization: Bearer $RELAY_API_KEY');
    expect(panel).not.toHaveTextContent('Webhook URL');
  });

  it('REQ-302: a token tab keeps v1’s page, with no header or fact strip', async () => {
    renderConsole({ hash: `#/workflows/${WF}`, routes });
    const title = await screen.findByRole('heading', { level: 1, name: 'Support ticket triage' });
    expect(title.closest('[data-page-header]')).toBeNull();
    expect(document.querySelector('[data-fact-strip]')).toBeNull();
  });
});
