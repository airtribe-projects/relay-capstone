import { createLocalSecretCipher } from '@relay/clients';
import type { SecretRepository, SecretVersion, UnitOfWork } from '@relay/db';
import { describe, expect, it, vi } from 'vitest';
import {
  createSecretService,
  type SecretRepositories,
} from '../../../src/services/secret-service.js';

const WS = 'ws_put';
const SOURCE = {
  actorType: 'system',
  actorId: null,
  channel: 'cli',
  requestId: null,
  traceId: null,
} as const;
const unused = (): never => {
  throw new Error('not used by this test');
};

describe('secret put if absent', () => {
  it('REQ-509: a version another writer stored while this one waited on the key lock is kept, not replaced', async () => {
    const cipher = createLocalSecretCipher(Buffer.alloc(32, 3));
    const { wrapped } = await cipher.newKey(WS);
    const stored: SecretVersion[] = [];
    const addVersion = vi.fn(unused);
    const secrets: SecretRepository = {
      // The other writer commits its version while this one waits for the lock.
      lockKey: () => {
        stored.push({
          name: 'GH',
          version: 1,
          status: 'active',
          createdAt: new Date(),
          revokedAt: null,
        });
        return Promise.resolve(wrapped);
      },
      createKey: unused,
      rewrapKey: unused,
      nextVersion: () => Promise.resolve(stored.length + 1),
      addVersion,
      list: unused,
      versions: () => Promise.resolve([...stored]),
      revoke: unused,
      currentVersions: unused,
      orgId: unused,
      readKey: unused,
      activeVersions: unused,
    };
    const uow: UnitOfWork<SecretRepositories> = {
      transaction: (fn) => fn({ secrets, audit: { append: () => Promise.resolve() } }),
    };
    const service = createSecretService({ uow, cipher, workspaceId: WS });

    const res = await service.putIfAbsent('GH', 'value', SOURCE);

    expect(res).toEqual({ ok: true, value: { kind: 'kept', version: 1 } });
    expect(addVersion).not.toHaveBeenCalled();
  });
});

describe('secret put if absent, before the key is opened', () => {
  const active: SecretVersion = {
    name: 'GH',
    version: 4,
    status: 'active',
    createdAt: new Date(),
    revokedAt: null,
  };
  const repo = (overrides: Partial<SecretRepository>): SecretRepository => ({
    lockKey: unused,
    createKey: unused,
    rewrapKey: unused,
    nextVersion: unused,
    addVersion: unused,
    list: unused,
    versions: unused,
    revoke: unused,
    currentVersions: unused,
    orgId: unused,
    readKey: unused,
    activeVersions: unused,
    ...overrides,
  });
  const serviceOver = (secrets: SecretRepository) =>
    createSecretService({
      uow: { transaction: (fn) => fn({ secrets, audit: { append: () => Promise.resolve() } }) },
      cipher: createLocalSecretCipher(Buffer.alloc(32, 3)),
      workspaceId: WS,
    });

  it('REQ-509: a kept secret is kept even when the workspace key is wrapped under a KEK this process lacks', async () => {
    // Wrapped by another KEK, so unwrapping it here would fail.
    const { wrapped } = await createLocalSecretCipher(Buffer.alloc(32, 9)).newKey(WS);
    const secrets = repo({
      lockKey: () => Promise.resolve(wrapped),
      versions: () => Promise.resolve([active]),
    });

    const res = await serviceOver(secrets).putIfAbsent('GH', 'value', SOURCE);

    expect(res).toEqual({ ok: true, value: { kind: 'kept', version: 4 } });
  });

  it('REQ-509: a first writer that wins the key insert and stores a version meanwhile is kept, not replaced', async () => {
    const cipher = createLocalSecretCipher(Buffer.alloc(32, 3));
    const { wrapped } = await cipher.newKey(WS);
    const stored: SecretVersion[] = [];
    const addVersion = vi.fn(unused);
    const secrets = repo({
      lockKey: () => Promise.resolve(null),
      // The insert waits for the other writer, which commits its key and its version.
      createKey: () => {
        stored.push(active);
        return Promise.resolve(wrapped);
      },
      versions: () => Promise.resolve([...stored]),
      addVersion,
    });

    const res = await serviceOver(secrets).putIfAbsent('GH', 'value', SOURCE);

    expect(res).toEqual({ ok: true, value: { kind: 'kept', version: 4 } });
    expect(addVersion).not.toHaveBeenCalled();
  });
});
