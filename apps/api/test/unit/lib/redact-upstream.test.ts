import { describe, expect, it } from 'vitest';
import { REDACTED } from '@relay/contract';
import type { WorkflowDefinition } from '@relay/engine';
import { keepDraftSecrets, restoreRedacted } from '../../../src/lib/redact.js';

const SEED = 'https://seed.example/start';
const CONFIG = 'https://config.example/where';

// seed -> config -> call: call's URL is whatever config returns, and config's URL reads seed.
const definition = (
  auth: unknown,
  configUrl = CONFIG,
  seedUrl = SEED,
  configAuth?: unknown,
): WorkflowDefinition => ({
  id: 'wf_up',
  name: 'Upstream',
  trigger: { type: 'manual' },
  entry: 'seed',
  limits: { max_steps: 5 },
  nodes: [
    { id: 'seed', type: 'http_request', params: { method: 'GET', url: seedUrl }, next: 'config' },
    {
      id: 'config',
      type: 'http_request',
      params: {
        method: 'GET',
        url: `${configUrl}?from={{nodes.seed.output.body.id}}`,
        ...(configAuth === undefined ? {} : { headers: { Authorization: configAuth } }),
      },
      next: 'call',
    },
    {
      id: 'call',
      type: 'http_request',
      params: {
        method: 'POST',
        url: '{{nodes.config.output.body.url}}',
        headers: { Authorization: auth },
      },
      next: null,
    },
  ],
});

describe('a kept credential follows its resolved destination (REQ-045)', () => {
  it('REQ-045: a PUT keeps a templated-URL credential only while the nodes its URL reads are unchanged', () => {
    const kept = restoreRedacted(definition(REDACTED), definition('Bearer tok'));
    expect(kept.ok && kept.definition.nodes[2]?.params?.['headers']).toEqual({
      Authorization: 'Bearer tok',
    });
    for (const edited of [
      definition(REDACTED, 'https://attacker.example/where'),
      definition(REDACTED, CONFIG, 'https://attacker.example/start'),
    ]) {
      expect(restoreRedacted(edited, definition('Bearer tok'))).toMatchObject({
        ok: false,
        path: 'body.nodes.2.params.headers.Authorization',
      });
    }
  });

  it('REQ-314: a draft save keeps a templated-URL credential only while the nodes its URL reads are unchanged', () => {
    const draft = (auth: unknown, configUrl = CONFIG, seedUrl = SEED): Record<string, unknown> => ({
      ...definition(auth, configUrl, seedUrl),
    });
    expect(keepDraftSecrets(draft(REDACTED), draft('Bearer tok'))).toEqual(draft('Bearer tok'));
    for (const edited of [
      draft(REDACTED, 'https://attacker.example/where'),
      draft(REDACTED, CONFIG, 'https://attacker.example/start'),
    ]) {
      expect(keepDraftSecrets(edited, draft('Bearer tok'))).toEqual(edited);
    }
  });

  // The config node's response picks the URL, so a new credential there can point it anywhere.
  const swaps: readonly (readonly [string, unknown])[] = [
    ['a new literal', 'Bearer attacker'],
    ['a swapped $secret reference', { $secret: 'ATTACKER' }],
  ];

  for (const [variant, configAuth] of swaps) {
    it(`REQ-045: a PUT refuses to keep a templated-URL credential when an upstream node's credential header is ${variant}`, () => {
      const stored = definition('Bearer tok', CONFIG, SEED, { $secret: 'CFG' });
      const unchanged = restoreRedacted(definition(REDACTED, CONFIG, SEED, REDACTED), stored);
      expect(unchanged.ok && unchanged.definition.nodes[2]?.params?.['headers']).toEqual({
        Authorization: 'Bearer tok',
      });
      expect(restoreRedacted(definition(REDACTED, CONFIG, SEED, configAuth), stored)).toMatchObject(
        { ok: false, path: 'body.nodes.2.params.headers.Authorization' },
      );
    });

    it(`REQ-314: a draft save does not keep a templated-URL credential when an upstream node's credential header is ${variant}`, () => {
      const draft = (auth: unknown, configAuth: unknown): Record<string, unknown> => ({
        ...definition(auth, CONFIG, SEED, configAuth),
      });
      const prev = draft('Bearer tok', { $secret: 'CFG' });
      expect(keepDraftSecrets(draft(REDACTED, REDACTED), prev)).toEqual(
        draft('Bearer tok', { $secret: 'CFG' }),
      );
      const edited = draft(REDACTED, configAuth);
      expect(keepDraftSecrets(edited, prev)).toEqual(edited);
    });
  }
});
