// @vitest-environment jsdom
import '../support/dom.js';
import '../support/react-flow.js';
import '../support/builder-chunk.js';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Workflow, WorkflowDefinition, type CatalogNode } from '@relay/contract';
import { compileUndoHandler } from '@relay/contract/undo-handler';
import { apiError, json, type Recorded, type Responder } from '../support/fake-api.js';
import { workflowFor } from '../support/fixtures.js';
import { renderSignedIn } from '../support/render.js';

const WF = 'wf_support_triage';
const HANDLER = `${WF}_undo`;
const workflow = workflowFor(WF);

function entry(
  type: string,
  properties: Record<string, unknown>,
  sideEffect: boolean,
  requiresApproval = false,
): CatalogNode {
  return {
    type,
    source: 'pack',
    description: null,
    side_effect: sideEffect,
    requires_approval: requiresApproval,
    branches: [],
    params_schema: { type: 'object', properties, required: [], additionalProperties: false },
    templatable: [],
    output_schema: null,
    output_schema_param: null,
    ui: { name: type, description: `${type}.`, icon: 'box', category: 'app', fields: {} },
  };
}
const CATALOG = {
  nodes: [
    entry('order_action', { action: { type: 'string' }, order_id: { type: 'string' } }, true),
    entry('approval', { message: { type: 'string' } }, false),
    entry('notify', { message: { type: 'string' } }, true),
    entry('payment_hold', { order_id: { type: 'string' } }, true, true),
  ],
  triggers: [],
};

const flags = (routing: boolean): Response =>
  json(200, {
    profile: 'production',
    flags: [
      {
        name: 'RELAY_FAILURE_ROUTING',
        value: routing,
        source: 'env',
        graded: 'forced_off',
        description: 'routing',
      },
    ],
  });

const bodyOf = (call: Recorded | undefined): WorkflowDefinition => {
  if (call?.body == null) throw new Error('no body');
  return WorkflowDefinition.parse(JSON.parse(call.body));
};

const callTo = (calls: readonly Recorded[], method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path);

const asWorkflow = (definition: WorkflowDefinition, status: Workflow['status']): Workflow =>
  Workflow.parse({ ...workflow, id: definition.id, status, definition });

async function openRefund(routes: Record<string, Responder>, source: Workflow = workflow) {
  const view = renderSignedIn({
    hash: `#/workflows/${WF}/builder`,
    routes: {
      'GET /ops/flags': () => flags(true),
      [`GET /workflows/${WF}`]: () => json(200, source),
      'GET /catalog': () => json(200, CATALOG),
      'POST /workflows/validate': () =>
        json(200, { valid: true, errors: [], warnings: [], lint: [] }),
      ...routes,
    },
  });
  const user = userEvent.setup();
  const canvas = await screen.findByRole('group', { name: 'Builder canvas' });
  await within(canvas).findByText('refund_gate');
  const card = canvas.querySelector('[data-id="issue_refund"]');
  if (!(card instanceof HTMLElement)) throw new Error('no card');
  card.focus();
  await user.keyboard('{Enter}');
  const section = await screen.findByRole('region', { name: 'Undo with' });
  return { ...view, user, section };
}

