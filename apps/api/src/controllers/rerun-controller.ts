import type { ErrorBody, RerunPreview, RerunRequest, RerunResponse } from '@relay/contract';
import type { AuditSource } from '../lib/audit-source.js';
import { IDEMPOTENCY_KEY_SHAPE } from '../lib/trigger-keys.js';
import type { Logger } from '../observability/logger.js';
import type { Result } from '../services/result.js';
import type { TriggerService } from '../services/trigger-service.js';
import { SUCCESS_STATUS, toErrorResult, type HttpResult } from './http-result.js';

/** Re-run a finished run (REQ-230) or preview its impact (REQ-368). */
export interface RerunController {
  preview(runId: string): Promise<HttpResult<RerunPreview | ErrorBody>>;
  rerun(
    runId: string,
    body: RerunRequest,
    log: Logger,
    source: AuditSource,
    /** The raw header; read only when RELAY_TRIGGER_IDEMPOTENCY is on (REQ-229). */
    idempotencyKey?: string,
  ): Promise<HttpResult<RerunResponse | ErrorBody>>;
}

export function createRerunController(
  service: Pick<TriggerService, 'rerun'>,
  preview: (runId: string) => Promise<Result<RerunPreview>>,
  opts: { readonly idempotencyKeys?: boolean } = {},
): RerunController {
  return {
    async preview(runId) {
      const res = await preview(runId);
      return res.ok
        ? { status: SUCCESS_STATUS.rerunPreview, body: res.value }
        : toErrorResult(res.error);
    },
    async rerun(runId, body, log, source, idempotencyKey) {
      const key = opts.idempotencyKeys === true ? idempotencyKey : undefined;
      if (key !== undefined && !IDEMPOTENCY_KEY_SHAPE.test(key)) {
        const message = 'must be 1 to 255 visible ASCII characters';
        return toErrorResult({
          code: 'invalid_request',
          message: 'Idempotency-Key must be 1 to 255 visible ASCII characters with no spaces',
          details: [{ code: 'invalid_request', path: 'headers.idempotency-key', message }],
        });
      }
      const res = await service.rerun(
        runId,
        {
          version: body.version,
          ...(body.input === undefined ? {} : { input: body.input }),
          ...(body.acknowledge_repeats === true ? { acknowledgedRepeats: true } : {}),
          ...(key === undefined ? {} : { idempotencyKey: key }),
        },
        log,
        source,
      );
      if (!res.ok) return toErrorResult(res.error);
      return {
        status: SUCCESS_STATUS.rerun,
        body: {
          run_id: res.value.runId,
          status: 'queued',
          rerun_of: res.value.rerunOf,
          workflow_version: res.value.workflowVersion,
        },
        // The replay is the first answer again; the header tells them apart.
        ...(res.value.replayed === true ? { headers: { 'idempotent-replayed': 'true' } } : {}),
      };
    },
  };
}
