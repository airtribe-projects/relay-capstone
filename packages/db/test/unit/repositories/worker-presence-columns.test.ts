import { DummyDriver, Kysely, PostgresDialect, type Selectable } from 'kysely';
import { expect, it } from 'vitest';
import type { Database } from '@relay/db';

type Presence = Selectable<Database['worker_presence']>;

// Typed through Kysely as callers use them: a wrapped column type would fail to compile here.
const age = (row: Presence): number => row.seen_at.getTime() - row.started_at.getTime();

it('REQ-223b: worker presence times read and write as dates, and default on insert', () => {
  const dialect = new PostgresDialect({
    pool: () => Promise.reject(new Error('the test uses a dummy driver')),
  });
  dialect.createDriver = () => new DummyDriver();
  const db = new Kysely<Database>({ dialect });
  const update = db
    .updateTable('worker_presence')
    .set({ seen_at: new Date(0), started_at: new Date(0) })
    .compile();
  expect(update.parameters).toEqual([new Date(0), new Date(0)]);
  const insert = db
    .insertInto('worker_presence')
    .values({ owner: 'w1', worker_version: '1' })
    .compile();
  expect(insert.sql).not.toContain('seen_at');
  const row: Presence = {
    owner: 'w1',
    worker_version: '1',
    features: [],
    started_at: new Date(1_000),
    seen_at: new Date(3_000),
  };
  expect(age(row)).toBe(2_000);
});
