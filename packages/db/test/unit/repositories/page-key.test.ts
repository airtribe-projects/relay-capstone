import { describe, expect, it } from 'vitest';
import { toEvalRunPageKey, toWorkflowPageKey } from '@relay/db';

const AT = '2026-11-01T10:00:00.000000Z';

describe('page keys', () => {
  it('REQ-225: a workflow or eval-run cursor id with a NUL is refused, not sent to Postgres', () => {
    expect(toWorkflowPageKey(AT, 'wf\u0000x')).toBeNull();
    expect(toWorkflowPageKey(AT, 'wf x')).not.toBeNull();
  });

  it('REQ-283: an eval-run cursor id must be a stored run id', () => {
    const id = 'evr_0b5c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d';
    expect(toEvalRunPageKey(AT, id)).toEqual({ createdAt: AT, id });
    expect(toEvalRunPageKey(AT, 'x')).toBeNull();
    expect(toEvalRunPageKey(AT, `${id}\u0000`)).toBeNull();
  });
});
