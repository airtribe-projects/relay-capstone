import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadCatalogs } from '@relay/engine';
import { expectationMismatches, sendingNodeIds, type SimulationEvent } from '../../src/index.js';

const raw: unknown = JSON.parse(
  readFileSync(new URL('../../../../pack/data/node_catalog.json', import.meta.url), 'utf8'),
);
const { pack, extension } = loadCatalogs(raw, { extension: true });

const step = (
  node_id: string,
  status: 'succeeded' | 'failed' | 'retry' | 'waiting',
  output?: unknown,
): SimulationEvent => ({
  type: 'step',
  seq: 1,
  node_id,
  node_type: 'notify',
  attempt: 1,
  status,
  input: {},
  ...(output === undefined ? {} : { output }),
  sent: [],
  at_ms: 0,
});
const end = (status: 'succeeded' | 'failed' | 'stopped' | 'cancelled'): SimulationEvent => ({
  type: 'end',
  status,
  steps_executed: 0,
  at_ms: 0,
});

describe('test case expectations (REQ-337)', () => {
  it('REQ-337: with no expect, a run passes only when it ends succeeded or stopped', () => {
    const none = new Set<string>();
    expect(expectationMismatches([end('succeeded')], undefined, none)).toEqual([]);
    expect(expectationMismatches([end('stopped')], undefined, none)).toEqual([]);
    expect(expectationMismatches([end('failed')], undefined, none)).toEqual([
      'status: expected succeeded or stopped, got failed',
    ]);
    expect(expectationMismatches([], undefined, none)).toEqual([
      'status: expected succeeded or stopped, got no end',
    ]);
  });

  it('REQ-337: an expected failure passes; path counts succeeded steps only, retries and waits left out', () => {
    const events = [
      step('read', 'waiting'),
      step('read', 'succeeded'),
      step('send', 'retry'),
      step('send', 'failed'),
      end('failed'),
    ];
    expect(
      expectationMismatches(events, { status: 'failed', path: ['read'] }, new Set(['send'])),
    ).toEqual([]);
    expect(expectationMismatches(events, { path: [] }, new Set())).toEqual([
      'path: expected (none), got read',
    ]);
  });

  it('REQ-337: sends count tried side effects, a refused one included, and never a GET', () => {
    const definition = {
      nodes: [
        { id: 'look', type: 'http_request', params: { method: 'GET' } },
        { id: 'post', type: 'http_request', params: { method: 'POST' } },
        { id: 'tell', type: 'notify' },
        { id: 'check', type: 'condition' },
        { id: 'mail', type: 'send_email' },
      ],
    };
    const sending = sendingNodeIds(definition, pack, extension);
    expect([...sending].sort()).toEqual(['mail', 'post', 'tell']);
    // Without the extension catalog an extension node is unknown, so it isn't a send.
    expect([...sendingNodeIds(definition, pack)].sort()).toEqual(['post', 'tell']);
    const events = [
      step('look', 'succeeded'),
      step('check', 'succeeded'),
      step('post', 'retry'),
      step('post', 'failed'),
      end('failed'),
    ];
    expect(expectationMismatches(events, { sends: ['post'] }, sending)).toEqual([]);
    expect(expectationMismatches(events, { sends: ['post', 'tell'] }, sending)).toEqual([
      'sends: expected post, tell, got post',
    ]);
  });

  it('REQ-337: a call_operation that only reads is not a send; a mutating one is', () => {
    const op = (id: string, method: string) => ({
      id,
      type: 'call_operation',
      params: { integration: 'billing', version: 1, operation: id, method },
    });
    const definition = {
      nodes: [
        op('lookup', 'GET'),
        op('peek', 'HEAD'),
        op('probe', 'OPTIONS'),
        op('charge', 'POST'),
      ],
    };
    expect([...sendingNodeIds(definition, pack, extension)]).toEqual(['charge']);
  });

  it("REQ-337: outputs match a subset of the node's last succeeded output, arrays whole", () => {
    const events = [
      step('ai', 'succeeded', { category: 'refund', tags: ['a', 'b'], meta: { score: 1, x: 2 } }),
      step('ai', 'succeeded', { category: 'other', tags: ['a', 'b'], meta: { score: 1, x: 2 } }),
      end('succeeded'),
    ];
    const none = new Set<string>();
    expect(
      expectationMismatches(
        events,
        { outputs: { ai: { category: 'other', meta: { score: 1 } } } },
        none,
      ),
    ).toEqual([]);
    expect(
      expectationMismatches(events, { outputs: { ai: { category: 'refund' } } }, none),
    ).toEqual(['outputs.ai: expected it to contain {"category":"refund"}']);
    expect(expectationMismatches(events, { outputs: { ai: { tags: ['a'] } } }, none)).toHaveLength(
      1,
    );
    expect(expectationMismatches(events, { outputs: { gone: {} } }, none)).toEqual([
      'outputs.gone: the node never succeeded',
    ]);
  });

  it('REQ-337: a pinned step was never tried, so it is not a send', () => {
    const pinned: SimulationEvent = {
      type: 'step',
      seq: 1,
      node_id: 'post',
      node_type: 'http_request',
      attempt: 1,
      status: 'succeeded',
      input: {},
      output: { id: 1 },
      pinned: true,
      sent: [],
      at_ms: 0,
    };
    const events = [pinned, step('tell', 'failed'), end('failed')];
    const sending = new Set(['post', 'tell']);
    expect(expectationMismatches(events, { sends: ['tell'] }, sending)).toEqual([]);
    expect(expectationMismatches(events, { sends: ['post', 'tell'] }, sending)).toEqual([
      'sends: expected post, tell, got tell',
    ]);
    // Its output still counts toward path and outputs.
    expect(
      expectationMismatches(events, { path: ['post'], outputs: { post: { id: 1 } } }, sending),
    ).toEqual([]);
  });

  it('REQ-337: objects inside an expected array match by keys and values, not key order', () => {
    const events = [
      step('ai', 'succeeded', { items: [{ a: 1, b: { c: 2, d: 3 } }], n: [1, 2] }),
      end('succeeded'),
    ];
    const none = new Set<string>();
    const check = (wanted: Record<string, unknown>) =>
      expectationMismatches(events, { outputs: { ai: wanted } }, none);
    expect(check({ items: [{ b: { d: 3, c: 2 }, a: 1 }] })).toEqual([]);
    // Inside an array, an object must hold exactly the same keys; order and length still count.
    expect(check({ items: [{ a: 1 }] })).toHaveLength(1);
    expect(check({ items: [{ a: 1, b: { c: 2, d: 3 }, e: null }] })).toHaveLength(1);
    expect(check({ n: [2, 1] })).toHaveLength(1);
    expect(check({ n: [1, 2, 3] })).toHaveLength(1);
    expect(check({ n: [1, 2] })).toEqual([]);
  });

  it('REQ-337: a long path or output is cut, so one mismatch line stays short', () => {
    const ids = Array.from({ length: 50 }, (_, i) => `node_${String(i)}_${'x'.repeat(190)}`);
    const [line] = expectationMismatches(
      [end('succeeded')],
      { path: ids, outputs: { [ids[0] ?? '']: { blob: 'y'.repeat(5000) } } },
      new Set(),
    );
    expect(line).toMatch(/ and 30 more, got \(none\)$/);
    expect(line?.length).toBeLessThan(20 * 220);
    const all = expectationMismatches(
      [end('succeeded')],
      { path: ids, outputs: { [ids[0] ?? '']: { blob: 'y'.repeat(5000) } } },
      new Set(),
    );
    expect(all.every((l) => l.length < 5000)).toBe(true);
  });
});
