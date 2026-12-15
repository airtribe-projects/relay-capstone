import {
  Connection,
  ConnectionList,
  ConnectionParams,
  ErrorBody,
  NoBody,
  PutOrgConnectionRequest,
} from '@relay/contract';
import type { RouteRegistrar } from '../app.js';
import type { OrgConnectionController } from '../controllers/org-connection-controller.js';
import { auditSourceFor } from './audit-source.js';
import { actorOf } from './auth-prehandler.js';
import { sendResult } from './send-result.js';

const always = { 401: ErrorBody, 403: ErrorBody, 500: ErrorBody, 503: ErrorBody };
const reads = { ...always, 400: ErrorBody, 404: ErrorBody };
const writes = { ...reads, 413: ErrorBody, 415: ErrorBody };
const tags = ['connections'];
const who =
  'Requires a signed-in session with secrets:manage whose user is an owner or admin of the organization that owns the workspace; API keys are refused.';

/**
 * Org connections (REQ-460 part four): the connections of the org that owns the request's
 * workspace, shared by every workspace in it. Registered only with `RELAY_CONNECTIONS` on, beside
 * the workspace routes, so the graded route set is unchanged.
 */
export function orgConnectionRoutes(controller: OrgConnectionController): RouteRegistrar {
  return (app) => {
    app.put(
      '/org/connections/:name',
      {
        schema: {
          tags,
          description: `Store the org connection's next version; a workspace connection of the same name replaces it in that workspace. ${who}`,
          params: ConnectionParams,
          body: PutOrgConnectionRequest,
          response: { 201: Connection, ...writes, 422: ErrorBody },
        },
      },
      async (req, reply) =>
        sendResult(
          reply,
          await controller.put(
            actorOf(req),
            req.params.name,
            req.body,
            req.log,
            auditSourceFor(req),
          ),
        ),
    );
    app.get(
      '/org/connections',
      {
        schema: {
          tags,
          description: `The org's connections. ${who}`,
          response: { 200: ConnectionList, ...always },
        },
      },
      async (req, reply) => sendResult(reply, await controller.list(actorOf(req))),
    );
    app.get(
      '/org/connections/:name',
      {
        schema: {
          tags,
          description: `One org connection with every version, newest first. ${who}`,
          params: ConnectionParams,
          response: { 200: Connection, ...reads },
        },
      },
      async (req, reply) => sendResult(reply, await controller.get(actorOf(req), req.params.name)),
    );
    for (const [verb, enabled] of [
      ['disable', false],
      ['enable', true],
    ] as const) {
      app.post(
        `/org/connections/:name/${verb}`,
        {
          schema: {
            tags,
            description: `${enabled ? 'Enable' : 'Disable'} the org connection for every workspace that uses it. ${who}`,
            params: ConnectionParams,
            body: NoBody,
            response: { 200: Connection, ...writes },
          },
        },
        async (req, reply) =>
          sendResult(
            reply,
            await controller.setEnabled(
              actorOf(req),
              req.params.name,
              enabled,
              req.log,
              auditSourceFor(req),
            ),
          ),
      );
    }
  };
}
