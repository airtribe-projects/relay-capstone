import { Kysely, PostgresDialect } from 'kysely';
import { describe, expect, it } from 'vitest';
import {
  createRepositories,
  type Database,
  type WorkflowRecord,
  type WorkflowUiRow,
} from '@relay/db';
import { parseDefinition } from '@relay/engine';
import { createBuilderService } from '../../../src/services/builder-service.js';

// Repositories over a pool that never connects: only the two reads below are replaced and called.
const db = new Kysely<Database>({
  dialect: new PostgresDialect({ pool: () => Promise.reject(new Error('no database here')) }),
});
const real = createRepositories(db);

function workflow(ids: readonly string[]): WorkflowRecord {
  const parsed = parseDefinition({
    id: 'wf_a',
    name: 'Builder',
    trigger: { type: 'manual' },
    entry: ids[0],
    limits: { max_steps: 5, timeout_seconds: 60, max_ai_tokens: 0 },
    nodes: ids.map((id, i) => ({
      id,
      type: 'notify',
      params: { channel: 'chat', to: '#x', message: 'hi' },
      next: ids[i + 1] ?? null,
    })),
  });
  if (!parsed.ok) throw new Error('bad test definition');
  const at = new Date(0);
  return {
    id: 'wf_a',
    name: 'Builder',
    description: null,
    status: 'draft',
    definition: parsed.definition,
    createdAt: at,
    updatedAt: at,
    publishedAt: null,
    publishedVersion: null,
  };
}

const layout = (revision: number, ids: readonly string[]): WorkflowUiRow => ({
  ui: {
    schema: 1,
    nodes: Object.fromEntries(ids.map((id, i) => [id, { x: i, y: 0 }])),
    notes: [],
    groups: [],
  },
  revision,
  updatedBy: null,
  updatedAt: null,
});

describe('builder get', () => {
  it('REQ-313: a commit landing between the two reads never pairs its new revision with the old nodes', async () => {
    let wf = workflow(['a']);
    let ui = layout(1, ['a']);
    let committed = false;
    // A draft commit adds node b and its layout, bumping the revision, right after the first read.
    const commitBetween = () => {
      if (committed) return;
      committed = true;
      wf = workflow(['a', 'b']);
      ui = layout(2, ['a', 'b']);
    };
    const repos = {
      ...real,
      workflows: {
        ...real.workflows,
        get: () => {
          const read = wf;
          commitBetween();
          return Promise.resolve(read);
        },
      },
      workflowUi: {
        ...real.workflowUi,
        get: () => {
          const read = ui;
          commitBetween();
          return Promise.resolve(read);
        },
      },
    };
    const service = createBuilderService({
      uow: { transaction: (fn) => fn(repos) },
      liveEdit: false,
    });
    const res = await service.get('wf_a');
    if (!res.ok) throw new Error(res.error.message);
    // Saved back with its revision, the layout must keep every node that revision stored.
    const stored = res.value.revision === 2 ? ['a', 'b'] : ['a'];
    expect(Object.keys(res.value.ui.nodes)).toEqual(stored);
  });
});
