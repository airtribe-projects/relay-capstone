// @vitest-environment jsdom
import '../support/dom.js';
import '../support/react-flow.js';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Canvas } from '../../src/builder/canvas.js';
import { InsertContext } from '../../src/builder/insert-edge.js';
import { buildGraph } from '../../src/builder/graph-model.js';
import { findSteps, STEP_SEARCH_LIMIT, StepSearch } from '../../src/builder/step-search.js';
import { axeViolations } from '../support/axe.js';
import { workflowFor } from '../support/fixtures.js';

const WF = 'wf_support_triage';

function card(root: ParentNode, id: string): HTMLElement | undefined {
  return [...root.querySelectorAll<HTMLElement>('.react-flow__node')].find(
    (n) => n.dataset['id'] === id,
  );
}

async function drawn(developer = false): Promise<HTMLElement> {
  const definition = workflowFor(WF).definition;
  const { container } = render(
    <InsertContext.Provider value={() => undefined}>
      <Canvas
        graph={buildGraph(definition, undefined, { issue_refund: 'Pay the refund' })}
        label="Builder canvas"
        mode="edit"
        developer={developer}
      />
    </InsertContext.Provider>,
  );
  await screen.findByText('refund_gate');
  return container;
}

// Find a step opens from its button beside the zoom, which took the canvas's top left (D-3210).
async function openFind(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(screen.getByRole('button', { name: 'Find a step' }));
  return screen.getByRole('combobox', { name: 'Find a step' });
}

