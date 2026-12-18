import { describe, expect, it } from 'vitest';
import type { WorkspaceTemplateRepository } from '@relay/db';
import {
  createWorkspaceTemplateService,
  type WorkspaceTemplateRepositories,
} from '../../../src/services/workspace-template-service.js';

const summary = {
  id: 'gold',
  name: 'Gold',
  manifestSha256: 'a'.repeat(64),
  sourceWorkflowId: 'wf_gold',
  createdBy: 'u_1',
  createdAt: new Date('2026-12-01T00:00:00Z'),
};

const unused = (): never => {
  throw new Error('not used by this test');
};

function serviceWith(workspaceTemplates: WorkspaceTemplateRepository) {
  const repos: WorkspaceTemplateRepositories = {
    workflows: { get: unused },
    samples: { list: unused, get: unused },
    workspaceTemplates,
    audit: { append: unused },
  };
  return createWorkspaceTemplateService({
    uow: { transaction: (fn) => fn(repos) },
    sandbox: { simulate: unused },
    builtInIds: new Set(),
  });
}

describe('workspace template list', () => {
  it('REQ-345: the list reads template metadata only, never the stored manifests', async () => {
    const service = serviceWith({
      list: () => Promise.reject(new Error('list read every manifest')),
      summaries: () => Promise.resolve([summary]),
      get: unused,
      insert: unused,
      delete: unused,
    });
    const res = await service.list();
    expect(res).toEqual({ ok: true, value: [summary] });
  });
});
