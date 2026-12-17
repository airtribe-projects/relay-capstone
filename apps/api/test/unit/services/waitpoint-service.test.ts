import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import type { NewAuditEvent, Waitpoint } from '@relay/db';
import { TEST_SOURCE } from '../../support/audit-fakes.js';
import {
  createWaitpointService,
  type WaitpointRepositories,
} from '../../../src/services/waitpoint-service.js';

const log = pino({ level: 'silent' });

const waitpoint = (runId: string): Waitpoint => ({
  id: `wpt_${runId}`,
  runId,
  nodeId: 'wait',
  stepSeq: 1,
  event: 'customer.reply',
  key: 'ord_1',
  status: 'received',
  payload: null,
  deadlineAt: new Date(0),
  settledAt: new Date(0),
  createdAt: new Date(0),
  kind: 'event',
});

/** Runs the read sees as pending; `lost` ones settled (timeout, cancel, another delivery) since. */
function repos(opts: {
  readonly pending: readonly string[];
  readonly lost?: readonly string[];
  readonly calls: string[];
  readonly audited?: NewAuditEvent[];
}): WaitpointRepositories {
  const { calls } = opts;
  return {
    waitpoints: {
      pendingWaits: (_event, _key, limit) => {
        calls.push(`read:${String(limit)}`);
        return Promise.resolve(
          opts.pending.slice(0, limit).map((runId) => ({ id: `wpt_${runId}`, runId })),
        );
      },
      findRunId: () => Promise.resolve(null),
      completeById: (id) => {
        const runId = id.slice('wpt_'.length);
        calls.push(`receive:${runId}`);
        return Promise.resolve(
          opts.lost?.includes(runId) === true
            ? { kind: 'not_pending', exists: true }
            : { kind: 'received', waitpoint: waitpoint(runId) },
        );
      },
    },
    jobs: {
      lockForUpdate: (runId) => {
        calls.push(`lock:${runId}`);
        return Promise.resolve(null);
      },
      makeDueNow: (runId) => {
        calls.push(`due:${runId}`);
        return Promise.resolve(true);
      },
    },
    audit: {
      append: (event) => {
        calls.push(`audit:${event.targetId ?? ''}`);
        opts.audited?.push(event);
        return Promise.resolve();
      },
    },
  };
}

const uowOf = (r: WaitpointRepositories) => ({
  transaction: <T>(fn: (x: WaitpointRepositories) => Promise<T>) => fn(r),
});

const input = { name: 'customer.reply', key: 'ord_1', payload: { secret: 'x' } };

describe('waitpoint service', () => {
  it('REQ-284: a run that settled between the read and its lock is left out, and nothing else is written for it', async () => {
    const calls: string[] = [];
    const service = createWaitpointService({
      uow: uowOf(repos({ pending: ['run_a', 'run_b', 'run_c'], lost: ['run_b'], calls })),
      maxDeliveries: 10,
    });
    const res = await service.deliver(input, log, TEST_SOURCE);
    expect(res.ok && res.value.delivered.map((w) => w.runId)).toEqual(['run_a', 'run_c']);
    expect(calls).toEqual([
      'read:11',
      'lock:run_a',
      'receive:run_a',
      'due:run_a',
      'audit:wpt_run_a',
      'lock:run_b',
      'receive:run_b',
      'lock:run_c',
      'receive:run_c',
      'due:run_c',
      'audit:wpt_run_c',
    ]);
  });

  it('REQ-284: the read asks for one past the cap, so it can say the delivery was cut short', async () => {
    const calls: string[] = [];
    const service = createWaitpointService({
      uow: uowOf(repos({ pending: ['run_a', 'run_b', 'run_c'], calls })),
      maxDeliveries: 2,
    });
    const res = await service.deliver(input, log, TEST_SOURCE);
    expect(res.ok && res.value.truncated).toBe(true);
    expect(res.ok && res.value.delivered).toHaveLength(2);
    expect(calls).not.toContain('lock:run_c');
  });

  it('REQ-284: the audit row names the run, node and event but never the payload', async () => {
    const audited: NewAuditEvent[] = [];
    const service = createWaitpointService({
      uow: uowOf(repos({ pending: ['run_a'], calls: [], audited })),
      maxDeliveries: 10,
    });
    await service.deliver(input, log, TEST_SOURCE);
    expect(audited).toHaveLength(1);
    expect(audited[0]?.summary).toEqual({ run_id: 'run_a', node_id: 'wait', event: input.name });
    expect(JSON.stringify(audited)).not.toContain('secret');
  });

  it('REQ-284: a delivery whose scanned wait settled meanwhile does not take the next wait of the same run', async () => {
    const calls: string[] = [];
    const base = repos({ pending: ['run_a'], calls });
    // The scan saw wpt_first; another delivery settled it and the run parked again at wpt_next
    // on the same event and key before this delivery took the job lock.
    const next: Waitpoint = { ...waitpoint('run_a'), id: 'wpt_next', stepSeq: 2 };
    const raced: WaitpointRepositories = {
      ...base,
      waitpoints: {
        ...base.waitpoints,
        pendingWaits: () => Promise.resolve([{ id: 'wpt_first', runId: 'run_a' }]),
        completeById: (id) =>
          Promise.resolve(
            id === 'wpt_next'
              ? { kind: 'received', waitpoint: next }
              : { kind: 'not_pending', exists: true },
          ),
      },
    };
    const service = createWaitpointService({ uow: uowOf(raced), maxDeliveries: 10 });
    const res = await service.deliver(input, log, TEST_SOURCE);
    expect(res.ok && res.value.delivered).toEqual([]);
    expect(calls).not.toContain('due:run_a');
  });
});
