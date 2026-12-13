// @vitest-environment jsdom
import '../support/dom.js';
import '../support/react-flow.js';
import '../support/builder-chunk.js';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { json } from '../support/fake-api.js';
import { workflowFor } from '../support/fixtures.js';
import { renderSignedIn } from '../support/render.js';

const WF = 'wf_expense_approval';

afterEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.view;
});

async function openBuilder(view: 'simple' | 'developer') {
  window.localStorage.setItem('relay.appearance.view', view);
  renderSignedIn({
    hash: `#/workflows/${WF}/builder`,
    routes: {
      [`GET /workflows/${WF}`]: () => json(200, workflowFor(WF)),
      'GET /catalog': () => json(200, { nodes: [], triggers: [] }),
    },
  });
  const canvas = await screen.findByRole('group', { name: 'Builder canvas' });
  const steps = await screen.findByRole('region', { name: /^Steps/ });
  return { canvas, steps, user: userEvent.setup() };
}

// The row's own button, not its "Add step on Yes" and the like.
const stepRow = (steps: HTMLElement, name: RegExp): HTMLElement => {
  const row = within(steps)
    .getAllByRole('button', { name })
    .find((b) => b.hasAttribute('data-step-row'));
  if (row === undefined) throw new Error(`no Steps row named ${String(name)}`);
  return row;
};

describe('builder step names in the Simple view (REQ-359)', () => {
  it('REQ-359: cards and Steps rows read plain names, not ids', async () => {
    const { canvas, steps } = await openBuilder('simple');
    await within(canvas).findByText('Is large');
    expect(within(canvas).getByText('Finance gate')).toBeInTheDocument();
    expect(within(canvas).queryByText('is_large')).not.toBeInTheDocument();
    expect(within(canvas).queryByText(/finance_gate/)).not.toBeInTheDocument();
    const row = stepRow(steps, /Is large/);
    expect(row).not.toHaveTextContent('is_large');
  });

  it('REQ-359: summaries name data fields and the steps they lead to in words', async () => {
    const { steps } = await openBuilder('simple');
    await within(steps).findAllByRole('button', { name: /Is large/ });
    const row = stepRow(steps, /Is large/);
    expect(row).toHaveAccessibleDescription(
      "Checks whether the input's Amount USD is more than 100. Yes: Finance gate, No: Auto ok.",
    );
    const story = screen.getByRole('region', { name: 'In plain words' });
    expect(story).toHaveTextContent("Is large Checks whether the input's Amount USD");
    expect(story).not.toHaveTextContent('is_large');
  });

  it('REQ-359: the selected step heading uses the plain name, and the form still shows the id', async () => {
    const { steps, user } = await openBuilder('simple');
    await within(steps).findAllByRole('button', { name: /Is large/ });
    await user.click(stepRow(steps, /Is large/));
    expect(await screen.findByRole('heading', { name: 'Step Is large' })).toBeInTheDocument();
    // Templates still use the id, so the Name field's help keeps it for people who type them.
    expect(screen.getByText(/Templates keep using the ID/)).toHaveTextContent('is_large');
  });

  it('REQ-359: the Developer view keeps ids and raw field keys', async () => {
    const { canvas, steps } = await openBuilder('developer');
    await within(canvas).findByText('is_large');
    const row = stepRow(steps, /is_large/);
    expect(row).toHaveAccessibleDescription(
      "Checks whether the input's amount_usd is more than 100. Yes: finance_gate, No: auto_ok.",
    );
  });
});
