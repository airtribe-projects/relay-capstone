import { ErrorBody, RerunPreview, RerunRequest, RerunResponse, RunParams } from '@relay/contract';
import { z } from 'zod';
import type { RouteRegistrar } from '../app.js';
import type { RerunController } from '../controllers/rerun-controller.js';
import { actorOf } from './auth-prehandler.js';
import { auditSourceFor } from './audit-source.js';
import { sendResult } from './send-result.js';
import { joinedHeader } from './trigger-routes.js';

/** The re-run's Idempotency-Key, for the document (REQ-230); loose, so nothing is stripped. */
const RerunKeyHeaders = z.looseObject({
  'idempotency-key': z
    .union([z.string(), z.array(z.string())])
    .optional()
    .describe(
      '1 to 255 visible ASCII characters (0x21-0x7E); anything else is a 400. Scoped to this source run: the same key and body within 24 hours return the first re-run with `Idempotent-Replayed: true` and start nothing; the same key with another body is a 422 `idempotency_key_reused`.',
    ),
});

/** Added to the re-run description when the input check is on (REQ-622, D-3424). */
const INPUT_CHECK_NOTE =
  " Input that doesn't match the `usage.input_schema` of the version the re-run serves, the replacement or the original, is refused with 422 `input_invalid`, naming the first field that fails as `trigger.body.<field>`, and starts nothing.";

/**
 * Re-run as a new run (REQ-230, D-326). Production profile only, so the graded route set and
 * OpenAPI stay v1's. The body must say `confirm: true`.
 */
export function rerunRoutes(
  controller: RerunController,
  opts: {
    /** RELAY_WORKFLOW_USAGE: the input is checked against input_schema (REQ-622). */
    readonly inputCheck?: boolean;
    /** RELAY_TRIGGER_IDEMPOTENCY: the key is honoured, so the document may promise a replay. */
    readonly idempotencyKeys?: boolean;
  } = {},
): RouteRegistrar {
  const check = opts.inputCheck === true ? INPUT_CHECK_NOTE : '';
  const keys = opts.idempotencyKeys === true;
  return (app) => {
    app.get(
      '/runs/:runId/rerun/preview',
      {
        schema: {
          tags: ['runs'],
          description:
            'Previews side effects and approval gates from a finished source run without starting a re-run.',
          params: RunParams,
          response: {
            200: RerunPreview,
            400: ErrorBody,
            401: ErrorBody,
            403: ErrorBody,
            404: ErrorBody,
            409: ErrorBody,
            429: ErrorBody,
            500: ErrorBody,
            503: ErrorBody,
          },
        },
      },
      async (req, reply) => {
        if (actorOf(req)?.kind === 'demo_token') {
          reply.callNotFound();
          return reply;
        }
        return sendResult(reply, await controller.preview(req.params.runId));
      },
    );
    app.post(
      '/runs/:runId/rerun',
      {
        schema: {
          tags: ['runs'],
          description:
            'Starts a finished run again as a new run with its own id: new step keys, fresh ' +
            'approvals, and the original never reopens. Input is reused unless `input` is ' +
            "given; `version` is the original run's (default) or the current one. Side effects " +
            'the original made may happen again.' +
            (keys ? ' Send `Idempotency-Key` to make a retry safe.' : '') +
            check,
          params: RunParams,
          ...(keys ? { headers: RerunKeyHeaders } : {}),
          body: RerunRequest,
          response: {
            202: RerunResponse,
            400: ErrorBody,
            401: ErrorBody,
            403: ErrorBody,
            404: ErrorBody,
            409: ErrorBody,
            413: ErrorBody,
            415: ErrorBody,
            422: ErrorBody,
            429: ErrorBody,
            500: ErrorBody,
            503: ErrorBody,
          },
        },
      },
      async (req, reply) =>
        sendResult(
          reply,
          await controller.rerun(
            req.params.runId,
            req.body,
            req.log,
            auditSourceFor(req),
            joinedHeader(req.headers['idempotency-key']),
          ),
        ),
    );
  };
}
