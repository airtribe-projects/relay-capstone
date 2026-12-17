import type { Repositories, StepRecord, UnitOfWork } from '@relay/db';
import { DomainError, type Lease, type OpenStep } from '@relay/engine';
import type { RunHandlerContext } from './run-handler.js';

/** The engine's view of the run's open row, with the input it stored (D-3460). */
export function toOpenStep(
  row: {
    readonly stepSeq: number;
    readonly nodeId: string;
    readonly nodeType: string;
    readonly status: OpenStep['status'];
    readonly idempotencyKey: string | null;
    readonly attempt: number;
  },
  steps: readonly StepRecord[],
): OpenStep {
  // A resume refuses to send other arguments than the row recorded for its key or approval.
  const stored = steps.find((s) => s.stepSeq === row.stepSeq)?.resolvedInput;
  return {
    stepSeq: row.stepSeq,
    nodeId: row.nodeId,
    nodeType: row.nodeType,
    status: row.status,
    idempotencyKey: row.idempotencyKey,
    attempt: row.attempt,
    ...(stored === undefined || stored === null ? {} : { input: stored }),
  };
}

/**
 * The executor's `pinPayload` for a keyed row: one short fenced transaction, after the fetch and
 * before the send, so no transaction is open across either call (D-022, D-3460).
 */
export function payloadPin(
  uow: UnitOfWork<Repositories>,
  lease: Lease,
  stepSeq: number,
  exclusive: RunHandlerContext['exclusive'],
): (digest: string) => Promise<string> {
  return async (digest) => {
    const read = await exclusive(() =>
      uow.transaction(async (repos) => {
        await repos.jobs.fence(lease);
        return { ok: true, held: await repos.steps.pinPayload(lease, stepSeq, digest) };
      }),
    );
    // The row was written dispatching under this lease just before the executor ran.
    if (read.held === null) {
      throw new DomainError('unreachable', `step ${String(stepSeq)} is not dispatching`);
    }
    return read.held;
  };
}
