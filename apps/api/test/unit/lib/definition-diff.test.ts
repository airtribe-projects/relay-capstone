import { describe, expect, it } from 'vitest';
import type { WorkflowDefinition } from '@relay/engine';
import { diffDefinitions } from '../../../src/lib/definition-diff.js';

const base: WorkflowDefinition = {
  id: 'wf_d',
  name: 'Diff',
  trigger: { type: 'webhook', secret: 'whsec_old' },
  entry: 'a',
  limits: { max_steps: 5, timeout_seconds: 60, max_ai_tokens: 0 },
  nodes: [
    { id: 'a', type: 'notify', params: { channel: 'chat', to: '#x', message: 'hi' }, next: 'b' },
    { id: 'b', type: 'delay', params: { seconds: 1 }, next: null },
  ],
};

describe('definition diff', () => {
  it('REQ-221: equal definitions, and a reordered node list, have no changes', () => {
    expect(diffDefinitions(base, base)).toEqual([]);
    expect(diffDefinitions(base, { ...base, nodes: [...base.nodes].reverse() })).toEqual([]);
  });

  it('REQ-221: added, removed and changed values are listed by path with nodes keyed by id', () => {
    const [a] = base.nodes;
    if (a === undefined) throw new Error('fixture');
    const to: WorkflowDefinition = {
      ...base,
      name: 'Renamed',
      limits: { ...base.limits, max_steps: 9 },
      nodes: [
        { ...a, params: { ...a.params, message: 'bye' }, next: 'c' },
        { id: 'c', type: 'delay', params: { seconds: 2 }, next: null },
      ],
    };
    expect(diffDefinitions(base, to)).toEqual([
      { path: ['limits', 'max_steps'], kind: 'changed', before: 5, after: 9 },
      { path: ['name'], kind: 'changed', before: 'Diff', after: 'Renamed' },
      { path: ['nodes', 'a', 'next'], kind: 'changed', before: 'b', after: 'c' },
      { path: ['nodes', 'a', 'params', 'message'], kind: 'changed', before: 'hi', after: 'bye' },
      {
        path: ['nodes', 'b'],
        kind: 'removed',
        before: { id: 'b', type: 'delay', params: { seconds: 1 }, next: null },
      },
      {
        path: ['nodes', 'c'],
        kind: 'added',
        after: { id: 'c', type: 'delay', params: { seconds: 2 }, next: null },
      },
    ]);
  });

  it('REQ-221, REQ-045: a changed secret or credential header shows as changed, never its value', () => {
    const withHeader = (auth: string): WorkflowDefinition => ({
      ...base,
      nodes: [
        {
          id: 'a',
          type: 'http_request',
          params: { method: 'GET', url: 'https://x.test', headers: { authorization: auth } },
          next: null,
        },
      ],
    });
    const changes = diffDefinitions(
      { ...withHeader('Bearer one') },
      { ...withHeader('Bearer two'), trigger: { type: 'webhook', secret: 'whsec_new' } },
    );
    expect(changes).toEqual([
      {
        path: ['nodes', 'a', 'params', 'headers', 'authorization'],
        kind: 'changed',
        before: '[Redacted]',
        after: '[Redacted]',
      },
      { path: ['trigger', 'secret'], kind: 'changed', before: '[Redacted]', after: '[Redacted]' },
    ]);
    expect(JSON.stringify(changes)).not.toMatch(/whsec_|Bearer/);
  });

  it('REQ-221: a key named like an Object member is compared as its own value, added not changed', () => {
    const withBody = (body: Record<string, unknown>): WorkflowDefinition => ({
      ...base,
      nodes: [
        {
          id: 'a',
          type: 'http_request',
          params: { method: 'POST', url: 'https://x.test', body },
          next: null,
        },
      ],
    });
    expect(diffDefinitions(withBody({}), withBody({ constructor: 'x', toString: 'y' }))).toEqual([
      { path: ['nodes', 'a', 'params', 'body', 'constructor'], kind: 'added', after: 'x' },
      { path: ['nodes', 'a', 'params', 'body', 'toString'], kind: 'added', after: 'y' },
    ]);
  });

  it('REQ-221: a node with the id __proto__ is diffed like any other node', () => {
    const proto = (seconds: number): WorkflowDefinition => ({
      ...base,
      entry: '__proto__',
      nodes: [{ id: '__proto__', type: 'delay', params: { seconds }, next: null }],
    });
    expect(diffDefinitions(proto(1), proto(2))).toEqual([
      { path: ['nodes', '__proto__', 'params', 'seconds'], kind: 'changed', before: 1, after: 2 },
    ]);
  });
});
