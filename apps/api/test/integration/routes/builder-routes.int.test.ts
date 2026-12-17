import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BuilderView, ErrorBody, Workflow, WorkflowUiResponse } from '@relay/contract';
import { AUTH, startApi, type ApiHarness } from '../../support/api-harness.js';

const JSON_HEADERS = { ...AUTH, 'content-type': 'application/json' };

let prod: ApiHarness;
let graded: ApiHarness;
beforeAll(async () => {
  [prod, graded] = await Promise.all([
    startApi({ env: { RELAY_PROFILE: 'production' } }),
    startApi(),
  ]);
});
afterAll(async () => {
  await Promise.all([prod.close(), graded.close()]);
});

function def(id: string): Record<string, unknown> {
  return {
    id,
    name: `Builder ${id}`,
    trigger: { type: 'manual' },
    entry: 'say',
    limits: { max_steps: 5, timeout_seconds: 60, max_ai_tokens: 0 },
    nodes: [
      {
        id: 'say',
        type: 'notify',
        params: { channel: 'chat', to: '#x', message: 'hi' },
        next: null,
      },
    ],
  };
}

const layout = (extra: Record<string, unknown> = {}) => ({
  schema: 1,
  nodes: { say: { x: 10, y: 20, label: 'Tell the team' } },
  notes: [],
  groups: [],
  ...extra,
});

async function create(h: ApiHarness, id: string): Promise<void> {
  const res = await h.app.inject({
    method: 'POST',
    url: '/workflows',
    headers: JSON_HEADERS,
    payload: JSON.stringify(def(id)),
  });
  expect(res.statusCode).toBe(201);
}

const read = (h: ApiHarness, id: string) =>
  h.app.inject({ method: 'GET', url: `/workflows/${id}/builder`, headers: AUTH });

const save = (h: ApiHarness, id: string, ui: unknown, ifMatch?: string) =>
  h.app.inject({
    method: 'PUT',
    url: `/workflows/${id}/builder/ui`,
    headers: { ...JSON_HEADERS, ...(ifMatch === undefined ? {} : { 'if-match': ifMatch }) },
    payload: JSON.stringify({ ui }),
  });

const errorCode = (body: string): string => ErrorBody.parse(JSON.parse(body)).error.code;