describe('finding a step on the builder canvas (REQ-326 part two)', () => {
  it('REQ-326: a step matches when its name, id or type holds every word typed, in any case', () => {
    const steps = [
      { id: 'notify_customer', label: 'notify_customer', type: 'notify', name: 'Tell the buyer' },
      { id: 'issue_refund', label: 'issue_refund', type: 'order_action' },
      { id: 'route', label: 'route', type: 'condition' },
    ];
    expect(findSteps(steps, 'BUYER tell').map((s) => s.id)).toEqual(['notify_customer']);
    expect(findSteps(steps, 'order').map((s) => s.id)).toEqual(['issue_refund']);
    expect(findSteps(steps, 'o').map((s) => s.id)).toEqual([
      'notify_customer',
      'issue_refund',
      'route',
    ]);
    expect(findSteps(steps, '   ')).toEqual([]);
    expect(findSteps(steps, 'refund buyer')).toEqual([]);
  });

  it('REQ-326: choosing a step hidden in a collapsed branch opens the branch and focuses its card, which keeps the tab stop', async () => {
    const user = userEvent.setup();
    const container = await drawn();
    await user.click(screen.getByRole('button', { name: 'Collapse Yes branch of route, 3 steps' }));
    await waitFor(() => {
      expect(card(container, 'issue_refund')).toBeUndefined();
    });
    const find = await openFind(user);
    await user.type(find, 'pay');
    const list = screen.getByRole('listbox', { name: 'Matching steps' });
    expect(
      within(list)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Pay the refund']);
    expect(screen.getByText('1 step matches.')).toBeInTheDocument();
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(card(container, 'issue_refund')).toHaveFocus();
    });
    expect(card(container, 'issue_refund')).toHaveAttribute('tabindex', '0');
    // Going there closes the search, so it never sits over the card it found.
    expect(screen.queryByRole('combobox', { name: 'Find a step' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Find a step' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('REQ-326: the arrow keys pick among matches, Escape clears the search, and no match says so', async () => {
    const user = userEvent.setup();
    const container = await drawn(true);
    const find = await openFind(user);
    await user.type(find, 'notify');
    const options = within(screen.getByRole('listbox')).getAllByRole('option');
    // Developer view names each match's id and type as well.
    expect(options.map((o) => o.textContent)).toEqual([
      'notify_customernotify',
      'notify_supportnotify',
    ]);
    expect(find).toHaveAttribute('aria-activedescendant', options[0]?.id);
    await user.keyboard('{ArrowDown}');
    expect(find).toHaveAttribute('aria-activedescendant', options[1]?.id);
    expect(await axeViolations(container)).toEqual([]);
    await user.keyboard('{Escape}');
    expect(find).toHaveValue('');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    const viewport = container.querySelector<HTMLElement>('.react-flow__viewport');
    const before = viewport?.style.transform;
    // The canvas's zoom keys (F fits, 0 resets, = and - zoom) are text here.
    await user.type(find, 'f0=-');
    expect(find).toHaveValue('f0=-');
    expect(screen.getByText('No step matches.')).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    expect(viewport?.style.transform).toBe(before);
  });

  it('REQ-326: the list stops at its limit and the status counts the rest', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: STEP_SEARCH_LIMIT + 5 }, (_, i) => ({
      id: `step_${String(i)}`,
      label: `step_${String(i)}`,
      type: 'notify',
    }));
    render(<StepSearch steps={many} onGo={() => undefined} developer={false} />);
    await user.type(screen.getByRole('combobox', { name: 'Find a step' }), 'step');
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(
      STEP_SEARCH_LIMIT,
    );
    expect(screen.getByText('25 steps match; the first 20 are listed.')).toBeInTheDocument();
  });

  it('REQ-326: a click on a match pans the canvas to the card out of view and focuses it', async () => {
    const user = userEvent.setup();
    const container = await drawn();
    const viewport = container.querySelector<HTMLElement>('.react-flow__viewport');
    const before = viewport?.style.transform;
    await user.type(await openFind(user), 'notify_support');
    await user.click(screen.getByRole('option', { name: 'notify_support' }));
    await waitFor(() => {
      expect(card(container, 'notify_support')).toHaveFocus();
    });
    // The test page has no size, so every card is out of view and the canvas must move.
    await waitFor(() => {
      expect(viewport?.style.transform).not.toBe(before);
    });
  });

  it('REQ-315: Find a step is a button beside the zoom that opens the search, and Escape on an empty search closes it', async () => {
    const user = userEvent.setup();
    await drawn();
    const zoom = screen.getByRole('toolbar', { name: 'Canvas' });
    const button = within(zoom).getByRole('button', { name: 'Find a step' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('combobox', { name: 'Find a step' })).not.toBeInTheDocument();
    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const find = screen.getByRole('combobox', { name: 'Find a step' });
    expect(find).toHaveFocus();
    await user.type(find, 'pay');
    // The first Escape clears the words and keeps the search open, with focus in it.
    await user.keyboard('{Escape}');
    expect(find).toHaveValue('');
    expect(find).toBeInTheDocument();
    expect(find).toHaveFocus();
    // The second closes it and returns to its button.
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('combobox', { name: 'Find a step' })).not.toBeInTheDocument();
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('REQ-315: the search closes when focus or a press goes elsewhere, and on Escape at its button', async () => {
    const user = userEvent.setup();
    const container = await drawn();
    const button = screen.getByRole('button', { name: 'Find a step' });
    const find = await openFind(user);
    const controlled = document.getElementById(button.getAttribute('aria-controls') ?? '');
    expect(controlled).toContainElement(find);
    await user.tab({ shift: true });
    expect(button).toHaveFocus();
    expect(find).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
    await openFind(user);
    // Focus going to a card closes it.
    act(() => {
      card(container, 'classify')?.focus();
    });
    expect(screen.queryByRole('combobox', { name: 'Find a step' })).not.toBeInTheDocument();
    await openFind(user);
    await user.click(document.body);
    expect(screen.queryByRole('combobox', { name: 'Find a step' })).not.toBeInTheDocument();
    expect(button).not.toHaveAttribute('aria-controls');
  });

  it('REQ-326: the view-only canvas has no search and draws every card, however many', () => {
    const base = workflowFor(WF).definition;
    const nodes = Array.from({ length: 100 }, (_, i) => ({
      id: `s${String(i + 1)}`,
      type: 'notify',
      params: { channel: 'log', message: 'hi' },
      next: i < 99 ? `s${String(i + 2)}` : null,
    }));
    const definition: typeof base = { ...base, entry: 's1', nodes };
    const { container } = render(<Canvas graph={buildGraph(definition)} label="Workflow graph" />);
    expect(screen.queryByRole('combobox', { name: 'Find a step' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Find a step' })).not.toBeInTheDocument();
    // The trigger and End cards make two more.
    expect(container.querySelectorAll('.react-flow__node')).toHaveLength(102);
  });
});
