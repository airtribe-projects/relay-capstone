import { Writable } from 'node:stream';
import { createDb, createPool } from '@relay/db';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { personalOrgSeeder } from '../../src/wiring/personal-org-seeds.js';

describe('personal org seeder (REQ-719 part four, D-3243)', () => {
  it('REQ-719: off without the demo files, and a seeding fault is logged, never thrown', async () => {
    const lines: string[] = [];
    const logger = pino(
      { level: 'error' },
      new Writable({
        write(chunk: Buffer, _enc, done) {
          lines.push(chunk.toString());
          done();
        },
      }),
    );
    // Never connected: the bad seed files fail before any query.
    const pool = createPool(
      {
        connectionString: 'postgres://relay@127.0.0.1:1/relay',
        max: 1,
        applicationName: 'seed-test',
        statementTimeoutMs: 1_000,
        idleInTransactionTimeoutMs: 1_000,
      },
      { onIdleClientError: () => undefined },
    );
    const db = createDb(pool);
    try {
      expect(personalOrgSeeder({ db, logger }, {})).toBeUndefined();
      const seed = personalOrgSeeder(
        {
          db,
          logger,
          demoWorkflows: {
            catalog: {},
            packSeeds: { workflows: [] },
            templatesDir: new URL('file:///nowhere/templates/'),
          },
        },
        {},
      );
      await expect(seed?.('ws_01jnewpersonal')).resolves.toBeUndefined();
      expect(lines.join('')).toContain('demo workflows not seeded');
      expect(lines.join('')).toContain('ws_01jnewpersonal');
    } finally {
      await pool.end();
    }
  });
});
