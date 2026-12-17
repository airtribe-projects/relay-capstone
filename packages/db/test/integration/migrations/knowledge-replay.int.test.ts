import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_ORG_ID } from '@relay/db';
import { createTestDatabase, type TestDatabase } from '../../../../../test/harness/test-db.js';

// REQ-714: the RUNBOOK's recovery for a server that got pgvector after migrating replays 0105 by
// hand. 0178's worker policies skipped the missing tables, so the replay must end in the same
// policies a normal install has.
const migration = (file: string): string =>
  readFileSync(fileURLToPath(new URL(`../../../migrations/${file}`, import.meta.url)), 'utf8');
const KNOWLEDGE = ['knowledge_bases', 'kb_documents', 'kb_chunks'] as const;

let db: TestDatabase;

/** Rows of the other workspace a worker transaction naming ws_default sees, per table. */
async function otherRowsSeen(): Promise<Record<string, number>> {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE relay_worker');
    await client.query(`SELECT set_config('relay.workspace_id', 'ws_default', true)`);
    const seen: Record<string, number> = {};
    for (const t of KNOWLEDGE) {
      const res = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${t} WHERE workspace_id = 'ws_other'`,
      );
      seen[t] = res.rows[0]?.n ?? -1;
    }
    return seen;
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

async function seed(): Promise<void> {
  await db.pool.query(
    `INSERT INTO knowledge_bases (workspace_id, name, embedding_model)
     VALUES ('ws_default', 'kb', 'm'), ('ws_other', 'kb', 'm');
     INSERT INTO kb_documents (workspace_id, kb_name, title, bytes, chunk_count)
     VALUES ('ws_default', 'kb', 'home', 1, 1), ('ws_other', 'kb', 'other', 1, 1);
     INSERT INTO kb_chunks (workspace_id, kb_name, document_id, seq, text, embedding)
     SELECT workspace_id, kb_name, id, 0, title, ('[1' || repeat(',0', 1535) || ']')::vector
       FROM kb_documents`,
  );
}

beforeAll(async () => {
  db = await createTestDatabase();
  await db.pool.query(
    `INSERT INTO workspaces (id, org_id, name) VALUES ('ws_other', $1, 'Other')`,
    [DEFAULT_ORG_ID],
  );
});
afterAll(async () => {
  await db.drop();
});

describe('knowledge tables replayed by hand (REQ-714)', () => {
  it('REQ-714: replaying 0105 then 0223 holds the worker to its workspace, as a normal install does', async () => {
    await seed();
    const none = { knowledge_bases: 0, kb_documents: 0, kb_chunks: 0 };
    expect(await otherRowsSeen()).toEqual(none);
    // As on a server where the tables were skipped at migrate time and 0105 is replayed later.
    await db.pool.query('DROP TABLE kb_chunks, kb_documents, knowledge_bases');
    await db.pool.query(migration('0105_knowledge_bases.sql'));
    await seed();
    // 0105 alone leaves only the permissive read, so every workspace's rows show.
    expect(await otherRowsSeen()).toEqual({ knowledge_bases: 1, kb_documents: 1, kb_chunks: 1 });
    await db.pool.query(migration('0223_knowledge_worker_policies.sql'));
    expect(await otherRowsSeen()).toEqual(none);
    // It changes nothing where the policies are already there, so a replay can always run it.
    await db.pool.query(migration('0223_knowledge_worker_policies.sql'));
    expect(await otherRowsSeen()).toEqual(none);
  });
});
