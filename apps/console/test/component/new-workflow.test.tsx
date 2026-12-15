// @vitest-environment jsdom
import '../support/dom.js';
import '../support/react-flow.js';
import '../support/builder-chunk.js';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RedactedDefinition,
  WorkflowDefinition,
  type TemplateSummary,
  type ValidateResponse,
  type Workflow,
} from '@relay/contract';
import { axeViolations } from '../support/axe.js';
import { apiError, json, type Recorded, type Responder } from '../support/fake-api.js';
import { pageHeading, renderConsole, renderSignedIn } from '../support/render.js';

// REQ-519: one place to start a workflow: a showcase template, a description, or blank.

const flag = (name: string, value: boolean) => ({
  name,
  value,
  source: 'env',
  graded: 'forced_off',
  description: name,
});
// OpenAPI import follows templates unless a test sets it apart.
const flags = (
  profile: string,
  compiler: boolean,
  templates: boolean,
  imports = templates,
): Response =>
  json(200, {
    profile,
    flags: [
      flag('NL_COMPILER_ENABLED', compiler),
      flag('RELAY_TEMPLATES', templates),
      flag('RELAY_OPENAPI_IMPORT', imports),
    ],
  });

const summary = (
  id: string,
  name: string,
  showcase: TemplateSummary['showcase'],
): TemplateSummary => ({
  id,
  name,
  description: `${name} description`,
  why: null,
  showcase,
  trigger_type: 'webhook',
  step_count: 2,
  step_types: ['approval', 'order_action'],
  fields: [],
  samples: [],
});
// Out of rank order on purpose, with a plain template in between.
const TEMPLATES = [
  summary('wf_incident_rollback', 'Incident to rollback', {
    rank: 3,
    story: 'Reverts after an approval.',
  }),
  summary('wf_expense', 'Expense approval', null),
  summary('wf_refund_once', 'Refund with no double charge', { rank: 1, story: 'Refunds once.' }),
  summary('wf_triage_guarded', 'Support triage with injection defence', {
    rank: 2,
    story: 'Holds an injected ticket.',
  }),
];
const CLEAN: ValidateResponse = { valid: true, errors: [], warnings: [], lint: [] };

function stored(call: Recorded): Workflow {
  const definition = RedactedDefinition.parse(JSON.parse(call.body ?? '{}'));
  return {
    id: definition.id,
    name: definition.name,
    description: null,
    status: 'draft',
    trigger_type: definition.trigger.type,
    created_at: '2026-12-08T08:00:00.000Z',
    updated_at: '2026-12-08T08:00:00.000Z',
    published_at: null,
    definition,
  };
}

// The page names a blank workflow from crypto.randomUUID; a fixed one lets the fake serve it back.
const UUID = '0b6e7c1a-2f4d-4c8e-9a1b-3d5f7e9c1b2a';
const BLANK = `wf_${UUID.replaceAll('-', '')}`;
beforeEach(() => {
  vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(UUID);
});
afterEach(() => {
  vi.restoreAllMocks();
});

function open(
  routes: Record<string, Responder> = {},
  options: { compiler?: boolean; templates?: boolean; imports?: boolean; profile?: string } = {},
) {
  const { compiler = true, templates = true, profile = 'production' } = options;
  const imports = options.imports ?? templates;
  let created: Workflow | null = null;
  const view = renderSignedIn({
    hash: '#/new',
    routes: {
      'GET /ops/flags': () => flags(profile, compiler, templates, imports),
      'GET /templates': () => json(200, { templates: TEMPLATES }),
      'POST /workflows': (call) => {
        created = stored(call);
        return json(201, created);
      },
      // The builder reads back what the page stored.
      [`GET /workflows/${BLANK}`]: () =>
        created === null ? apiError(404, 'not_found', 'Not found') : json(200, created),
      [`GET /workflows/${BLANK}/builder/draft`]: () =>
        json(200, { draft: null, commit_unpublishes: false }),
      'GET /catalog': () => json(200, { nodes: [], triggers: [] }),
      'POST /workflows/validate': () => json(200, CLEAN),
      ...routes,
    },
  });
  return { ...view, user: userEvent.setup() };
}

const section = (name: string) => screen.findByRole('region', { name });
const TITLE = 'How do you want to start?';
// The Blank workflow card is one button; its status and any error sit just under it.
const blankCard = async () => {
  const button = await screen.findByRole('button', { name: /^Blank workflow / });
  const holder = button.parentElement;
  if (holder === null) throw new Error('no blank card holder');
  return { button, holder };
};
const writes = (calls: readonly Recorded[]) =>
  calls.filter((c) => c.method !== 'GET' && c.path !== '/workflows/validate');

