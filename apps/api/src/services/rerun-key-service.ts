import { triggerDigests } from '../lib/canonical-json.js';
import type { Logger } from '../observability/logger.js';
import { rerunKey } from '../lib/trigger-keys.js';
import { fail, ok, type Result } from './result.js';
import {
  TRIGGER_KEY_WINDOW_SECONDS,
  type QueuedRerun,
  type RerunOptions,
  type TriggerRepositories,
} from './trigger-service.js';

/**
 * Claims a re-run's Idempotency-Key (REQ-230, REQ-229) in the re-run's transaction, before the
 * new run exists, as the manual trigger does (D-317): `null` means this request holds the key
 * and should start `runId`; anything else is the answer, a refusal or the re-run an earlier
 * request with this key and body started. The key is stored under the source run, so it never meets a trigger key or another run's.
 * `tenant` is the re-run's tenant (REQ-384), in the digest as for a trigger, so one tenant's key
 * and body never replay another tenant's re-run.
 */
export async function claimRerunKey(
  repos: TriggerRepositories,
  sourceRunId: string,
  options: RerunOptions & { readonly idempotencyKey: string },
  runId: string,
  tenant: string | null,
  log: Logger,
): Promise<Result<QueuedRerun> | null> {
  if (repos.runs.load === undefined) throw new Error('run loads are not wired');
  if (repos.triggerKeys === undefined) throw new Error('trigger keys are not wired');
  const original = await repos.runs.load(sourceRunId, { keyShare: true });
  // The re-run itself answers a missing run; there is nothing to key.
  if (original === null) return null;
  const [digest] = triggerDigests(
    {
      input: options.input,
      version: options.version,
      acknowledge_repeats: options.acknowledgedRepeats === true ? true : undefined,
    },
    tenant,
  );
  const claim = await repos.triggerKeys.claim({
    workflowId: original.workflowId,
    key: rerunKey(sourceRunId, options.idempotencyKey),
    requestSha256: digest,
    runId,
    windowSeconds: TRIGGER_KEY_WINDOW_SECONDS,
  });
  if (claim.kind === 'claimed') return null;
  if (!claim.requestSha256.equals(digest)) {
    return fail(
      'idempotency_key_reused',
      'Idempotency-Key was already used with a different request body',
    );
  }
  const earlier = await repos.runs.load(claim.runId);
  const workflowVersion = earlier?.workflowVersion;
  if (workflowVersion === undefined || workflowVersion === null) {
    return fail('not_found', `Run ${claim.runId} not found`);
  }
  log.info({ run_id: claim.runId, rerun_of: sourceRunId }, 'rerun replayed');
  return ok({ runId: claim.runId, rerunOf: sourceRunId, workflowVersion, replayed: true });
}
