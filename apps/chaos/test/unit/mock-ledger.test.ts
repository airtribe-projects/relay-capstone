import { describe, expect, it } from 'vitest';
import { pgMockLedger, type LedgerEntry } from '../../src/mock-ledger.js';

// REQ-574: the ledger's key reservation, with the prune racing it; the real SQL runs in the
// integration suite, this pins the order of statements around a row that vanishes between them.
const entry: LedgerEntry = {
  idempotencyKey: 'run_1:pr',
  method: 'POST',
  path: '/repos/acme/app/pulls',
  request: { title: 't' },
  status: 201,
  body: { number: 7 },
  sample: 'opens a pull request',
};

describe('REQ-574: the mock GitHub ledger', () => {
  it('REQ-574: a key whose old row is pruned between the insert and the read is reserved again', async () => {
    const seen: string[] = [];
    const db = {
      query(text: string) {
        const verb = text.trim().split(/\s+/)[0] ?? '';
        seen.push(verb);
        // The first insert meets the expired row; the prune deletes it before the read.
        const inserts = seen.filter((v) => v === 'INSERT').length;
        return Promise.resolve({ rows: [], rowCount: verb === 'INSERT' && inserts > 1 ? 1 : 0 });
      },
    };
    expect(await pgMockLedger(db).record(entry)).toEqual({ kind: 'stored' });
    expect(seen).toEqual(['INSERT', 'SELECT', 'INSERT']);
  });
});
