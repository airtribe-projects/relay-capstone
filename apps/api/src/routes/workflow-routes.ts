import { z } from 'zod';
import {
  DEFAULT_PAGE_SIZE,
  ErrorBody,
  NoBody,
  ProjectId,
  ValidateResponse,
  Workflow,
  WorkflowDefinition,
  WorkflowListQuery,
  WorkflowListResponse,
  WorkflowParams,
} from '@relay/contract';
import type { RouteRegistrar } from '../app.js';
import type { WorkflowController } from '../controllers/workflow-controller.js';
import { toErrorResult } from '../controllers/http-result.js';
import { sendResult } from './send-result.js';
import { auditSourceFor } from './audit-source.js';
import { actorOf } from './auth-prehandler.js';

// Every route can also get the shell's 500 and the database's or the drain's 503.
const always = { 401: ErrorBody, 500: ErrorBody, 503: ErrorBody };
const reads = { ...always, 400: ErrorBody, 404: ErrorBody };
const writes = { ...reads, 409: ErrorBody, 413: ErrorBody, 415: ErrorBody, 422: ErrorBody };

const projectListQuery = WorkflowListQuery.extend({
  project_id: ProjectId.optional().describe(
    'Filter by a project in the active workspace. Requires a session.',
  ),
  include_subprojects: z
    .enum(['true', 'false'])
    .optional()
    .describe('With project_id: also the workflows in its nested projects (REQ-451).'),
});

// A quoted ETag or a bare one; either is the workflow's `updated_at` from the last read or write.
const AT = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z`;
const STORED_AT = new RegExp(`^(?:"(${AT})"|(${AT}))$`);

const RevisionHeaders = z.looseObject({
  'if-match': z
    .string()
    .regex(STORED_AT)
    .optional()
    .describe(
      "The workflow's `updated_at` from the last read or write. When it is no longer current the write is a 409 `revision_conflict`; without it the write goes ahead as before.",
    ),
});

function storedAtOf(header: unknown): string | undefined {
  const m = typeof header === 'string' ? STORED_AT.exec(header) : null;
  return m?.[1] ?? m?.[2];
}

/**
 * Draft and publish lifecycle (AC §1, REQ-002). Platform routes: behind the Bearer check.
 * `revisions` (production only, REQ-323) reads If-Match on PUT and publish, so graded's routes
 * and OpenAPI stay v1's.
 */
export function workflowRoutes(
  controller: WorkflowController,
  projectFilters = false,
  revisions = false,
): RouteRegistrar {
  const headers = revisions ? { headers: RevisionHeaders } : {};
  const expectedOf = (h: Readonly<Record<string, unknown>>): string | undefined =>
    revisions ? storedAtOf(h['if-match']) : undefined;
  return (app) => {
    app.get(
      '/workflows',
      {
        schema: {
          tags: ['workflows'],
          description:
            'Without limit or cursor, every workflow newest first (v1). With either, ' +
            '{ workflows, next_cursor } keyset paged in the same order.' +
            (projectFilters ? ' Filtering by project_id requires a signed-in session.' : ''),
          querystring: projectFilters ? projectListQuery : WorkflowListQuery,
          response: {
            200: WorkflowListResponse,
            400: ErrorBody,
            ...(projectFilters ? { 403: ErrorBody } : {}),
            ...always,
          },
        },
      },
      async (req, reply) => {
        const { limit, cursor } = req.query;
        const projectId =
          projectFilters && 'project_id' in req.query && typeof req.query.project_id === 'string'
            ? req.query.project_id
            : undefined;
        const withSubprojects =
          projectId !== undefined &&
          'include_subprojects' in req.query &&
          req.query.include_subprojects === 'true';
        if (projectId !== undefined && actorOf(req)?.kind !== 'session') {
          return sendResult(
            reply,
            toErrorResult({
              code: 'forbidden',
              message: 'Filtering by project requires a signed-in session',
            }),
          );
        }
        if (limit === undefined && cursor === undefined)
          return sendResult(
            reply,
            projectId === undefined
              ? await controller.list()
              : withSubprojects
                ? await controller.list(projectId, true)
                : await controller.list(projectId),
          );
        return sendResult(
          reply,
          await controller.listPage({
            limit: limit ?? DEFAULT_PAGE_SIZE,
            ...(cursor === undefined ? {} : { cursor }),
            ...(projectId === undefined ? {} : { projectId }),
            ...(withSubprojects ? { withSubprojects } : {}),
          }),
        );
      },
    );
    app.get(
      '/workflows/:workflowId',
      {
        schema: {
          tags: ['workflows'],
          params: WorkflowParams,
          response: { 200: Workflow, ...reads },
        },
      },
      async (req, reply) => sendResult(reply, await controller.get(req.params.workflowId)),
    );
    app.post(
      '/workflows',
      {
        schema: {
          tags: ['workflows'],
          body: WorkflowDefinition,
          response: { 201: Workflow, ...writes },
        },
      },
      async (req, reply) =>
        sendResult(reply, await controller.create(req.body, req.log, auditSourceFor(req))),
    );
    app.put(
      '/workflows/:workflowId',
      {
        schema: {
          tags: ['workflows'],
          params: WorkflowParams,
          ...headers,
          body: WorkflowDefinition,
          response: { 200: Workflow, ...writes },
        },
      },
      async (req, reply) =>
        sendResult(
          reply,
          await controller.update(
            req.params.workflowId,
            req.body,
            req.log,
            auditSourceFor(req),
            expectedOf(req.headers),
          ),
        ),
    );
    app.post(
      '/workflows/:workflowId/publish',
      {
        schema: {
          tags: ['workflows'],
          params: WorkflowParams,
          ...headers,
          body: NoBody,
          response: { 200: Workflow, ...writes },
        },
      },
      async (req, reply) =>
        sendResult(
          reply,
          await controller.publish(
            req.params.workflowId,
            req.log,
            auditSourceFor(req),
            actorOf(req),
            req.ip,
            expectedOf(req.headers),
          ),
        ),
    );
  };
}

/**
 * `POST /workflows/validate` (REQ-222): publish's checks on a definition sent in the body, with no
 * write. Production profile only, so the graded route set and OpenAPI stay v1's (D-316).
 */
export function workflowValidateRoutes(controller: WorkflowController): RouteRegistrar {
  return (app) => {
    app.post(
      '/workflows/validate',
      {
        schema: {
          tags: ['workflows'],
          description:
            "Runs the publish validator on the definition in the body and stores nothing. 200 with `valid`, publish's error details and its warnings; a body that is not a definition is a 400, as on create.",
          body: WorkflowDefinition,
          response: {
            200: ValidateResponse,
            ...always,
            400: ErrorBody,
            403: ErrorBody,
            413: ErrorBody,
            415: ErrorBody,
          },
        },
      },
      async (req, reply) => sendResult(reply, await controller.validate(req.body)),
    );
  };
}
