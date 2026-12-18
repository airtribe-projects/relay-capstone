import { QueryClient, type QueryKey } from '@tanstack/react-query';
import type { RunEventTarget } from '@relay/contract/event-stream';
import { describe, expect, it } from 'vitest';
import { affectedRunQuery } from '../../../src/app/live.js';
import { queryKeys } from '../../../src/hooks/query-keys.js';

const target: RunEventTarget = {
  run_id: 'run_1',
  workflow_id: 'wf_a',
  from_status: 'queued',
  to_status: 'running',
};

describe('live event invalidation', () => {
  it("REQ-253b: a run event refreshes its workflow's Recent runs, and a full refresh refreshes them all", () => {
    const client = new QueryClient();
    const recent = (id: string) => {
      const queryKey: QueryKey = queryKeys.workflowRecentRuns(id);
      return client.getQueryCache().build(client, { queryKey });
    };
    expect(affectedRunQuery(recent('wf_a'), target)).toBe(true);
    expect(affectedRunQuery(recent('wf_b'), target)).toBe(false);
    expect(affectedRunQuery(recent('wf_b'), undefined)).toBe(true);
  });

  it("REQ-285: a called run's event refreshes the run page that lists it", () => {
    const client = new QueryClient();
    const queryKey: QueryKey = queryKeys.run('run_parent');
    const parent = client.getQueryCache().build(client, { queryKey });
    expect(affectedRunQuery(parent, target)).toBe(false);
    parent.setData({
      run_id: 'run_parent',
      status: 'failed',
      child_runs: [{ run_id: 'run_1', step_seq: 1, workflow_id: 'wf_a', status: 'running' }],
    });
    expect(affectedRunQuery(parent, target)).toBe(true);
    expect(affectedRunQuery(parent, { ...target, run_id: 'run_2' })).toBe(false);
  });
});
