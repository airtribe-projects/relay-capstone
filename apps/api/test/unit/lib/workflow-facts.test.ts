import { describe, expect, it } from 'vitest';
import {
  EXTENSION_CATALOG_FILE,
  loadCatalog,
  loadExtensionCatalog,
  loadSeedWorkflows,
  type WorkflowDefinition,
} from '@relay/engine';
import { triggerPath, workflowFacts } from '../../../src/lib/workflow-facts.js';
import { catalogJson, seedsJson } from '../../support/api-harness.js';

const catalog = loadCatalog(catalogJson);

describe('workflow facts (REQ-621)', () => {
  it('REQ-621: derives approval, side effects and AI steps from every seed without throwing', () => {
    const seeds: readonly WorkflowDefinition[] = loadSeedWorkflows(seedsJson);
    for (const seed of seeds) {
      const facts = workflowFacts(seed, catalog);
      expect(facts.needsApproval).toBe(seed.nodes.some((n) => n.type === 'approval'));
      expect(facts.aiSteps).toBe(seed.nodes.filter((n) => n.type === 'ai').length);
      expect([...facts.sideEffects]).toEqual([...new Set(facts.sideEffects)].sort());
      for (const type of facts.sideEffects)
        expect(['http_request', 'notify', 'order_action']).toContain(type);
    }
  });

  it('REQ-621: ignores a type outside the catalog instead of throwing', () => {
    const def = {
      id: 'wf_x',
      name: 'x',
      trigger: { type: 'manual' },
      entry: 'a',
      limits: { max_steps: 1 },
      nodes: [{ id: 'a', type: 'teleport', params: {}, next: null }],
    } satisfies WorkflowDefinition;
    expect(workflowFacts(def, catalog)).toEqual({
      needsApproval: false,
      sideEffects: [],
      aiSteps: 0,
    });
  });

  it('REQ-621: an extension side effect such as send_email is listed when the extension is loaded', () => {
    const extension = loadExtensionCatalog(EXTENSION_CATALOG_FILE);
    const def = {
      id: 'wf_x',
      name: 'x',
      trigger: { type: 'manual' },
      entry: 'a',
      limits: { max_steps: 2 },
      nodes: [
        { id: 'a', type: 'send_email', params: {}, next: 'b' },
        { id: 'b', type: 'code', params: {}, next: null },
      ],
    } satisfies WorkflowDefinition;
    expect(workflowFacts(def, catalog, extension).sideEffects).toEqual(['send_email']);
    expect(workflowFacts(def, catalog, null).sideEffects).toEqual([]);
  });

  it('REQ-621: an http_request GET is a read, as the engine runs it; other methods are side effects', () => {
    const def = (method: string) =>
      ({
        id: 'wf_x',
        name: 'x',
        trigger: { type: 'manual' },
        entry: 'a',
        limits: { max_steps: 1 },
        nodes: [{ id: 'a', type: 'http_request', params: { method, url: 'http://x' }, next: null }],
      }) satisfies WorkflowDefinition;
    expect(workflowFacts(def('GET'), catalog).sideEffects).toEqual([]);
    expect(workflowFacts(def('POST'), catalog).sideEffects).toEqual(['http_request']);
  });

  it('REQ-621: a call_operation with a read method is a read, as the engine runs it', () => {
    const extension = loadExtensionCatalog(EXTENSION_CATALOG_FILE);
    const def = (method: string) =>
      ({
        id: 'wf_x',
        name: 'x',
        trigger: { type: 'manual' },
        entry: 'a',
        limits: { max_steps: 1 },
        nodes: [{ id: 'a', type: 'call_operation', params: { method }, next: null }],
      }) satisfies WorkflowDefinition;
    for (const method of ['GET', 'HEAD', 'OPTIONS'])
      expect(workflowFacts(def(method), catalog, extension).sideEffects).toEqual([]);
    expect(workflowFacts(def('POST'), catalog, extension).sideEffects).toEqual(['call_operation']);
  });

  it('REQ-621: trigger paths are encoded, and a schedule has none', () => {
    expect(triggerPath('wf a/b', 'webhook')).toBe('/hooks/wf%20a%2Fb');
    expect(triggerPath('wf_1', 'manual')).toBe('/workflows/wf_1/trigger');
    expect(triggerPath('wf_1', 'schedule')).toBeNull();
  });
});
