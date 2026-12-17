import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type {
  AiRunKeyRepository,
  ConnectionReader,
  OrgConnectionReader,
  RunState,
  SecretReader,
  UnitOfWork,
} from '@relay/db';
import {
  AGENT_TOOL_STEP,
  loadCatalog,
  WorkspaceKeyShreddedError,
  type NodeDef,
  type PlannedStep,
  type SecretCipher,
  type WorkflowDefinition,
} from '@relay/engine';
import { createConnectionResolver } from '../../../src/services/connection-resolver.js';
import { createRunKeyResolver, type RunKeyReads } from '../../../src/services/run-key-resolver.js';
import { createSecretResolver } from '../../../src/services/secret-resolver.js';

const catalog = loadCatalog(
  JSON.parse(
    readFileSync(new URL('../../../../../pack/data/node_catalog.json', import.meta.url), 'utf8'),
  ),
);
const WS = 'ws_shredded';

const call = (headers: Record<string, unknown>): NodeDef => ({
  id: 'call',
  type: 'http_request',
  params: { method: 'POST', url: 'https://api.example.test/charge', headers },
  next: null,
});

const definition = (node: NodeDef): WorkflowDefinition => ({
  id: 'wf_shred',
  name: 'Shredded',
  trigger: { type: 'manual' },
  entry: 'call',
  limits: { max_steps: 5 },
  nodes: [node],
});

const runOf = (node: NodeDef, pins: Partial<RunState>): RunState => ({
  id: 'run_shred',
  workflowId: 'wf_shred',
  status: 'running',
  snapshot: definition(node),
  triggerType: 'manual',
  input: {},
  currentNodeId: 'call',
  stepsExecuted: 0,
  aiTokensUsed: 0,
  error: null,
  cancelRequestedAt: null,
  reclaimCount: 0,
  traceId: null,
  traceParent: null,
  createdAt: new Date(0),
  startedAt: null,
  finishedAt: null,
  workspaceId: WS,
  secretPins: {},
  ...pins,
});

const plannedOf = (node: NodeDef): PlannedStep => ({
  runId: 'run_shred',
  stepSeq: 1,
  node,
  nodeType: 'http_request',
  spec: catalog.node('http_request'),
  isSideEffect: true,
  idempotencyKey: 'run_shred:1',
  input: { ...node.params },
});

const unopened = (): Promise<never> => Promise.reject(new Error('nothing should open'));
const cipher: SecretCipher = {
  currentKekId: '0123456789abcdef',
  newKey: unopened,
  unwrap: unopened,
  rewrap: unopened,
  seal: () => {
    throw new Error('nothing should seal');
  },
  open: () => {
    throw new Error('nothing should open');
  },
};

const shredded = (): Promise<never> => Promise.reject(new WorkspaceKeyShreddedError(WS));
const secretReads: SecretReader = { key: shredded, version: () => Promise.resolve(null) };

describe('a crypto-shredded key fails the step permanently (REQ-763)', () => {
  it('REQ-763: a secret reference in a shredded workspace fails permanently instead of escaping as an error', async () => {
    const node = call({ Authorization: { $secret: 'TOKEN' } });
    const uow: UnitOfWork<{ readonly secretReads: SecretReader }> = {
      transaction: (fn) => fn({ secretReads }),
    };
    const got = await createSecretResolver({ uow, cipher }).materialize(
      runOf(node, { secretPins: { TOKEN: 1 } }),
      plannedOf(node),
    );
    expect(got).toMatchObject({
      ok: false,
      result: { class: 'permanent', error: { code: 'secret_unavailable' } },
    });
  });

  it('REQ-763: a workspace or org connection whose key was shredded fails permanently', async () => {
    const connectionReads: ConnectionReader = { version: () => Promise.resolve(null) };
    const orgConnectionReads: OrgConnectionReader = {
      key: shredded,
      version: () => Promise.resolve(null),
    };
    const uow: UnitOfWork<{
      readonly secretReads: SecretReader;
      readonly connectionReads: ConnectionReader;
      readonly orgConnectionReads: OrgConnectionReader;
    }> = { transaction: (fn) => fn({ secretReads, connectionReads, orgConnectionReads }) };
    const resolver = createConnectionResolver({ uow, cipher });
    const node = call({ Authorization: { $connection: 'billing' } });
    for (const pins of [{ connectionPins: { billing: 1 } }, { orgConnectionPins: { billing: 1 } }])
      expect(
        await resolver.materialize(
          runOf(node, pins),
          plannedOf(node),
          new AbortController().signal,
        ),
      ).toMatchObject({
        ok: false,
        result: { class: 'permanent', error: { code: 'secret_unavailable' } },
      });
  });

  it('REQ-763: an agent MCP call in a shredded workspace fails permanently', async () => {
    const connectionReads: ConnectionReader = { version: () => Promise.resolve(null) };
    const uow: UnitOfWork<{
      readonly secretReads: SecretReader;
      readonly connectionReads: ConnectionReader;
    }> = { transaction: (fn) => fn({ secretReads, connectionReads }) };
    const node = call({});
    const planned: PlannedStep = {
      ...plannedOf(node),
      nodeType: AGENT_TOOL_STEP,
      input: { mcp: { connection: 'docs', tool: 'search' } },
    };
    expect(
      await createConnectionResolver({ uow, cipher }).materialize(
        runOf(node, { connectionPins: { docs: 1 } }),
        planned,
        new AbortController().signal,
      ),
    ).toMatchObject({
      ok: false,
      result: { class: 'permanent', error: { code: 'secret_unavailable' } },
    });
  });

  it('REQ-763: a routed run key in a shredded workspace is a permanent ai_run_key_missing', async () => {
    const runKeyReads: RunKeyReads['runKeyReads'] = (): Pick<AiRunKeyRepository, 'readSealed'> => ({
      readSealed: () =>
        Promise.resolve({
          keyId: 'key_1',
          generation: 1,
          mintedAt: new Date(0),
          ciphertext: Buffer.alloc(1),
        }),
    });
    const uow: UnitOfWork<RunKeyReads> = {
      transaction: (fn) => fn({ secretReads, runKeyReads }),
    };
    expect(await createRunKeyResolver({ uow, cipher }).open(WS)).toMatchObject({
      ok: false,
      result: { class: 'permanent', error: { code: 'ai_run_key_missing' } },
    });
  });

  it('REQ-763: a database failure on the key read still propagates', async () => {
    const down = new Error('connection reset');
    const uow: UnitOfWork<{ readonly secretReads: SecretReader }> = {
      transaction: (fn) =>
        fn({
          secretReads: { key: () => Promise.reject(down), version: () => Promise.resolve(null) },
        }),
    };
    const node = call({ Authorization: { $secret: 'TOKEN' } });
    await expect(
      createSecretResolver({ uow, cipher }).materialize(
        runOf(node, { secretPins: { TOKEN: 1 } }),
        plannedOf(node),
      ),
    ).rejects.toBe(down);
  });
});