describe('new workflow start screen', () => {
  it('REQ-519: Workflows links the start screen, which reads as the app preview: describe on the left, template, blank and import on the right (D-3216)', async () => {
    const view = renderSignedIn({
      hash: '#/workflows',
      routes: {
        'GET /ops/flags': () => flags('production', true, true),
        'GET /workflows': () => json(200, { workflows: [], next_cursor: null }),
      },
    });
    const link = await screen.findByRole('link', { name: 'New workflow' });
    expect(link.getAttribute('href')).toBe('#/new');
    view.unmount();

    open();
    await pageHeading(TITLE);
    const page = screen.getByRole('region', { name: TITLE });
    expect(within(page).getByText('Build')).toHaveAttribute('data-eyebrow');
    const describe = await section('Describe it in English');
    expect(within(describe).getByText('drafts only')).toBeInTheDocument();
    const { button } = await blankCard();
    const template = screen.getByRole('link', { name: /^Start from a template / });
    const follows = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(describe, template) && follows(template, button)).toBe(true);
    expect(template.getAttribute('href')).toBe('#/templates');
    const imports = screen.getByRole('link', { name: /^Import an OpenAPI spec / });
    expect(follows(button, imports)).toBe(true);
    expect(imports.getAttribute('href')).toBe('#/integrations/import');
  });

  it('REQ-519: the template card links the gallery, and the page reads no template list (D-3216)', async () => {
    const { calls } = open();
    const template = await screen.findByRole('link', { name: /^Start from a template / });
    expect(template).toHaveAccessibleName(
      'Start from a template Tested flows: refunds, triage, incident rollback and more.',
    );
    expect(template.getAttribute('href')).toBe('#/templates');
    await blankCard();
    // Long enough for a read made on mount to have been sent.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls.some((c) => c.path === '/templates')).toBe(false);
    expect(screen.queryByRole('link', { name: 'Refund with no double charge' })).toBeNull();
  });

  it('REQ-519: with the compiler on, the describe card holds the description and Draft the steps (D-3216)', async () => {
    open();
    const describe = await section('Describe it in English');
    expect(
      await within(describe).findByRole('textbox', { name: 'What should the workflow do?' }),
    ).toBeInTheDocument();
    expect(within(describe).getByRole('button', { name: 'Draft the steps' })).toBeInTheDocument();
  });

  it('REQ-519: with templates, the compiler and imports off, each card keeps its frame, says so and links only Features, and blank still works', async () => {
    const { calls, user } = open({}, { compiler: false, templates: false, profile: 'graded' });
    const describe = await section('Describe it in English');
    expect(within(describe).getByText(/Drafting from a description is off here/)).toBeTruthy();
    expect(
      within(describe)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['#/settings/admin/features']);
    expect(within(describe).queryByRole('textbox')).toBeNull();
    expect(within(describe).getByText(/NL_COMPILER_ENABLED/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^Start from a template / })).toBeNull();
    expect(screen.queryByRole('link', { name: /^Import an OpenAPI spec / })).toBeNull();
    // Each off card is still its own framed region, naming its flag and linking only Features.
    for (const [name, words] of [
      [
        'Start from a template',
        /Templates are off here.*production profile with RELAY_TEMPLATES on/,
      ],
      [
        'Import an OpenAPI spec',
        /OpenAPI import is off here.*production profile with RELAY_OPENAPI_IMPORT on/,
      ],
    ] as const) {
      const card = await section(name);
      expect(card).toHaveTextContent(words);
      expect(
        within(card)
          .getAllByRole('link')
          .map((a) => a.getAttribute('href')),
      ).toEqual(['#/settings/admin/features']);
    }
    expect(calls.some((c) => c.path === '/templates')).toBe(false);
    expect(await axeViolations(document.body)).toEqual([]);

    await user.click((await blankCard()).button);
    await waitFor(() => {
      expect(window.location.hash).toBe(`#/workflows/${BLANK}/builder`);
    });
  });

  it('REQ-519: the template and import cards follow their own flags (D-3216)', async () => {
    const view = open({}, { templates: true, imports: false });
    expect(
      await screen.findByRole('link', { name: /^Start from a template / }),
    ).toBeInTheDocument();
    expect(await section('Import an OpenAPI spec')).toHaveTextContent(/OpenAPI import is off/);
    expect(screen.queryByRole('link', { name: /^Import an OpenAPI spec / })).toBeNull();
    view.unmount();

    open({}, { templates: false, imports: true });
    expect(
      await screen.findByRole('link', { name: /^Import an OpenAPI spec / }),
    ).toBeInTheDocument();
    expect(await section('Start from a template')).toHaveTextContent(/Templates are off/);
    expect(screen.queryByRole('link', { name: /^Start from a template / })).toBeNull();
  });

  it('REQ-519: a refusal in the describe panel is a subsection of it, its heading an h3 under the panel h2 (D-3216)', async () => {
    const { user } = open({
      'POST /workflows/compile': () =>
        json(200, {
          refusal: {
            reason: 'The catalog has no step that renders PDF invoices.',
            missing_capabilities: ['render PDF invoices'],
          },
        }),
    });
    const describe = await section('Describe it in English');
    await user.type(
      await within(describe).findByRole('textbox', { name: 'What should the workflow do?' }),
      'Refund each order with no double charge and a PDF invoice',
    );
    await user.click(within(describe).getByRole('button', { name: 'Draft the steps' }));
    const card = await within(describe).findByRole('region', {
      name: "Relay can't build this one",
    });
    const heading = within(card).getByRole('heading', { level: 3 });
    await waitFor(() => {
      expect(heading).toHaveFocus();
    });
    await within(card).findByRole('heading', { level: 4, name: 'Templates that come close' });
  });

  it('REQ-519: Blank workflow stores one unpublished workflow with no steps and opens its builder', async () => {
    const { calls, user } = open();
    const { button } = await blankCard();
    await user.dblClick(button);
    await screen.findByRole('group', { name: 'Builder canvas' });

    const posted = writes(calls);
    expect(posted.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /workflows']);
    const definition = WorkflowDefinition.parse(JSON.parse(posted[0]?.body ?? '{}'));
    expect(definition).toMatchObject({
      name: 'Untitled workflow',
      trigger: { type: 'manual' },
      entry: '',
      nodes: [],
    });
    expect(definition.id).toBe(BLANK);
    expect(window.location.hash).toBe(`#/workflows/${BLANK}/builder`);
    expect(calls.some((c) => c.path.endsWith('/publish'))).toBe(false);
  });

  it('REQ-519: a refused blank create shows the error and stays on the page', async () => {
    const { calls, user } = open({
      'POST /workflows': () => apiError(403, 'forbidden', 'Editors and above can create workflows'),
    });
    const { button, holder } = await blankCard();
    await user.click(button);
    await within(holder).findByText(/Editors and above can create workflows/);
    expect(window.location.hash).toBe('#/new');
    expect(button.getAttribute('aria-disabled')).toBe('false');
    expect(writes(calls)).toHaveLength(1);
  });

  it('REQ-519: pressing Blank workflow again after a refused create stores the workflow', async () => {
    let refuse = true;
    let created: Workflow | null = null;
    const { calls, user } = open({
      'POST /workflows': (call) => {
        if (refuse) return apiError(503, 'unavailable', 'Try again in a moment');
        created = stored(call);
        return json(201, created);
      },
      [`GET /workflows/${BLANK}`]: () =>
        created === null ? apiError(404, 'not_found', 'Not found') : json(200, created),
    });
    const { button, holder } = await blankCard();
    await user.click(button);
    await within(holder).findByText(/Try again in a moment/);
    refuse = false;
    await user.click(button);
    await screen.findByRole('group', { name: 'Builder canvas' });
    expect(window.location.hash).toBe(`#/workflows/${BLANK}/builder`);
    expect(writes(calls).map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /workflows',
      'POST /workflows',
    ]);
  });

  it('REQ-519: while the flags load the page shows Loading, and a failed read offers a retry', async () => {
    let answer: (() => void) | undefined;
    let fail = true;
    const { user } = open({
      'GET /ops/flags': () =>
        new Promise<Response>((resolve) => {
          answer = () => {
            resolve(
              fail
                ? apiError(500, 'internal', 'Flags are unavailable')
                : flags('production', true, true),
            );
          };
        }),
    });
    const page = await screen.findByRole('region', { name: TITLE });
    expect(await within(page).findByRole('status')).toHaveTextContent(/Loading/);
    expect(within(page).queryByRole('button', { name: /^Blank workflow / })).toBeNull();
    await waitFor(() => {
      expect(answer).toBeDefined();
    });
    act(() => answer?.());
    const retry = await within(page).findByRole('button', { name: 'Try again' });
    expect(within(page).getByRole('alert')).toHaveTextContent('Flags are unavailable');
    expect(within(page).queryByRole('button', { name: /^Blank workflow / })).toBeNull();
    fail = false;
    answer = undefined;
    await user.click(retry);
    await waitFor(() => {
      expect(answer).toBeDefined();
    });
    act(() => answer?.());
    expect((await blankCard()).button).toBeInTheDocument();
  });

  it('REQ-519: leaving the page before the create lands keeps the person where they went', async () => {
    let land: (() => void) | undefined;
    const { calls, user } = open({
      'POST /workflows': (call) =>
        new Promise<Response>((resolve) => {
          land = () => {
            resolve(json(201, stored(call)));
          };
        }),
    });
    const { button } = await blankCard();
    await user.click(button);
    await waitFor(() => {
      expect(land).toBeDefined();
    });
    // Busy, still focused, and a second press stores nothing more.
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button).toHaveAccessibleName('Blank workflow Starting…');
    expect(document.activeElement).toBe(button);
    await user.click(button);
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/workflows')).toHaveLength(1);
    // The page draws no crumb (D-3216); the side nav goes back to Workflows.
    const nav = screen.getAllByRole('link', { name: 'Workflows' })[0];
    if (nav === undefined) throw new Error('no Workflows link');
    await user.click(nav);
    await pageHeading('Workflows');
    await act(async () => {
      land?.();
      await new Promise((r) => setTimeout(r, 100));
    });
    expect(window.location.hash).toBe('#/workflows');
  });

  it('REQ-519: a token tab gets Page not found', async () => {
    renderConsole({ hash: '#/new' });
    await screen.findByRole('heading', { name: 'Page not found' });
  });

  it('REQ-519: axe finds no violation with all the options offered', async () => {
    open();
    await within(await section('Describe it in English')).findByRole('textbox');
    await blankCard();
    expect(await axeViolations(document.body)).toEqual([]);
  });
});
