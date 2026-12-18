import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectionRepository, createDb } from '@relay/db';
import { createTestDatabase, type TestDatabase } from '../../../../../test/harness/test-db.js';

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.drop();
});

/** A published workflow serving `nodes` as its version 1, written as publish leaves it. */
async function publish(id: string, nodes: unknown[]): Promise<void> {
  const definition = { id, name: id, trigger: { type: 'manual' }, entry: 'a', nodes };
  await db.pool.query(
    `WITH w AS (
       INSERT INTO workflows (id, name, status, definition, published_at, published_version,
                              workspace_id)
       VALUES ($1, $1, 'published', $2, now(), 1, 'ws_default')
       RETURNING id, workspace_id, definition)
     INSERT INTO workflow_versions (workspace_id, workflow_id, version, definition)
     SELECT workspace_id, id, 1, definition FROM w`,
    [id, definition],
  );
}

describe('ConnectionRepository.usedBy', () => {
  it('REQ-460: usage counts a call_operation or first-party auth reference, once per workflow', async () => {
    const auth = { Authorization: { $connection: 'CRM' } };
    await publish('wf_call', [
      { id: 'a', type: 'call_operation', params: { integration: 'Shop', auth } },
      { id: 'b', type: 'call_operation', params: { integration: 'Shop', auth } },
    ]);
    await publish('wf_slack', [{ id: 'a', type: 'slack_message', params: { auth } }]);
    await publish('wf_header', [
      { id: 'a', type: 'http_request', params: { url: 'https://x.test', headers: auth } },
    ]);
    // Auth on a node type publish never reads it from is not a reference.
    await publish('wf_notify', [{ id: 'a', type: 'notify', params: { auth } }]);
    const repo = createConnectionRepository(createDb(db.pool), { workspaceId: 'ws_default' });
    const used = await repo.usedBy('CRM', 10);
    expect(used.map((w) => w.id)).toEqual(['wf_call', 'wf_header', 'wf_slack']);
    expect((await repo.usedBy('CRM', 2)).map((w) => w.id)).toEqual(['wf_call', 'wf_header']);
  });
});
