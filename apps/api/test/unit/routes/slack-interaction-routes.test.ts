import { Writable } from 'node:stream';
import { pino } from 'pino';
import { SLACK_APPROVE_ACTION } from '@relay/contract';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApi, type RelayFastify } from '../../../src/app.js';
import { loadApiConfig } from '../../../src/config.js';
import { signSlackRequest } from '../../../src/lib/slack-signature.js';
import { slackInteractionRoutes } from '../../../src/routes/slack-interaction-routes.js';
import type { SlackReply } from '../../../src/services/slack-interaction-service.js';

const config = loadApiConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://relay:relay@localhost:5432/relay',
  RELAY_DEMO_TOKEN: 't'.repeat(43),
});
const SECRET = 'slack-signing-secret';
const LogLine = z.object({ msg: z.string() });

let app: RelayFastify | undefined;
afterEach(async () => {
  await app?.close();
});

function pressBody(): string {
  const payload = {
    type: 'block_actions',
    team: { id: 'T0TEAM', domain: 'acme' },
    user: { id: 'U0ANA', username: 'ana.lima', team_id: 'T0TEAM' },
    response_url: 'https://hooks.slack.com/actions/T0TEAM/1/abc',
    actions: [
      {
        action_id: SLACK_APPROVE_ACTION,
        block_id: 'relay_decide',
        value: JSON.stringify({ r: 'run_slow', n: 'gate', s: 1 }),
      },
    ],
  };
  return new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
}

function signedPress(target: RelayFastify) {
  const raw = pressBody();
  const at = Math.floor(Date.now() / 1_000);
  return target.inject({
    method: 'POST',
    url: '/integrations/slack/interactions',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-slack-request-timestamp': String(at),
      'x-slack-signature': signSlackRequest(SECRET, at, raw),
    },
    payload: raw,
  });
}

/** An api whose log lines land in `lines`, with the press and reply the test hands it. */
function apiWith(
  press: () => Promise<SlackReply>,
  respond: (reply: SlackReply) => Promise<void>,
  lines: string[] = [],
): RelayFastify {
  const sink = new Writable({
    write(chunk: Buffer, _enc, cb) {
      lines.push(LogLine.parse(JSON.parse(chunk.toString('utf8'))).msg);
      cb();
    },
  });
  return buildApi(config, {
    logger: pino({ level: 'error' }, sink),
    platformRoutes: [],
    publicRoutes: [
      slackInteractionRoutes({
        controller: { press },
        signingSecret: SECRET,
        respond: (_url, reply) => respond(reply),
      }),
    ],
  });
}

describe('slack interaction route', () => {
  it('REQ-461: closing the api waits for a press already acknowledged, and its reply', async () => {
    let decide: ((reply: SlackReply) => void) | undefined;
    const replies: SlackReply[] = [];
    const api = apiWith(
      () =>
        new Promise<SlackReply>((resolve) => {
          decide = resolve;
        }),
      (reply) => {
        replies.push(reply);
        return Promise.resolve();
      },
    );
    expect((await signedPress(api)).statusCode).toBe(200);
    let closed = false;
    const closing = api.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(closed).toBe(false);
    decide?.({ kind: 'final', text: 'Approved' });
    await closing;
    expect(replies).toEqual([{ kind: 'final', text: 'Approved' }]);
  });

  it('REQ-461: a failed decision and a failed reply log different lines', async () => {
    const lines: string[] = [];
    const failedPress = apiWith(
      () => Promise.reject(new Error('pool closed')),
      () => Promise.resolve(),
      lines,
    );
    expect((await signedPress(failedPress)).statusCode).toBe(200);
    await failedPress.close();
    const failedReply = apiWith(
      () => Promise.resolve({ kind: 'final', text: 'Approved' }),
      () => Promise.reject(new Error('hooks.slack.com unreachable')),
      lines,
    );
    expect((await signedPress(failedReply)).statusCode).toBe(200);
    await failedReply.close();
    expect(lines).toEqual(['slack press failed', 'slack reply failed']);
  });

  it('REQ-461: a press is acknowledged before a slow decision finishes, and the reply follows', async () => {
    let decide: ((reply: SlackReply) => void) | undefined;
    const replies: SlackReply[] = [];
    app = buildApi(config, {
      logger: pino({ level: 'silent' }),
      platformRoutes: [],
      publicRoutes: [
        slackInteractionRoutes({
          controller: {
            press: () =>
              new Promise<SlackReply>((resolve) => {
                decide = resolve;
              }),
          },
          signingSecret: SECRET,
          respond: (_url, reply) => {
            replies.push(reply);
            return Promise.resolve();
          },
        }),
      ],
    });
    const raw = pressBody();
    const at = Math.floor(Date.now() / 1_000);
    const res = await app.inject({
      method: 'POST',
      url: '/integrations/slack/interactions',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-slack-request-timestamp': String(at),
        'x-slack-signature': signSlackRequest(SECRET, at, raw),
      },
      payload: raw,
    });
    expect(res.statusCode).toBe(200);
    expect(replies).toEqual([]);
    decide?.({ kind: 'final', text: 'Approved' });
    await expect.poll(() => replies).toEqual([{ kind: 'final', text: 'Approved' }]);
  });
});
