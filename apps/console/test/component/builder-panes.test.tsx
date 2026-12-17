// @vitest-environment jsdom
import '../support/dom.js';
import '../support/react-flow.js';
import '../support/builder-chunk.js';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ValidateResponse } from '@relay/contract';
import { describe, expect, it } from 'vitest';
import { json } from '../support/fake-api.js';
import { workflowFor } from '../support/fixtures.js';
import { renderSignedIn } from '../support/render.js';

const WF = 'wf_support_triage';

// The builder's panes read in the order they show (D-1981).
describe('builder panes (D-1981)', () => {
  it('REQ-315: on a wide editor the canvas, Steps and step form show in their reading order', async () => {
    renderSignedIn({
      hash: `#/workflows/${WF}/builder`,
      routes: {
        'GET /ops/flags': () => json(200, { profile: 'production', flags: [] }),
        [`GET /workflows/${WF}`]: () => json(200, workflowFor(WF)),
        'GET /catalog': () => json(200, { nodes: [] }),
      },
    });
    const canvas = await screen.findByRole('group', { name: 'Builder canvas' });
    await within(canvas).findByText('refund_gate');
    const steps = screen.getByRole('region', { name: 'Steps' });
    const form = screen.getByRole('region', { name: 'No step selected' });
    const follows = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(canvas, steps) && follows(steps, form)).toBe(true);
    // Columns 1, 2 and 3 hold them in that same order.
    expect(canvas.closest('[id]')?.className).toMatch(/@6xl:col-start-1/);
    expect(steps.parentElement?.className).toMatch(/@6xl:col-start-2/);
    expect(form.className).toMatch(/@6xl:col-start-3/);
  });

  it('REQ-315: the builder bar reads as the app preview: crumb, issue count and Publish, tools below', async () => {
    const user = userEvent.setup();
    const found: ValidateResponse = {
      valid: false,
      errors: [
        {
          code: 'invalid_param',
          path: 'nodes.0.params.model',
          node_id: 'classify',
          field: 'model',
          message: 'model is required',
        },
      ],
      warnings: [
        {
          code: 'approval_path_missing',
          path: 'nodes.4',
          node_id: 'issue_refund',
          field: null,
          message: '"issue_refund" can be reached with no approval node before it',
        },
      ],
      lint: [],
    };
    renderSignedIn({
      hash: `#/workflows/${WF}/builder`,
      routes: {
        'GET /ops/flags': () => json(200, { profile: 'production', flags: [] }),
        [`GET /workflows/${WF}`]: () => json(200, workflowFor(WF)),
        'GET /catalog': () => json(200, { nodes: [] }),
        'POST /workflows/validate': () => json(200, found),
      },
    });
    const title = await screen.findByRole('heading', {
      level: 1,
      name: `Builder: ${workflowFor(WF).name}`,
    });
    // The builder draws its own bar (D-3207), the tools row under it.
    const bar = document.querySelector<HTMLElement>('[data-builder-bar]');
    if (bar === null) throw new Error('no builder bar');
    expect(bar).toContainElement(title);
    expect(within(bar).getByRole('link', { name: 'Workflows' })).toHaveAttribute(
      'href',
      '#/workflows',
    );
    const count = await within(bar).findByRole('button', { name: '1 to fix, 1 to check' });
    expect(within(bar).getByRole('button', { name: 'Publish…' })).toBeInTheDocument();
    // Undo, Redo and Commands sit in the bar's tools row, icon buttons named for screen readers.
    const toolsRow = document.querySelector<HTMLElement>('[data-builder-bar]');
    if (toolsRow === null) throw new Error('no builder bar');
    const tools = within(toolsRow).getByRole('toolbar', { name: 'Edit' });
    for (const name of ['Undo', 'Redo', /Commands/, 'JSON']) {
      expect(within(tools).getByRole('button', { name })).toBeInTheDocument();
    }
    // Ctrl+K from the bar opens the builder's palette, not the console's page list, and only once.
    within(tools).getByRole('button', { name: 'Undo' }).focus();
    await user.keyboard('{Control>}k{/Control}');
    expect(await screen.findAllByRole('dialog', { name: 'Builder palette' })).toHaveLength(1);
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Builder palette' })).not.toBeInTheDocument();
    });
    await user.click(count);
    expect(screen.getByRole('heading', { level: 2, name: 'Issues' })).toHaveFocus();
    // The Steps pane header counts the steps; the zoom group shows the zoom between its buttons.
    const steps = screen.getByRole('region', { name: 'Steps' });
    expect(within(steps).getByText(/^\d+ steps?$/)).toBeInTheDocument();
    const zoom = screen.getByRole('toolbar', { name: 'Canvas' });
    expect(within(zoom).getByText(/^\d+%$/)).toHaveAttribute('aria-hidden', 'true');
    for (const name of ['Zoom out', 'Zoom in', 'Fit']) {
      expect(within(zoom).getByRole('button', { name })).toBeInTheDocument();
    }
  });

  it('REQ-315: the bar carries the draft chip, the View switch, Test run and Publish, with the tools in preview order', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: `#/workflows/${WF}/builder`,
      routes: {
        'GET /ops/flags': () => json(200, { profile: 'production', flags: [] }),
        [`GET /workflows/${WF}`]: () => json(200, workflowFor(WF)),
        // A stored layout, so the editor offers notes.
        [`GET /workflows/${WF}/builder`]: () =>
          json(200, {
            workflow: workflowFor(WF),
            ui: { schema: 1, nodes: {}, notes: [], groups: [] },
            revision: 1,
            updated_at: null,
          }),
        'GET /catalog': () => json(200, { nodes: [] }),
      },
    });
    const canvas = await screen.findByRole('group', { name: 'Builder canvas' });
    await within(canvas).findByText('refund_gate');
    const bar = document.querySelector<HTMLElement>('[data-builder-bar]');
    if (bar === null) throw new Error('no builder bar');
    // Nothing edited yet, so the draft is what the server holds (D-3208).
    expect(within(bar).getByText('Draft, saved')).toBeInTheDocument();
    const view = within(bar).getByRole('group', { name: 'View' });
    const simple = within(view).getByRole('button', { name: 'Simple' });
    const developer = within(view).getByRole('button', { name: 'Developer' });
    expect(developer).toHaveAttribute('aria-pressed', 'true');
    await user.click(simple);
    expect(simple).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.dataset.view).toBe('simple');
    await user.click(developer);
    // The tools row runs as the preview's: Undo, Redo, Tidy up, Note, History, Commands.
    const tools = within(bar).getByRole('toolbar', { name: 'Edit' });
    const names = within(tools)
      .getAllByRole('button')
      .map((b) => b.textContent.replace(/Ctrl K$/, '').trim() || b.getAttribute('aria-label'));
    expect(names).toEqual(['Undo', 'Redo', 'Tidy up', 'Note', 'History', 'Commands', 'JSON']);
    // Test run leads to the Simulation panel; History to the version compare.
    await user.click(within(bar).getByRole('button', { name: 'Test run' }));
    expect(screen.getByRole('heading', { level: 2, name: 'Simulation' })).toHaveFocus();
    await user.click(within(tools).getByRole('button', { name: 'History' }));
    const compare = screen.getByRole('region', { name: 'Compare with a version' });
    expect(compare.contains(document.activeElement)).toBe(true);
  });

  it('REQ-315: T from the canvas leads to Simulation, N and T are left alone while typing, and the chip follows edits', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: `#/workflows/${WF}/builder`,
      routes: {
        'GET /ops/flags': () => json(200, { profile: 'production', flags: [] }),
        [`GET /workflows/${WF}`]: () => json(200, workflowFor(WF)),
        [`GET /workflows/${WF}/builder`]: () =>
          json(200, {
            workflow: workflowFor(WF),
            ui: { schema: 1, nodes: {}, notes: [], groups: [] },
            revision: 1,
            updated_at: null,
          }),
        'GET /catalog': () => json(200, { nodes: [] }),
      },
    });
    const canvas = await screen.findByRole('group', { name: 'Builder canvas' });
    await within(canvas).findByText('refund_gate');
    const bar = document.querySelector<HTMLElement>('[data-builder-bar]');
    if (bar === null) throw new Error('no builder bar');
    // T on a Steps row goes to the Simulation panel, as the hint says (D-3208).
    const rows = document.querySelectorAll<HTMLElement>('[data-step-row]');
    const last = rows[rows.length - 1];
    if (last === undefined) throw new Error('no step rows');
    last.focus();
    await user.keyboard('t');
    expect(screen.getByRole('heading', { level: 2, name: 'Simulation' })).toHaveFocus();
    // Typed into a field, N and T are letters, not shortcuts (WCAG 2.1.4).
    await user.click(within(bar).getByRole('button', { name: 'Note' }));
    const words = await screen.findByRole('textbox', { name: 'Note 1' });
    await waitFor(() => {
      expect(words).toHaveFocus();
    });
    await user.keyboard('nt');
    expect(words).toHaveValue('nt');
    expect(screen.queryByRole('textbox', { name: 'Note 2' })).toBeNull();
    // An edit makes the draft differ from what the server holds; undo brings it back.
    expect(within(bar).getByText('Draft, saved')).toBeInTheDocument();
    last.focus();
    await user.click(last);
    await user.keyboard('{Delete}');
    expect(await within(bar).findByText('Draft, not published')).toBeInTheDocument();
    await user.click(within(bar).getByRole('button', { name: 'Undo' }));
    expect(await within(bar).findByText('Draft, saved')).toBeInTheDocument();
  });
});
