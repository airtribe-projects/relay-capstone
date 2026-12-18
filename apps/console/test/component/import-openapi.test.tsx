// @vitest-environment jsdom
import '../support/dom.js';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Integration } from '@relay/contract';
import { afterEach, describe, expect, it } from 'vitest';
import { axeViolations } from '../support/axe.js';
import { apiError, json, type Responder } from '../support/fake-api.js';
import { renderSignedIn, TEST_SESSION } from '../support/render.js';

const flags =
  (on: boolean): Responder =>
  () =>
    json(200, {
      profile: 'production',
      flags: [
        {
          name: 'RELAY_OPENAPI_IMPORT',
          value: on,
          source: 'env',
          graded: 'forced_off',
          description: 'import',
        },
      ],
    });

const op = (id: string, method: Integration['operations'][number]['method'], path: string) => ({
  id,
  name: id.replace(/_/g, ' '),
  method,
  path,
  tags: [],
});

const PAYMENTS: Integration = {
  name: 'payments',
  current_version: 2,
  title: 'Payments API',
  api_version: '2024-11',
  operation_count: 5,
  updated_at: '2026-12-14T10:00:00.000Z',
  openapi: '3.1.0',
  source_url: null,
  servers: ['https://api.example.com'],
  auth_schemes: [
    { name: 'bearerAuth', scheme: { kind: 'bearer', connection_types: ['bearer'] } },
    {
      name: 'cookieKey',
      scheme: { kind: 'unsupported', connection_types: [], reason: 'an API key in a cookie' },
    },
  ],
  operations: [
    op('Create_refund', 'post', '/v1/refunds'),
    op('Get_refund', 'get', '/v1/refunds/{id}'),
    op('Replace_customer', 'put', '/v1/customers/{id}'),
    op('Delete_customer', 'delete', '/v1/customers/{id}'),
    op('List_charges', 'get', '/v1/charges'),
  ],
  skipped: [
    { operation: 'post /v1/files', reason: 'unsupported_body', message: 'needs a file upload' },
  ],
  warnings: ['cookie parameter session dropped on Get refund'],
  versions: [
    {
      version: 2,
      spec_sha256: 'b'.repeat(64),
      source_url: null,
      operation_count: 5,
      created_at: '2026-12-14T10:00:00.000Z',
    },
    {
      version: 1,
      spec_sha256: 'a'.repeat(64),
      source_url: null,
      operation_count: 4,
      created_at: '2026-12-01T10:00:00.000Z',
    },
  ],
};

const asRole =
  (role: 'admin' | 'viewer'): Responder =>
  () =>
    json(
      200,
      { ...TEST_SESSION, workspace_role: role },
      { 'x-relay-event-session': 'a'.repeat(64) },
    );

const SPEC = 'openapi: 3.1.0\ninfo: {title: Payments API, version: 2024-11}\npaths: {}\n';

afterEach(() => {
  window.localStorage.clear();
});

