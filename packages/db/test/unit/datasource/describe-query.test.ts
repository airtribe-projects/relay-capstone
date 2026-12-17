import { CompiledQuery } from 'kysely';
import { describe, expect, it } from 'vitest';
import { describeQuery } from '../../../src/datasource/kysely.js';

const tableOf = (text: string) => describeQuery(CompiledQuery.raw(text)).table;

describe('describeQuery', () => {
  it('REQ-274: an extract() operand is not taken for the table a statement reads', () => {
    expect(tableOf('SELECT pg_backend_pid() AS pid, extract(epoch FROM now())::text')).toBeNull();
    expect(
      tableOf(
        'WITH w AS (SELECT extract(epoch FROM finished_at - started_at) AS ms FROM runs) SELECT * FROM w',
      ),
    ).toBe('runs');
    expect(tableOf('SELECT 1 WHERE id IN (SELECT run_id FROM steps)')).toBe('steps');
    expect(tableOf('SELECT trim(both FROM name) FROM "workflows"')).toBe('workflows');
  });
});