describe('builder Undo with (REQ-583 part two)', () => {
  it('REQ-583: adding an undo saves and publishes the handler first, then the workflow routed to it', async () => {
    // The handler as the server keeps it, so the builder reads back what it wrote.
    let kept: Workflow | null = null;
    const { user, section, calls } = await openRefund({
      [`GET /workflows/${HANDLER}`]: () =>
        kept === null ? apiError(404, 'not_found', 'no workflow') : json(200, kept),
      'POST /workflows': (call) => {
        kept = asWorkflow(bodyOf(call), 'draft');
        return json(201, kept);
      },
      [`POST /workflows/${HANDLER}/publish`]: () => {
        if (kept === null) return apiError(404, 'not_found', 'no workflow');
        kept = { ...kept, status: 'published' };
        return json(200, kept);
      },
      [`PUT /workflows/${WF}`]: (call) => json(200, asWorkflow(bodyOf(call), 'draft')),
      [`POST /workflows/${WF}/publish`]: () => json(200, workflow),
    });
    await within(section).findByText(/this step can be reversed, newest first/);
    await user.selectOptions(
      within(section).getByRole('combobox', { name: 'Step that undoes this' }),
      'order_action',
    );
    await user.click(within(section).getByRole('button', { name: 'Add undo' }));
    expect(within(section).getByText('Undone with: order_action')).toBeVisible();
    await user.type(within(section).getByRole('textbox', { name: /action/i }), 'cancel_refund');
    await user.click(
      within(section).getByRole('checkbox', { name: 'Ask a person before undoing' }),
    );
    await user.click(screen.getByRole('button', { name: 'Publish…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Publish workflow' });
    expect(within(dialog).getByText(new RegExp(`undo handler ${HANDLER} first`))).toBeVisible();
    const send = within(dialog).getByRole('button', { name: 'Publish' });
    // Publish waits for the check of this edit.
    await waitFor(() => {
      expect(send).toBeEnabled();
    });
    await user.click(send);
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    const writes = calls.filter((c) => c.method !== 'GET' && c.path !== '/workflows/validate');
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /workflows',
      `POST /workflows/${HANDLER}/publish`,
      `PUT /workflows/${WF}`,
      `POST /workflows/${WF}/publish`,
    ]);
    const handler = bodyOf(writes[0]);
    expect(handler.id).toBe(HANDLER);
    expect(handler.trigger.type).toBe('on_failure');
    const undo = handler.nodes.find((n) => n.id === 'undo_issue_refund');
    expect(undo?.params).toMatchObject({ action: 'cancel_refund' });
    expect(handler.nodes.map((n) => n.id)).toContain('undo_approve_issue_refund');
    expect(bodyOf(writes[2]).on_failure).toEqual({ workflow_id: HANDLER });
    // The published undo stays in the panel, and nothing is left to publish.
    expect(await within(section).findByText('Undone with: order_action')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Publish…' }));
    const again = await screen.findByRole('alertdialog', { name: 'Publish workflow' });
    expect(within(again).getByText('No changes since the saved definition.')).toBeVisible();
    expect(within(again).queryByText(/undo handler/)).toBeNull();
  });

  it('REQ-583: undos saved in the handler read back into the step, and removing the last one drops the routing', async () => {
    const compiled = compileUndoHandler(
      workflow.definition,
      { issue_refund: { type: 'order_action', params: { action: 'cancel_refund' } } },
      { id: HANDLER, requiresApproval: () => false },
    );
    if (!compiled.ok) throw new Error('compile failed');
    const handler = WorkflowDefinition.parse(compiled.definition);
    const routed = asWorkflow(
      { ...workflow.definition, on_failure: { workflow_id: HANDLER } },
      'published',
    );
    const { user, section, calls } = await openRefund(
      {
        [`GET /workflows/${HANDLER}`]: () => json(200, asWorkflow(handler, 'published')),
        [`PUT /workflows/${WF}`]: (call) => json(200, asWorkflow(bodyOf(call), 'draft')),
        [`POST /workflows/${WF}/publish`]: () => json(200, workflow),
      },
      routed,
    );
    expect(await within(section).findByText('Undone with: order_action')).toBeVisible();
    expect(within(section).getByRole('textbox', { name: /action/i })).toHaveValue('cancel_refund');
    await user.click(within(section).getByRole('button', { name: 'Remove undo' }));
    await user.click(screen.getByRole('button', { name: 'Publish…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Publish workflow' });
    const send = within(dialog).getByRole('button', { name: 'Publish' });
    // Publish waits for the check of this edit.
    await waitFor(() => {
      expect(send).toBeEnabled();
    });
    await user.click(send);
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    const writes = calls.filter((c) => c.method !== 'GET' && c.path !== '/workflows/validate');
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual([
      `PUT /workflows/${WF}`,
      `POST /workflows/${WF}/publish`,
    ]);
    expect(bodyOf(writes[0]).on_failure).toBeUndefined();
  });

  it('REQ-583: a retry after the handler publish failed publishes it without creating it again', async () => {
    let handlerPublishes = 0;
    const { user, section, calls } = await openRefund({
      [`GET /workflows/${HANDLER}`]: () => apiError(404, 'not_found', 'no workflow'),
      'POST /workflows': (call) => json(201, asWorkflow(bodyOf(call), 'draft')),
      [`POST /workflows/${HANDLER}/publish`]: () => {
        handlerPublishes += 1;
        return handlerPublishes === 1
          ? apiError(503, 'unavailable', 'Try again.')
          : json(200, { ...workflow, id: HANDLER });
      },
      [`PUT /workflows/${WF}`]: (call) => json(200, asWorkflow(bodyOf(call), 'draft')),
      [`POST /workflows/${WF}/publish`]: () => json(200, workflow),
    });
    await within(section).findByText(/this step can be reversed, newest first/);
    await user.selectOptions(
      within(section).getByRole('combobox', { name: 'Step that undoes this' }),
      'order_action',
    );
    await user.click(within(section).getByRole('button', { name: 'Add undo' }));
    await user.click(screen.getByRole('button', { name: 'Publish…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Publish workflow' });
    const send = within(dialog).getByRole('button', { name: 'Publish' });
    await waitFor(() => {
      expect(send).toBeEnabled();
    });
    await user.click(send);
    await waitFor(() => {
      expect(handlerPublishes).toBe(1);
    });
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Publish' })).toBeEnabled();
    });
    await user.click(within(dialog).getByRole('button', { name: 'Publish' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    const writes = calls.filter((c) => c.method !== 'GET' && c.path !== '/workflows/validate');
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /workflows',
      `POST /workflows/${HANDLER}/publish`,
      `POST /workflows/${HANDLER}/publish`,
      `PUT /workflows/${WF}`,
      `POST /workflows/${WF}/publish`,
    ]);
  });

  it('REQ-583: the handler update and publish each carry the revision they were read at', async () => {
    const compiled = compileUndoHandler(
      workflow.definition,
      { issue_refund: { type: 'order_action', params: { action: 'old_undo' } } },
      { id: HANDLER, requiresApproval: () => false },
    );
    if (!compiled.ok) throw new Error('compile failed');
    const read = {
      ...asWorkflow(WorkflowDefinition.parse(compiled.definition), 'published'),
      updated_at: '2026-12-01T10:00:00.000Z',
    };
    const { user, section, calls } = await openRefund({
      [`GET /workflows/${HANDLER}`]: () => json(200, read),
      [`GET /workflows/${HANDLER}/versions`]: () =>
        json(200, {
          workflow_id: HANDLER,
          published_version: 1,
          draft_changed: false,
          versions: [],
          next_before: null,
        }),
      [`PUT /workflows/${HANDLER}`]: (call) =>
        json(200, {
          ...asWorkflow(bodyOf(call), 'draft'),
          updated_at: '2026-12-01T10:05:00.000Z',
        }),
      [`POST /workflows/${HANDLER}/publish`]: () => json(200, read),
      [`PUT /workflows/${WF}`]: (call) => json(200, asWorkflow(bodyOf(call), 'draft')),
      [`POST /workflows/${WF}/publish`]: () => json(200, workflow),
    });
    await within(section).findByText(/this step can be reversed, newest first/);
    await user.selectOptions(
      within(section).getByRole('combobox', { name: 'Step that undoes this' }),
      'order_action',
    );
    await user.click(within(section).getByRole('button', { name: 'Add undo' }));
    await user.type(within(section).getByRole('textbox', { name: /action/i }), 'cancel_refund');
    await user.click(screen.getByRole('button', { name: 'Publish…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Publish workflow' });
    const send = within(dialog).getByRole('button', { name: 'Publish' });
    await waitFor(() => {
      expect(send).toBeEnabled();
    });
    await user.click(send);
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    const put = callTo(calls, 'PUT', `/workflows/${HANDLER}`);
    const publish = callTo(calls, 'POST', `/workflows/${HANDLER}/publish`);
    expect(put[0]?.headers.get('if-match')).toBe('"2026-12-01T10:00:00.000Z"');
    expect(publish[0]?.headers.get('if-match')).toBe('"2026-12-01T10:05:00.000Z"');
  });

  it('REQ-583: a live-edited handler draft that never published is published with the source', async () => {
    const compiled = compileUndoHandler(
      workflow.definition,
      { issue_refund: { type: 'order_action', params: { action: 'cancel_refund' } } },
      { id: HANDLER, requiresApproval: () => false },
    );
    if (!compiled.ok) throw new Error('compile failed');
    const routed = asWorkflow(
      { ...workflow.definition, on_failure: { workflow_id: HANDLER } },
      'published',
    );
    const { user, section, calls } = await openRefund(
      {
        // Live edit keeps the status published while the stored definition is a newer draft.
        [`GET /workflows/${HANDLER}`]: () =>
          json(200, asWorkflow(WorkflowDefinition.parse(compiled.definition), 'published')),
        [`GET /workflows/${HANDLER}/versions`]: () =>
          json(200, {
            workflow_id: HANDLER,
            published_version: 1,
            draft_changed: true,
            versions: [],
            next_before: null,
          }),
        [`POST /workflows/${HANDLER}/publish`]: () => json(200, workflow),
        [`POST /workflows/${WF}/publish`]: () => json(200, routed),
      },
      routed,
    );
    expect(await within(section).findByText('Undone with: order_action')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Publish…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Publish workflow' });
    expect(
      await within(dialog).findByText(new RegExp(`undo handler ${HANDLER} first`)),
    ).toBeVisible();
    const send = within(dialog).getByRole('button', { name: 'Publish' });
    await waitFor(() => {
      expect(send).toBeEnabled();
    });
    await user.click(send);
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    const writes = calls.filter((c) => c.method !== 'GET' && c.path !== '/workflows/validate');
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual([
      `POST /workflows/${HANDLER}/publish`,
      `POST /workflows/${WF}/publish`,
    ]);
  });

  it('REQ-583: reopening Publish publishes a handler that went back to draft since the last try', async () => {
    let kept: Workflow | null = null;
    let sourceSaves = 0;
    const { user, section, calls } = await openRefund({
      [`GET /workflows/${HANDLER}`]: () =>
        kept === null ? apiError(404, 'not_found', 'no workflow') : json(200, kept),
      'POST /workflows': (call) => {
        kept = asWorkflow(bodyOf(call), 'draft');
        return json(201, kept);
      },
      // Another console saves the same handler straight after, so it reads back as a draft.
      [`POST /workflows/${HANDLER}/publish`]: () =>
        kept === null ? apiError(404, 'not_found', 'no workflow') : json(200, kept),
      [`PUT /workflows/${WF}`]: (call) => {
        sourceSaves += 1;
        return sourceSaves === 1
          ? apiError(503, 'unavailable', 'Try again.')
          : json(200, asWorkflow(bodyOf(call), 'draft'));
      },
      [`POST /workflows/${WF}/publish`]: () => json(200, workflow),
    });
    await within(section).findByText(/this step can be reversed, newest first/);
    await user.selectOptions(
      within(section).getByRole('combobox', { name: 'Step that undoes this' }),
      'order_action',
    );
    await user.click(within(section).getByRole('button', { name: 'Add undo' }));
    await user.click(screen.getByRole('button', { name: 'Publish…' }));
    let dialog = await screen.findByRole('alertdialog', { name: 'Publish workflow' });
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Publish' })).toBeEnabled();
    });
    await user.click(within(dialog).getByRole('button', { name: 'Publish' }));
    await waitFor(() => {
      expect(sourceSaves).toBe(1);
    });
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
    });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    await user.click(screen.getByRole('button', { name: 'Publish…' }));
    dialog = await screen.findByRole('alertdialog', { name: 'Publish workflow' });
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Publish' })).toBeEnabled();
    });
    await user.click(within(dialog).getByRole('button', { name: 'Publish' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    const writes = calls.filter((c) => c.method !== 'GET' && c.path !== '/workflows/validate');
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /workflows',
      `POST /workflows/${HANDLER}/publish`,
      `PUT /workflows/${WF}`,
      `POST /workflows/${HANDLER}/publish`,
      `PUT /workflows/${WF}`,
      `POST /workflows/${WF}/publish`,
    ]);
  });

  it('REQ-583: a retry in the same dialog publishes a handler that went back to draft since its last write', async () => {
    // Held in an object, so reads after the clicks below aren't narrowed to the null it starts as.
    const server: { kept: Workflow | null } = { kept: null };
    let sourceSaves = 0;
    const at = (n: number) => `2026-12-16T10:00:0${String(n)}.000Z`;
    const { user, section, calls, queryClient } = await openRefund({
      [`GET /workflows/${HANDLER}`]: () =>
        server.kept === null ? apiError(404, 'not_found', 'no workflow') : json(200, server.kept),
      'POST /workflows': (call) => {
        server.kept = { ...asWorkflow(bodyOf(call), 'draft'), updated_at: at(1) };
        return json(201, server.kept);
      },
      [`POST /workflows/${HANDLER}/publish`]: () => {
        if (server.kept === null) return apiError(404, 'not_found', 'no workflow');
        server.kept = {
          ...server.kept,
          status: 'published',
          updated_at: at(server.kept.updated_at === at(1) ? 2 : 4),
        };
        return json(200, server.kept);
      },
      [`PUT /workflows/${WF}`]: (call) => {
        sourceSaves += 1;
        return sourceSaves === 1
          ? apiError(503, 'unavailable', 'Try again.')
          : json(200, asWorkflow(bodyOf(call), 'draft'));
      },
      [`POST /workflows/${WF}/publish`]: () => json(200, workflow),
    });
    await within(section).findByText(/this step can be reversed, newest first/);
    await user.selectOptions(
      within(section).getByRole('combobox', { name: 'Step that undoes this' }),
      'order_action',
    );
    await user.click(within(section).getByRole('button', { name: 'Add undo' }));
    await user.click(screen.getByRole('button', { name: 'Publish…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Publish workflow' });
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Publish' })).toBeEnabled();
    });
    await user.click(within(dialog).getByRole('button', { name: 'Publish' }));
    await waitFor(() => {
      expect(sourceSaves).toBe(1);
    });
    // Another console takes the handler back to draft, and the builder reads it again.
    if (server.kept === null) throw new Error('no handler');
    server.kept = { ...server.kept, status: 'draft', updated_at: at(3) };
    await queryClient.invalidateQueries({ queryKey: ['undo-handler', HANDLER] });
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Publish' })).toBeEnabled();
    });
    await user.click(within(dialog).getByRole('button', { name: 'Publish' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    const writes = calls.filter((c) => c.method !== 'GET' && c.path !== '/workflows/validate');
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /workflows',
      `POST /workflows/${HANDLER}/publish`,
      `PUT /workflows/${WF}`,
      `POST /workflows/${HANDLER}/publish`,
      `PUT /workflows/${WF}`,
      `POST /workflows/${WF}/publish`,
    ]);
  });

  it('REQ-583: an undo whose type always asks first keeps its approval on', async () => {
    const { user, section } = await openRefund({
      [`GET /workflows/${HANDLER}`]: () => apiError(404, 'not_found', 'no workflow'),
    });
    await within(section).findByText(/this step can be reversed, newest first/);
    await user.selectOptions(
      within(section).getByRole('combobox', { name: 'Step that undoes this' }),
      'payment_hold',
    );
    await user.click(within(section).getByRole('button', { name: 'Add undo' }));
    const ask = within(section).getByRole('checkbox', { name: 'Ask a person before undoing' });
    expect(ask).toBeChecked();
    expect(ask).toBeDisabled();
    expect(within(section).getByText(/always asks a person first/)).toBeVisible();
  });

  it('REQ-583: an undo the handler can’t hold blocks publish with its reason', async () => {
    const { user, section } = await openRefund({
      [`GET /workflows/${HANDLER}`]: () => apiError(404, 'not_found', 'no workflow'),
    });
    await within(section).findByText(/this step can be reversed, newest first/);
    await user.selectOptions(
      within(section).getByRole('combobox', { name: 'Step that undoes this' }),
      'order_action',
    );
    await user.click(within(section).getByRole('button', { name: 'Add undo' }));
    await user.click(
      within(section).getByRole('checkbox', { name: 'Ask a person before undoing' }),
    );
    await user.clear(within(section).getByRole('textbox', { name: 'What the person is asked' }));
    await user.click(screen.getByRole('button', { name: 'Publish…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Publish workflow' });
    expect(
      within(dialog).getByText(
        'The undo of issue_refund can’t be saved: its approval needs a message for the person asked.',
      ),
    ).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Publish' })).toBeDisabled();
  });

  it('REQ-583: a workflow already routed to another handler is not offered undos', async () => {
    const routed = asWorkflow(
      { ...workflow.definition, on_failure: { workflow_id: 'wf_failure_alert' } },
      'published',
    );
    const { section } = await openRefund({}, routed);
    expect(await within(section).findByText(/already go to wf_failure_alert/)).toBeVisible();
    expect(within(section).queryByRole('button', { name: 'Add undo' })).toBeNull();
  });

  // A source whose step id is its type's, so a new step of that type gets the same id.
  const sameIds: WorkflowDefinition = {
    ...workflow.definition,
    nodes: workflow.definition.nodes.map((n) =>
      n.id === 'issue_refund'
        ? { ...n, next: 'notify' }
        : n.id === 'notify_customer'
          ? { ...n, id: 'notify' }
          : n,
    ),
  };

  async function replaceNotify(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
    const canvas = screen.getByRole('group', { name: 'Builder canvas' });
    await user.click(screen.getByRole('button', { name: 'Delete step' }));
    await waitFor(() => {
      expect(canvas.querySelector('[data-id="notify"]')).toBeNull();
    });
    await user.click(within(canvas).getByRole('button', { name: 'Add a step: classify to route' }));
    const palette = await screen.findByRole('alertdialog', { name: 'Add a step' });
    await user.click(within(palette).getByRole('radio', { name: /^notify/ }));
    await user.click(within(palette).getByRole('button', { name: 'Add step' }));
    await screen.findByRole('heading', { name: 'Step notify' });
    return screen.getByRole('region', { name: 'Undo with' });
  }

  async function selectNotify(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
    const canvas = screen.getByRole('group', { name: 'Builder canvas' });
    const card = await waitFor(() => {
      const found = canvas.querySelector('[data-id="notify"]');
      if (!(found instanceof HTMLElement)) throw new Error('no notify card');
      return found;
    });
    card.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('heading', { name: 'Step notify' });
    return screen.getByRole('region', { name: 'Undo with' });
  }

  it('REQ-583: a deleted step’s undo never passes to a new step given its id, and Undo brings it back', async () => {
    const { user } = await openRefund(
      { [`GET /workflows/${HANDLER}`]: () => apiError(404, 'not_found', 'no workflow') },
      asWorkflow(sameIds, 'published'),
    );
    const first = await selectNotify(user);
    await within(first).findByText(/this step can be reversed, newest first/);
    await user.selectOptions(
      within(first).getByRole('combobox', { name: 'Step that undoes this' }),
      'order_action',
    );
    await user.click(within(first).getByRole('button', { name: 'Add undo' }));
    expect(within(first).getByText('Undone with: order_action')).toBeVisible();
    const fresh = await replaceNotify(user);
    await within(fresh).findByText(/this step can be reversed, newest first/);
    expect(within(fresh).queryByText('Undone with: order_action')).toBeNull();
    // Undo the add, then the delete: the step that had the undo is back with it.
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    const back = await selectNotify(user);
    expect(await within(back).findByText('Undone with: order_action')).toBeVisible();
  });

  it('REQ-583: a saved undo stays with its deleted step, not a new step given its id', async () => {
    const compiled = compileUndoHandler(
      sameIds,
      { notify: { type: 'order_action', params: { action: 'cancel_refund' } } },
      { id: HANDLER, requiresApproval: () => false },
    );
    if (!compiled.ok) throw new Error('compile failed');
    const handler = WorkflowDefinition.parse(compiled.definition);
    const { user } = await openRefund(
      { [`GET /workflows/${HANDLER}`]: () => json(200, asWorkflow(handler, 'published')) },
      asWorkflow({ ...sameIds, on_failure: { workflow_id: HANDLER } }, 'published'),
    );
    const first = await selectNotify(user);
    expect(await within(first).findByText('Undone with: order_action')).toBeVisible();
    const fresh = await replaceNotify(user);
    await within(fresh).findByText(/this step can be reversed, newest first/);
    expect(within(fresh).queryByText('Undone with: order_action')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    const back = await selectNotify(user);
    expect(await within(back).findByText('Undone with: order_action')).toBeVisible();
  });

  it('REQ-583: a handler changed by hand is left alone', async () => {
    const edited: WorkflowDefinition = {
      id: HANDLER,
      name: 'Hand made',
      trigger: { type: 'on_failure' },
      entry: 'tell',
      limits: { max_steps: 5 },
      nodes: [{ id: 'tell', type: 'notify', params: { message: 'failed' }, next: null }],
    };
    const routed = asWorkflow(
      { ...workflow.definition, on_failure: { workflow_id: HANDLER } },
      'published',
    );
    const { section } = await openRefund(
      { [`GET /workflows/${HANDLER}`]: () => json(200, asWorkflow(edited, 'published')) },
      routed,
    );
    expect(await within(section).findByText(/was changed outside the builder/)).toBeVisible();
    expect(within(section).queryByRole('button', { name: 'Add undo' })).toBeNull();
  });
});
