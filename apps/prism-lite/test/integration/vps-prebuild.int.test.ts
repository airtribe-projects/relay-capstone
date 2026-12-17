import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../test/harness/test-db.js';
import { migratePrism } from '../../src/migrate.js';
import { UNDO_0027, UNDO_0028 } from '../support/prism-db.js';

// REQ-419 (D-3000): the VPS deploy's prebuild of migration 0027's partial indexes. deploy.sh
// pipes the file to psql in the trial's Postgres container; here psql runs in the test server's
// image, so the meta-commands are the real ones.
const SQL = readFileSync(
  fileURLToPath(new URL('../../../../deploy/hosted-trial/vps/prism-prebuild.sql', import.meta.url)),
  'utf8',
);
const PSQL_IMAGE = 'pgvector/pgvector:0.8.7-pg16';

function prebuild(db: TestDatabase): string {
  return execFileSync(
    'docker',
    ['run', '--rm', '-i', '--network', 'host', PSQL_IMAGE, 'psql', '-q', '-X', db.url],
    { input: SQL, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  );
}

const SEARCH_INDEXES = `
  SELECT c.relname AS name, i.indisvalid AS valid
    FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
   WHERE c.relnamespace::regnamespace::text = 'prism'
     AND c.relname LIKE ANY (ARRAY['requests\\_step\\_key%', 'requests\\_trace%'])
   ORDER BY c.relname`;

async function indexes(db: TestDatabase): Promise<{ name: string; valid: boolean }[]> {
  return (await db.pool.query<{ name: string; valid: boolean }>(SEARCH_INDEXES)).rows;
}

/** A log that has every migration up to 0026, as a VPS that last deployed before 0027 has. */
async function before0027(): Promise<TestDatabase> {
  const db = await createTestDatabase();
  await migratePrism({ databaseUrl: db.url });
  await db.pool.query(`${UNDO_0028}\n${UNDO_0027}`);
  return db;
}

describe('REQ-419: the VPS prebuild of prism migration 0027', () => {
  it("REQ-419: runs psql from the trial Postgres's own image", () => {
    const compose = readFileSync(
      fileURLToPath(new URL('../../../../compose.yaml', import.meta.url)),
      'utf8',
    );
    expect(compose).toContain(`image: ${PSQL_IMAGE}@sha256:`);
  });

  it('REQ-419: builds both partial indexes and drops the full ones, so a production migrate takes 0027 while gateway writes hold the log', async () => {
    const db = await before0027();
    try {
      await expect(migratePrism({ databaseUrl: db.url, profile: 'production' })).rejects.toThrow(
        /0027_partial_search_indexes would build/,
      );
      expect(prebuild(db)).toContain("Prebuilding Prism-lite migration 0027's indexes");
      expect(await indexes(db)).toEqual([
        { name: 'requests_step_key_partial', valid: true },
        { name: 'requests_trace_partial', valid: true },
      ]);
      const writer = await db.pool.connect();
      try {
        await writer.query('BEGIN');
        await writer.query('LOCK prism.requests IN ROW EXCLUSIVE MODE');
        const applied = await migratePrism({ databaseUrl: db.url, profile: 'production' });
        expect(applied[0]).toBe('0027_partial_search_indexes');
      } finally {
        await writer.query('ROLLBACK');
        writer.release();
      }
    } finally {
      await db.drop();
    }
  }, 60_000);

  it('REQ-419: rebuilds an invalid partial index left by a build cut short', async () => {
    const db = await before0027();
    try {
      await db.pool.query(`
        CREATE INDEX requests_trace_partial ON prism.requests (trace_id)
          WHERE trace_id IS NOT NULL`);
      await db.pool.query(`
        UPDATE pg_index SET indisvalid = false
        WHERE indexrelid = 'prism.requests_trace_partial'::regclass`);
      prebuild(db);
      expect(await indexes(db)).toEqual([
        { name: 'requests_step_key_partial', valid: true },
        { name: 'requests_trace_partial', valid: true },
      ]);
      await migratePrism({ databaseUrl: db.url, profile: 'production' });
    } finally {
      await db.drop();
    }
  }, 60_000);

  it('REQ-419: keeps the full indexes while a partial one has another shape', async () => {
    const db = await before0027();
    try {
      await db.pool.query(
        'CREATE INDEX requests_trace_partial ON prism.requests (trace_id) WHERE trace_id IS NULL',
      );
      prebuild(db);
      expect((await indexes(db)).map((i) => i.name)).toEqual([
        'requests_step_key',
        'requests_step_key_partial',
        'requests_trace',
        'requests_trace_partial',
      ]);
      await expect(migratePrism({ databaseUrl: db.url, profile: 'production' })).rejects.toThrow(
        /requests_trace_partial/,
      );
    } finally {
      await db.drop();
    }
  }, 60_000);

  it('REQ-419: leaves the indexes alone while 0008 is pending, whose check wants the full ones', async () => {
    const db = await before0027();
    try {
      await db.pool.query(`DELETE FROM prism.pgmigrations WHERE name = '0008_request_search'`);
      const before = await indexes(db);
      expect(prebuild(db)).toBe('');
      expect(await indexes(db)).toEqual(before);
    } finally {
      await db.drop();
    }
  }, 60_000);

  it('REQ-419: does nothing on a database with no request log, or once 0027 is applied', async () => {
    const empty = await createTestDatabase({ empty: true });
    try {
      expect(prebuild(empty)).toBe('');
      expect(await indexes(empty)).toEqual([]);
    } finally {
      await empty.drop();
    }
    const current = await createTestDatabase();
    try {
      await migratePrism({ databaseUrl: current.url });
      const before = await indexes(current);
      expect(prebuild(current)).toBe('');
      expect(await indexes(current)).toEqual(before);
    } finally {
      await current.drop();
    }
  }, 60_000);
});