describe('builder sidecar routes', () => {
  it('REQ-313: a workflow opens in the builder with an empty layout at revision 0', async () => {
    await create(prod, 'wf_b_open');
    const res = await read(prod, 'wf_b_open');
    expect(res.statusCode).toBe(200);
    const view = BuilderView.parse(JSON.parse(res.body));
    expect(view).toMatchObject({
      revision: 0,
      updated_at: null,
      ui: { schema: 1, nodes: {}, notes: [], groups: [] },
    });
    expect(view.workflow.id).toBe('wf_b_open');
  });

  it('REQ-313: each save takes the current revision and returns the next; a stale one is 409', async () => {
    await create(prod, 'wf_b_rev');
    const first = await save(prod, 'wf_b_rev', layout(), '0');
    expect(first.statusCode).toBe(200);
    expect(WorkflowUiResponse.parse(JSON.parse(first.body)).revision).toBe(1);
    // A quoted ETag names the same revision.
    const second = await save(
      prod,
      'wf_b_rev',
      layout({ viewport: { x: 0, y: 0, zoom: 2 } }),
      '"1"',
    );
    expect(second.statusCode).toBe(200);
    expect(WorkflowUiResponse.parse(JSON.parse(second.body)).revision).toBe(2);

    const stale = await save(prod, 'wf_b_rev', layout(), '1');
    expect(stale.statusCode).toBe(409);
    expect(errorCode(stale.body)).toBe('revision_conflict');

    const now = BuilderView.parse(JSON.parse((await read(prod, 'wf_b_rev')).body));
    expect(now.revision).toBe(2);
    expect(now.ui.viewport).toEqual({ x: 0, y: 0, zoom: 2 });
    expect(now.ui.nodes['say']).toEqual({ x: 10, y: 20, label: 'Tell the team' });
    expect(now.updated_at).not.toBeNull();
  });

  it('REQ-313: two first saves at once: one lands, the other is a conflict', async () => {
    await create(prod, 'wf_b_race');
    const results = await Promise.all([
      save(prod, 'wf_b_race', layout(), '0'),
      save(prod, 'wf_b_race', layout(), '0'),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    // And two later saves of one revision go through the UPDATE's compare-and-set.
    const later = await Promise.all([
      save(prod, 'wf_b_race', layout({ viewport: { x: 1, y: 1, zoom: 1 } }), '1'),
      save(prod, 'wf_b_race', layout({ viewport: { x: 2, y: 2, zoom: 1 } }), '1'),
    ]);
    expect(later.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const now = BuilderView.parse(JSON.parse((await read(prod, 'wf_b_race')).body));
    expect(now.revision).toBe(2);
  });

  it('REQ-313: a save needs If-Match and a layout the contract accepts', async () => {
    await create(prod, 'wf_b_bad');
    const refused = [
      await save(prod, 'wf_b_bad', layout()),
      await save(prod, 'wf_b_bad', layout(), 'W/"1"'),
      await save(prod, 'wf_b_bad', layout(), '-1'),
      await save(prod, 'wf_b_bad', layout({ style: 'x' }), '0'),
      await save(prod, 'wf_b_bad', { ...layout(), schema: 2 }, '0'),
    ];
    for (const res of refused) {
      expect(res.statusCode).toBe(400);
      expect(errorCode(res.body)).toBe('invalid_request');
    }
    expect(BuilderView.parse(JSON.parse((await read(prod, 'wf_b_bad')).body)).revision).toBe(0);
  });

  it('REQ-328: a step\'s "AI drafted" fingerprint is stored and read back; anything but 16 hex digits is refused', async () => {
    await create(prod, 'wf_b_drafted');
    for (const bad of ['ABCDEF0123456789', '0123', 'not-a-fingerprint!', 7]) {
      const res = await save(
        prod,
        'wf_b_drafted',
        layout({ nodes: { say: { x: 0, y: 0, drafted: bad } } }),
        '0',
      );
      expect(res.statusCode).toBe(400);
      expect(errorCode(res.body)).toBe('invalid_request');
    }
    const ui = layout({ nodes: { say: { x: 0, y: 0, drafted: '0123456789abcdef' } } });
    expect((await save(prod, 'wf_b_drafted', ui, '0')).statusCode).toBe(200);
    const view = BuilderView.parse(JSON.parse((await read(prod, 'wf_b_drafted')).body));
    expect(view.ui.nodes['say']?.drafted).toBe('0123456789abcdef');
  });

  it('REQ-313: a layout too big to save is refused by its schema before the body limit', async () => {
    await create(prod, 'wf_b_big');
    const heavy = (count: number) =>
      layout({
        nodes: Object.fromEntries(
          Array.from({ length: count }, (_, i) => [
            `n${String(i)}`,
            { x: 0, y: 0, composer: { instructions: 'x'.repeat(8000) } },
          ]),
        ),
      });
    // About 470 KiB: inside the 512 KiB body limit, over the 448 KiB layout cap.
    const overCap = await save(prod, 'wf_b_big', heavy(60), '0');
    expect(overCap.statusCode).toBe(400);
    expect(errorCode(overCap.body)).toBe('invalid_request');
    // About 550 KiB: the route's body limit answers first.
    const overLimit = await save(prod, 'wf_b_big', heavy(70), '0');
    expect(overLimit.statusCode).toBe(413);
    expect((await save(prod, 'wf_b_big', heavy(50), '0')).statusCode).toBe(200);
  });

  it('REQ-313: layout for a node the definition no longer has is left out on read and save', async () => {
    await create(prod, 'wf_b_gone');
    const ui = layout({
      nodes: { say: { x: 1, y: 2 }, removed: { x: 3, y: 4 } },
      notes: [
        { id: 'n1', x: 0, y: 0, w: 100, h: 50, text: 'about removed', attached_to: 'removed' },
        { id: 'n2', x: 0, y: 0, w: 100, h: 50, text: 'about say', attached_to: 'say' },
      ],
    });
    const saved = await save(prod, 'wf_b_gone', ui, '0');
    expect(saved.statusCode).toBe(200);
    expect(Object.keys(WorkflowUiResponse.parse(JSON.parse(saved.body)).ui.nodes)).toEqual(['say']);
    const view = BuilderView.parse(JSON.parse((await read(prod, 'wf_b_gone')).body));
    expect(Object.keys(view.ui.nodes)).toEqual(['say']);
    expect(view.ui.notes).toEqual([
      { id: 'n1', x: 0, y: 0, w: 100, h: 50, text: 'about removed' },
      { id: 'n2', x: 0, y: 0, w: 100, h: 50, text: 'about say', attached_to: 'say' },
    ]);
  });

  it('REQ-313: a save never touches the definition, and a definition never carries layout', async () => {
    await create(prod, 'wf_b_def');
    const before = await prod.app.inject({
      method: 'GET',
      url: '/workflows/wf_b_def',
      headers: AUTH,
    });
    expect((await save(prod, 'wf_b_def', layout(), '0')).statusCode).toBe(200);
    const after = await prod.app.inject({
      method: 'GET',
      url: '/workflows/wf_b_def',
      headers: AUTH,
    });
    expect(Workflow.parse(JSON.parse(after.body))).toEqual(Workflow.parse(JSON.parse(before.body)));

    const withUi = await prod.app.inject({
      method: 'POST',
      url: '/workflows',
      headers: JSON_HEADERS,
      payload: JSON.stringify({ ...def('wf_b_def_ui'), ui: layout() }),
    });
    expect(withUi.statusCode).toBe(400);
  });

  it('REQ-313: an unknown workflow is 404 on both routes', async () => {
    expect((await read(prod, 'wf_b_none')).statusCode).toBe(404);
    expect((await save(prod, 'wf_b_none', layout(), '0')).statusCode).toBe(404);
  });

  it('REQ-313: the graded profile has no builder routes', async () => {
    await create(graded, 'wf_b_graded');
    expect((await read(graded, 'wf_b_graded')).statusCode).toBe(404);
    expect((await save(graded, 'wf_b_graded', layout(), '0')).statusCode).toBe(404);
  });
});

describe('workflow writes against the revision the builder read', () => {
  const get = async (h: ApiHarness, id: string) =>
    Workflow.parse(
      JSON.parse(
        (await h.app.inject({ method: 'GET', url: `/workflows/${id}`, headers: AUTH })).body,
      ),
    );
  const put = (h: ApiHarness, id: string, name: string, ifMatch?: string) =>
    h.app.inject({
      method: 'PUT',
      url: `/workflows/${id}`,
      headers: { ...JSON_HEADERS, ...(ifMatch === undefined ? {} : { 'if-match': ifMatch }) },
      payload: JSON.stringify({ ...def(id), name }),
    });
  const publish = (h: ApiHarness, id: string, ifMatch?: string) =>
    h.app.inject({
      method: 'POST',
      url: `/workflows/${id}/publish`,
      headers: { ...AUTH, ...(ifMatch === undefined ? {} : { 'if-match': ifMatch }) },
    });

  it('REQ-323: PUT /workflows/{id} and publish with a stale If-Match are 409 revision_conflict and change nothing', async () => {
    await create(prod, 'wf_b_ifm');
    const read = await get(prod, 'wf_b_ifm');
    // Someone else saves after this read.
    const theirs = await put(prod, 'wf_b_ifm', 'Theirs', `"${read.updated_at}"`);
    expect(theirs.statusCode).toBe(200);
    const after = Workflow.parse(JSON.parse(theirs.body));
    expect(after.updated_at).not.toBe(read.updated_at);

    const mine = await put(prod, 'wf_b_ifm', 'Mine', `"${read.updated_at}"`);
    expect(mine.statusCode).toBe(409);
    expect(errorCode(mine.body)).toBe('revision_conflict');
    const stalePublish = await publish(prod, 'wf_b_ifm', read.updated_at);
    expect(stalePublish.statusCode).toBe(409);
    expect(errorCode(stalePublish.body)).toBe('revision_conflict');
    expect(await get(prod, 'wf_b_ifm')).toMatchObject({ name: 'Theirs', status: 'draft' });

    // The revision just read publishes, and the publish answer carries the next one.
    const published = await publish(prod, 'wf_b_ifm', `"${after.updated_at}"`);
    expect(published.statusCode).toBe(200);
    expect(Workflow.parse(JSON.parse(published.body)).status).toBe('published');
  });

  it('REQ-323: a save of the same definition while publish waits for the row is a 409 for the If-Match publish', async () => {
    await create(prod, 'wf_b_ifm_race');
    const read = await get(prod, 'wf_b_ifm_race');
    let waiting: ReturnType<typeof publish> | undefined;
    // The held update stands in for a PUT of the same definition that lands after publish's read.
    await prod.db.transaction().execute(async (trx) => {
      await sql`UPDATE workflows SET updated_at = updated_at + interval '1 second'
                 WHERE id = 'wf_b_ifm_race'`.execute(trx);
      waiting = publish(prod, 'wf_b_ifm_race', `"${read.updated_at}"`);
      const held = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx);
      const holder = held.rows[0]?.pid ?? 0;
      for (let i = 0; i < 100; i += 1) {
        // Only publish's own row lock, waiting on this transaction, counts.
        const row = await sql<{ n: number }>`SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND ${holder}::int = ANY (pg_blocking_pids(pid))
            AND query ILIKE '%from "workflows"%for no key update%'`.execute(prod.db);
        if ((row.rows[0]?.n ?? 0) > 0) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('publish never waited on the held row');
    });
    if (waiting === undefined) throw new Error('the publish never started');
    const res = await waiting;
    expect(res.statusCode, res.body).toBe(409);
    expect(errorCode(res.body)).toBe('revision_conflict');
    expect((await get(prod, 'wf_b_ifm_race')).status).toBe('draft');
  });

  it('REQ-323: without If-Match, and on the graded profile, PUT and publish work as before', async () => {
    await create(prod, 'wf_b_ifm_none');
    expect((await put(prod, 'wf_b_ifm_none', 'Again')).statusCode).toBe(200);
    // A header that names no timestamp is a 400, not a silent overwrite.
    const weak = await put(prod, 'wf_b_ifm_none', 'Weak', 'W/"1"');
    expect(weak.statusCode).toBe(400);
    expect(errorCode(weak.body)).toBe('invalid_request');
    expect((await publish(prod, 'wf_b_ifm_none')).statusCode).toBe(200);
    await create(graded, 'wf_b_ifm_graded');
    // Graded never reads the header, so its routes and OpenAPI stay v1's.
    expect(
      (await put(graded, 'wf_b_ifm_graded', 'Again', '"1999-01-01T00:00:00.000Z"')).statusCode,
    ).toBe(200);
    expect(
      (await publish(graded, 'wf_b_ifm_graded', '"1999-01-01T00:00:00.000Z"')).statusCode,
    ).toBe(200);
  });
});
