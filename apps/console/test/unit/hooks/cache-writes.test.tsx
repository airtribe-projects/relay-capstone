// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { queryKeys } from '../../../src/hooks/query-keys.js';
import { useKbDocuments, useKnowledgeBaseWrites } from '../../../src/hooks/use-knowledge-bases.js';
import { useRetention, useRetentionWrites } from '../../../src/hooks/use-retention.js';
import { useSecretBindings } from '../../../src/hooks/use-secret-bindings.js';
import { useVersionAction } from '../../../src/hooks/use-workflow-console.js';
import { useWorkflow } from '../../../src/hooks/use-workflows.js';
import { json } from '../../support/fake-api.js';
import { workflowFor } from '../../support/fixtures.js';
import { heldResponse, hookHarness } from '../../support/hook-harness.js';

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

const settle = () => new Promise((r) => setTimeout(r, 20));

describe('a write answer is not undone by an older read', () => {
  it('REQ-475: a document list read before a delete never puts the deleted document back', async () => {
    const BOTH = { documents: [{ id: 'd1' }, { id: 'd2' }] };
    const LEFT = { documents: [{ id: 'd2' }] };
    const reads = [heldResponse(), heldResponse()];
    const h = hookHarness({
      'GET /knowledge-bases/kb/documents': () => reads.shift()?.promise ?? json(200, BOTH),
      'DELETE /knowledge-bases/kb/documents/d1': () => json(200, LEFT),
    });
    const { result } = renderHook(
      () => ({ docs: useKbDocuments('kb', true), writes: useKnowledgeBaseWrites('kb') }),
      { wrapper: h.wrapper },
    );
    const [first, late] = [...reads];
    first?.answer(json(200, BOTH));
    await waitFor(() => {
      expect(result.current.docs.data).toEqual(BOTH);
    });
    void result.current.docs.refetch();
    await act(() => result.current.writes.removeDocument.mutateAsync('d1'));
    late?.answer(json(200, BOTH));
    await settle();
    expect(h.queryClient.getQueryData(queryKeys.kbDocuments('kb'))).toEqual(LEFT);
  });

  it('REQ-384: a bindings read that answers after a save never shows the old map', async () => {
    const OLD = { tenants: [{ tenant: 'acme', bindings: { KEY: 'old' } }] };
    const NEW = { tenants: [{ tenant: 'acme', bindings: { KEY: 'new' } }] };
    const reads = [heldResponse(), heldResponse()];
    const h = hookHarness({
      'GET /workflows/wf_1/secret-bindings': () => reads.shift()?.promise ?? json(200, OLD),
      'PUT /workflows/wf_1/secret-bindings/acme': () => json(200, NEW),
    });
    const { result } = renderHook(() => useSecretBindings('wf_1'), { wrapper: h.wrapper });
    const [first, late] = [...reads];
    first?.answer(json(200, OLD));
    await waitFor(() => {
      expect(result.current.bindings.data).toEqual(OLD.tenants);
    });
    void result.current.bindings.refetch();
    await act(() => result.current.save.mutateAsync({ tenant: 'acme', bindings: { KEY: 'new' } }));
    late?.answer(json(200, OLD));
    await settle();
    expect(h.queryClient.getQueryData(queryKeys.secretBindings('wf_1'))).toEqual(NEW.tenants);
  });

  it('REQ-250: a workflow read that answers after a publish never shows the old version', async () => {
    const WF = workflowFor('wf_support_triage');
    const PUBLISHED = { ...WF, published_at: '2026-12-17T09:00:00.000Z' };
    const path = `/workflows/${WF.id}`;
    const reads = [heldResponse(), heldResponse()];
    const h = hookHarness({
      [`GET ${path}`]: () => reads.shift()?.promise ?? json(200, WF),
      [`POST ${path}/publish`]: () => json(200, PUBLISHED),
    });
    const { result } = renderHook(
      () => ({ wf: useWorkflow(WF.id), action: useVersionAction(WF.id) }),
      { wrapper: h.wrapper },
    );
    const [first, late] = [...reads];
    first?.answer(json(200, WF));
    await waitFor(() => {
      expect(result.current.wf.data).toEqual(WF);
    });
    void result.current.wf.refetch();
    await act(() => result.current.action.mutateAsync({ kind: 'publish' }));
    late?.answer(json(200, WF));
    await settle();
    expect(h.queryClient.getQueryData(queryKeys.workflow(WF.id))).toEqual(PUBLISHED);
  });

  it('REQ-267: a save that answers after a workspace switch leaves the new workspace read alone', async () => {
    const put = heldResponse();
    const h = hookHarness({
      'GET /settings/retention': () => heldResponse().promise,
      'PUT /settings/retention': () => put.promise,
    });
    const { result } = renderHook(() => ({ read: useRetention(), writes: useRetentionWrites() }), {
      wrapper: h.wrapper,
    });
    const saving = result.current.writes.save({ run_retention_days: 30 });
    act(() => {
      h.move('ws_2');
    });
    await waitFor(() => {
      expect(h.calls.filter((c) => c.method === 'GET')).toHaveLength(2);
    });
    put.answer(json(200, { run_retention_days: 30 }));
    await saving;
    const reread = h.calls.filter((c) => c.method === 'GET').at(-1);
    expect(reread?.signal?.aborted).toBe(false);
  });
});
