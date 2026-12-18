import { describe, expect, it } from 'vitest';
import { UpstreamError, type Embedder } from '@relay/engine';
import type { KnowledgeBase } from '@relay/db';
import type { AuditSource } from '../../../src/lib/audit-source.js';
import {
  createKnowledgeBaseService,
  type KnowledgeBaseRepos,
} from '../../../src/services/knowledge-base-service.js';

const base: KnowledgeBase = {
  name: 'kb',
  embeddingModel: 'm',
  createdBy: null,
  createdAt: new Date(),
};

const source: AuditSource = {
  actorType: 'api_key',
  actorId: 'k1',
  channel: 'api',
  requestId: null,
  traceId: null,
};

function service(bookFails: boolean) {
  const reported: unknown[] = [];
  // The upload fails before its write, so only the read it makes first may be called.
  const unused = (): never => {
    throw new Error('not expected in this test');
  };
  const repos: KnowledgeBaseRepos = {
    knowledgeBases: {
      available: unused,
      create: unused,
      get: () => Promise.resolve(base),
      list: unused,
      remove: unused,
      addDocument: unused,
      addDocumentToCurrent: unused,
      documents: unused,
      removeDocument: unused,
      nearest: unused,
    },
    audit: { append: unused },
  };
  // The first batch is answered and metered, the second fails at the provider.
  const embedder: Embedder = {
    model: 'm',
    embed: (_texts, _signal, onUsage) => {
      onUsage?.(40);
      return Promise.reject(new UpstreamError('upstream_http', 'transient', 'provider said 503'));
    },
  };
  const svc = createKnowledgeBaseService({
    uow: { transaction: (fn) => fn(repos) },
    embedder,
    operatorKey: {
      granted: () => Promise.resolve(true),
      book: () => (bookFails ? Promise.reject(new Error('ledger down')) : Promise.resolve()),
    },
    onEmbedFailure: (err) => reported.push(err),
  });
  return { svc, reported };
}

describe('knowledge-base upload booking (REQ-754)', () => {
  it('REQ-754: a booking that fails after a failed embedding keeps the embedding failure and reports both', async () => {
    const { svc, reported } = service(true);
    const res = await svc.upload('kb', { title: 't', source: null, text: 'Refunds.' }, source);
    expect(res.ok ? null : res.error.code).toBe('embedding_upstream_failed');
    const messages = reported.map((e) => (e instanceof Error ? e.message : String(e)));
    expect(messages).toHaveLength(2);
    expect(messages.some((m) => m.includes('provider said 503'))).toBe(true);
    const causes = reported.map((e) =>
      e instanceof Error && e.cause instanceof Error ? e.cause.message : null,
    );
    expect(causes).toContain('ledger down');
  });
});