describe('OpenAPI importer page (REQ-493, D-3350)', () => {
  it('REQ-493: Integrations heads with Import OpenAPI, which opens the importer at its Spec step', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: '#/integrations',
      routes: {
        'GET /ops/flags': flags(true),
        'GET /auth/session': asRole('admin'),
        'GET /integrations': () => json(200, { integrations: [] }),
      },
    });
    const empty = within(await screen.findByRole('region', { name: 'Imported APIs' }));
    expect(await empty.findByRole('link', { name: 'Import an OpenAPI spec' })).toHaveAttribute(
      'href',
      '#/integrations/import',
    );
    await user.click(screen.getByRole('link', { name: 'Import OpenAPI' }));
    expect(window.location.hash).toBe('#/integrations/import');
    expect(
      await screen.findByRole('heading', { name: 'Import an OpenAPI spec', level: 1 }),
    ).toBeVisible();
    const strip = screen.getByRole('list', { name: 'Import progress' });
    expect(
      within(strip)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      expect.stringContaining('Spec'),
      expect.stringContaining('Operations'),
      expect.stringContaining('Auth'),
      expect.stringContaining('Review'),
    ]);
    expect(within(strip).getAllByRole('listitem')[0]).toHaveAttribute('aria-current', 'step');
  });

  it('REQ-493: a pasted spec imports, then Operations, Auth and Review walk through what was stored', async () => {
    const user = userEvent.setup();
    const { calls } = renderSignedIn({
      hash: '#/integrations/import',
      routes: {
        'GET /ops/flags': flags(true),
        'GET /auth/session': asRole('admin'),
        'GET /integrations': () => json(200, { integrations: [] }),
        'PUT /integrations/payments': () => json(201, PAYMENTS),
      },
    });
    await user.type(await screen.findByLabelText('Name'), 'payments');
    await user.click(screen.getByRole('textbox', { name: /^Spec text/ }));
    await user.paste(SPEC);
    await user.click(screen.getByRole('button', { name: 'Import spec' }));

    await waitFor(() => {
      expect(calls.some((c) => c.method === 'PUT')).toBe(true);
    });
    const put = calls.find((c) => c.method === 'PUT');
    expect(JSON.parse(put?.body ?? '{}')).toEqual({ spec: SPEC });

    // Operations: the preview's head and table.
    expect(
      await screen.findByRole('heading', {
        name: 'Import “Payments API” 2024-11 · 5 operations',
        level: 1,
      }),
    ).toBeVisible();
    const strip = screen.getByRole('list', { name: 'Import progress' });
    expect(within(strip).getAllByRole('listitem')[1]).toHaveAttribute('aria-current', 'step');
    expect(within(strip).getAllByRole('listitem')[0]).toHaveTextContent(
      'pasted spec · 3.1.0 · version 2',
    );
    const table = screen.getByRole('table', { name: 'Imported operations' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getAllByRole('cell')[0]?.textContent)).toEqual([
      'POST',
      'GET',
      'PUT',
      'DELETE',
      'GET',
    ]);
    expect(rows[0]).toHaveTextContent('/v1/refunds');
    expect(rows[0]).toHaveTextContent('key sent, may repeat');
    expect(rows[1]).toHaveTextContent('read only');
    expect(rows[2]).toHaveTextContent('same result if repeated');
    expect(rows[3]).toHaveTextContent('same result if repeated');
    expect(rows[0]?.querySelector('[data-status]')).toHaveAttribute(
      'data-status',
      'waiting_approval',
    );
    expect(rows[2]?.querySelector('[data-status]')).toHaveAttribute('data-status', 'succeeded');
    expect(screen.getByText('1 operation skipped')).toBeVisible();
    expect(await axeViolations(document.body)).toEqual([]);

    expect(rows[0]?.querySelector('td span')).toHaveClass('text-accent');
    expect(rows[3]?.querySelector('td span')).toHaveClass('text-danger-text');
    expect(rows[1]?.querySelector('td span')).toHaveClass('text-fg-muted');
    expect(screen.getByRole('heading', { name: 'Operations' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Continue to auth' }));
    const auth = within(await screen.findByRole('region', { name: 'Auth' }));
    expect(auth.getByRole('heading', { name: 'Auth' })).toHaveFocus();
    expect(auth.getByText('bearerAuth')).toBeVisible();
    expect(auth.getByText('Carried by a bearer token connection')).toBeVisible();
    expect(auth.getByText(/Can't be carried: an API key in a cookie/)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Continue to review' }));
    const review = within(await screen.findByRole('region', { name: 'Review' }));
    expect(review.getByText('Saved as version 2 of payments, with 5 operations.')).toBeVisible();
    expect(review.getByText('cookie parameter session dropped on Get refund')).toBeVisible();
    expect(review.getByRole('link', { name: 'What changed in payments' })).toHaveAttribute(
      'href',
      '#/integrations/payments/changes',
    );
    expect(review.getByRole('link', { name: 'Start a workflow' })).toHaveAttribute('href', '#/new');
    expect(await axeViolations(document.body)).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('heading', { name: 'Auth' })).toHaveFocus();
  });

  it('REQ-493: a URL source sends only the url, and a refusal stays on Spec with the api’s words', async () => {
    const user = userEvent.setup();
    const { calls } = renderSignedIn({
      hash: '#/integrations/import?name=payments',
      routes: {
        'GET /ops/flags': flags(true),
        'GET /auth/session': asRole('admin'),
        'PUT /integrations/payments': () =>
          apiError(422, 'spec_refused', 'The spec was refused: Swagger 2.0 is not supported.'),
      },
    });
    expect(await screen.findByLabelText('Name')).toHaveValue('payments');
    await user.click(screen.getByRole('radio', { name: 'Fetch from a URL' }));
    await user.type(
      screen.getByRole('textbox', { name: /^Spec URL/ }),
      'https://example.com/openapi.yaml',
    );
    await user.click(screen.getByRole('button', { name: 'Import spec' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The spec was refused: Swagger 2.0 is not supported.',
    );
    const put = calls.find((c) => c.method === 'PUT');
    expect(JSON.parse(put?.body ?? '{}')).toEqual({ url: 'https://example.com/openapi.yaml' });
    expect(
      within(screen.getByRole('list', { name: 'Import progress' })).getAllByRole('listitem')[0],
    ).toHaveAttribute('aria-current', 'step');
  });

  it('REQ-493: a viewer sees why they can’t import, and no form', async () => {
    renderSignedIn({
      hash: '#/integrations/import',
      routes: {
        'GET /ops/flags': flags(true),
        'GET /auth/session': asRole('viewer'),
      },
    });
    expect(
      await screen.findByText('Only owners and admins can import a spec in this workspace.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Import spec' })).toBeNull();
  });

  it('REQ-493: with the import flag off, the page says so and links Features', async () => {
    renderSignedIn({
      hash: '#/integrations/import',
      routes: { 'GET /ops/flags': flags(false) },
    });
    expect(await screen.findByText('OpenAPI import: off')).toBeVisible();
    expect(screen.getByRole('link', { name: 'See every feature' })).toHaveAttribute(
      'href',
      '#/settings/admin/features',
    );
    expect(screen.getByText(/RELAY_OPENAPI_IMPORT/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Import spec' })).toBeNull();
  });

  it('REQ-493: an uploaded file fills the spec and names the Spec cell; the same text again saves nothing', async () => {
    const user = userEvent.setup();
    const { calls } = renderSignedIn({
      hash: '#/integrations/import',
      routes: {
        'GET /ops/flags': flags(true),
        'GET /auth/session': asRole('admin'),
        'PUT /integrations/payments': () => json(200, PAYMENTS),
      },
    });
    await user.type(await screen.findByLabelText('Name'), 'payments');
    await user.upload(
      screen.getByLabelText('Or choose a file'),
      new File([SPEC], 'payments-openapi.yaml', { type: 'application/yaml' }),
    );
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: /^Spec text/ })).toHaveValue(SPEC);
    });
    await user.click(screen.getByRole('button', { name: 'Import spec' }));
    await waitFor(() => {
      const strip = screen.getByRole('list', { name: 'Import progress' });
      expect(within(strip).getAllByRole('listitem')[0]).toHaveTextContent(
        'payments-openapi.yaml · 3.1.0 · same as version 2',
      );
    });
    expect(JSON.parse(calls.find((c) => c.method === 'PUT')?.body ?? '{}')).toEqual({ spec: SPEC });
    await user.click(screen.getByRole('button', { name: 'Continue to auth' }));
    await user.click(await screen.findByRole('button', { name: 'Continue to review' }));
    const review = within(await screen.findByRole('region', { name: 'Review' }));
    expect(
      review.getByText('Nothing was saved: the spec is the same text as version 2 of payments.'),
    ).toBeVisible();
    expect(review.getByText('No change')).toBeVisible();
  });

  it('REQ-493: a file still reading when the spec is typed over does not replace the typed text', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: '#/integrations/import',
      routes: { 'GET /ops/flags': flags(true), 'GET /auth/session': asRole('admin') },
    });
    let finish: (text: string) => void = () => undefined;
    const slow = new File([SPEC], 'slow.yaml', { type: 'application/yaml' });
    slow.text = () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      });
    await user.upload(await screen.findByLabelText('Or choose a file'), slow);
    const box = screen.getByRole('textbox', { name: /^Spec text/ });
    await user.type(box, 'typed');
    finish(SPEC);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(box).toHaveValue('typed');
  });

  it('REQ-493: a file still reading when the file choice is cleared leaves the spec box empty', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: '#/integrations/import',
      routes: { 'GET /ops/flags': flags(true), 'GET /auth/session': asRole('admin') },
    });
    let finish: (text: string) => void = () => undefined;
    const slow = new File([SPEC], 'slow.yaml', { type: 'application/yaml' });
    slow.text = () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      });
    const input = await screen.findByLabelText('Or choose a file');
    await user.upload(input, slow);
    await user.upload(input, []);
    finish(SPEC);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole('textbox', { name: /^Spec text/ })).toHaveValue('');
  });

  it('REQ-493: owners and admins get Import a new version on each imported API; viewers do not', async () => {
    const list = {
      integrations: [
        {
          name: 'payments',
          current_version: 2,
          title: 'Payments API',
          api_version: '2024-11',
          operation_count: 5,
          updated_at: '2026-12-14T10:00:00.000Z',
        },
      ],
    };
    const admin = renderSignedIn({
      hash: '#/integrations',
      routes: {
        'GET /ops/flags': flags(true),
        'GET /auth/session': asRole('admin'),
        'GET /integrations': () => json(200, list),
      },
    });
    const section = within(await screen.findByRole('region', { name: 'Imported APIs' }));
    expect(
      await section.findByRole('link', { name: 'Import a new version of payments' }),
    ).toHaveAttribute('href', '#/integrations/import?name=payments');
    admin.unmount();

    renderSignedIn({
      hash: '#/integrations',
      routes: {
        'GET /ops/flags': flags(true),
        'GET /auth/session': asRole('viewer'),
        'GET /integrations': () => json(200, list),
      },
    });
    const viewer = within(await screen.findByRole('region', { name: 'Imported APIs' }));
    expect(await viewer.findByText('payments')).toBeVisible();
    expect(viewer.queryByRole('link', { name: /Import a new version/ })).toBeNull();
  });

  it('REQ-493: the New workflow page’s import card opens the importer', async () => {
    renderSignedIn({
      hash: '#/new',
      routes: { 'GET /ops/flags': flags(true) },
    });
    expect(await screen.findByRole('link', { name: /^Import an OpenAPI spec / })).toHaveAttribute(
      'href',
      '#/integrations/import',
    );
  });
});
