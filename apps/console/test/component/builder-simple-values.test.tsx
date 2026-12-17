// @vitest-environment jsdom
import '../support/dom.js';
import '../support/react-flow.js';
import '../support/builder-chunk.js';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { CatalogNode } from '@relay/contract';
import { axeViolations } from '../support/axe.js';
import { json } from '../support/fake-api.js';
import { workflowFor } from '../support/fixtures.js';
import { renderSignedIn } from '../support/render.js';

const WF = 'wf_expense_approval';

function entry(
  type: string,
  props: Record<string, { type: string }>,
  labels: Record<string, { label: string; widget?: 'textarea' }>,
): CatalogNode {
  return {
    type,
    source: 'pack',
    description: null,
    side_effect: false,
    requires_approval: false,
    branches: [],
    params_schema: { type: 'object', properties: props, additionalProperties: false },
    templatable: Object.keys(props).filter((k) => k !== 'op'),
    output_schema: null,
    output_schema_param: null,
    ui: { name: type, description: `${type}.`, icon: 'box', category: 'app', fields: labels },
  };
}

const NODES: CatalogNode[] = [
  entry(
    'condition',
    { left: { type: 'string' }, op: { type: 'string' }, right: { type: 'string' } },
    { left: { label: 'Value' }, op: { label: 'Comparison' }, right: { label: 'Compare with' } },
  ),
  entry(
    'approval',
    { message: { type: 'string' } },
    {
      message: { label: 'Message to the approver', widget: 'textarea' },
    },
  ),
];

afterEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.view;
});

async function openStep(view: 'simple' | 'developer', name: RegExp) {
  window.localStorage.setItem('relay.appearance.view', view);
  renderSignedIn({
    hash: `#/workflows/${WF}/builder`,
    routes: {
      [`GET /workflows/${WF}`]: () => json(200, workflowFor(WF)),
      'GET /catalog': () => json(200, { nodes: NODES, triggers: [] }),
    },
  });
  const steps = await screen.findByRole('region', { name: /^Steps/ });
  await within(steps).findAllByRole('button', { name });
  const row = within(steps)
    .getAllByRole('button', { name })
    .find((b) => b.hasAttribute('data-step-row'));
  if (row === undefined) throw new Error('no row');
  const user = userEvent.setup();
  await user.click(row);
  const form = await screen.findByRole('region', { name: /^Settings/ });
  await within(form).findAllByRole('button', { name: /^Insert data into|^Change the data in/ });
  return { form, user };
}

describe('template values in the Simple view (REQ-359)', () => {
  it('REQ-359: a field that only reads data shows that data in words, not the template', async () => {
    const { form } = await openStep('simple', /Is large/);
    const value = within(form).getByRole('status', { name: 'Value' });
    expect(value).toHaveTextContent('Input › Amount usd');
    expect(form).not.toHaveTextContent('{{trigger.body.amount_usd}}');
    expect(within(form).queryByRole('textbox', { name: 'Value' })).toBeNull();
    expect(await axeViolations(form)).toEqual([]);
  });

  it('REQ-359: Type a value opens the template text to edit, focused', async () => {
    const { form, user } = await openStep('simple', /Is large/);
    await user.click(within(form).getByRole('button', { name: 'Type a value for Value' }));
    const box = within(form).getByRole('textbox', { name: 'Value' });
    expect(box).toHaveValue('{{trigger.body.amount_usd}}');
    await waitFor(() => {
      expect(box).toHaveFocus();
    });
  });

  it('REQ-359: Change the data replaces the whole value through the picker', async () => {
    const { form, user } = await openStep('simple', /Is large/);
    await user.click(within(form).getByRole('button', { name: 'Change the data in Value…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Insert data into Value' });
    const input = within(dialog).getAllByRole('group')[0];
    if (input === undefined) throw new Error('no Input group');
    await user.click(within(input).getByRole('radio', { name: /^Everything/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Insert' }));
    // The pick takes the whole value's place, so the field still only reads data.
    await waitFor(() => {
      expect(within(form).getByRole('status', { name: 'Value' })).toHaveTextContent(
        'Input › Everything',
      );
    });
  });

  it('REQ-359: a pick that keeps the field as data puts focus back on Change the data', async () => {
    const { form, user } = await openStep('simple', /Is large/);
    const change = within(form).getByRole('button', { name: 'Change the data in Value…' });
    await user.click(change);
    const dialog = await screen.findByRole('alertdialog', { name: 'Insert data into Value' });
    const input = within(dialog).getAllByRole('group')[0];
    if (input === undefined) throw new Error('no Input group');
    await user.click(within(input).getByRole('radio', { name: /^Everything/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Insert' }));
    await waitFor(() => {
      expect(within(form).getByRole('button', { name: 'Change the data in Value…' })).toHaveFocus();
    });
  });

  it('REQ-359: Insert data into an empty field puts focus on Change the data once it reads only data', async () => {
    const { form, user } = await openStep('simple', /Is large/);
    await user.clear(within(form).getByRole('textbox', { name: 'Compare with' }));
    await user.click(within(form).getByRole('button', { name: 'Insert data into Compare with…' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Insert data into Compare with',
    });
    const input = within(dialog).getAllByRole('group')[0];
    if (input === undefined) throw new Error('no Input group');
    await user.click(within(input).getByRole('radio', { name: /^Everything/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Insert' }));
    await waitFor(() => {
      expect(
        within(form).getByRole('button', { name: 'Change the data in Compare with…' }),
      ).toHaveFocus();
    });
  });

  it('REQ-359: text mixed with data stays an editable field with its chips', async () => {
    const { form } = await openStep('simple', /Finance gate/);
    const message = within(form).getByRole('textbox', { name: 'Message to the approver' });
    expect(message).toHaveValue(
      'Expense of ${{trigger.body.amount_usd}} from {{trigger.body.employee_email}}: {{trigger.body.description}}',
    );
  });

  it('REQ-359: the Developer view keeps the template text in the field', async () => {
    const { form } = await openStep('developer', /is_large/);
    expect(within(form).getByRole('textbox', { name: 'Value' })).toHaveValue(
      '{{trigger.body.amount_usd}}',
    );
  });
});
