import type { AuditRepository, PurgeRepository } from '@relay/db';
import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { CLI_SOURCE } from '../../../src/lib/audit-source.js';
import { createErasureService } from '../../../src/services/erasure-service.js';

describe('subject erasure', () => {
  it.each([
    { finished: [], live: 1 },
    { finished: ['run_recovery'], live: 0 },
  ])(
    'REQ-581: reports a recovery child committed between the scan and delete (%j)',
    async (afterDelete) => {
      const findBySubject = vi
        .fn<PurgeRepository['findBySubject']>()
        .mockResolvedValueOnce({ finished: ['run_source'], live: 0 })
        .mockResolvedValueOnce(afterDelete);
      const eraseRuns = vi.fn<PurgeRepository['eraseRuns']>().mockResolvedValue(['run_source']);
      const service = createErasureService({
        purgeUow: {
          transaction: (fn) => fn({ purge: { findBySubject, eraseRuns, runStatus: vi.fn() } }),
        },
        apiUow: {
          transaction: (fn) => fn({ audit: { append: vi.fn<AuditRepository['append']>() } }),
        },
        workspaceId: 'ws_default',
        batch: 10,
      });

      expect(
        await service.eraseSubject('private@example.com', pino({ level: 'silent' }), CLI_SOURCE),
      ).toEqual({
        ok: true,
        value: {
          erased: 1,
          held: 0,
          live: afterDelete.live,
          more: afterDelete.finished.length > 0,
        },
      });
      expect(eraseRuns).toHaveBeenCalledWith(['run_source']);
      expect(findBySubject.mock.invocationCallOrder[1]).toBeGreaterThan(
        eraseRuns.mock.invocationCallOrder[0] ?? 0,
      );
    },
  );

  it('REQ-267: a selected run deleted by someone else is not counted as held', async () => {
    const findBySubject = vi
      .fn<PurgeRepository['findBySubject']>()
      .mockResolvedValueOnce({ finished: ['run_gone', 'run_busy'], live: 0 })
      .mockResolvedValueOnce({ finished: ['run_busy'], live: 0 });
    const service = createErasureService({
      purgeUow: {
        transaction: (fn) =>
          fn({
            purge: {
              findBySubject,
              eraseRuns: vi.fn<PurgeRepository['eraseRuns']>().mockResolvedValue([]),
              runStatus: vi.fn(),
            },
          }),
      },
      apiUow: {
        transaction: (fn) => fn({ audit: { append: vi.fn<AuditRepository['append']>() } }),
      },
      workspaceId: 'ws_default',
      batch: 10,
    });
    const res = await service.eraseSubject('x@example.com', pino({ level: 'silent' }), CLI_SOURCE);
    expect(res).toEqual({ ok: true, value: { erased: 0, held: 1, live: 0, more: false } });
  });

  it('REQ-267: a held oldest run does not stop the batch reaching newer matching runs', async () => {
    const stored = ['run_held', 'run_newer'];
    const findBySubject = vi.fn<PurgeRepository['findBySubject']>((_s, limit, skip = []) =>
      Promise.resolve({
        finished: stored.filter((id) => !skip.includes(id)).slice(0, limit),
        live: 0,
      }),
    );
    const eraseRuns = vi.fn<PurgeRepository['eraseRuns']>((ids) => {
      const gone = ids.filter((id) => id !== 'run_held');
      stored.splice(0, stored.length, ...stored.filter((id) => !gone.includes(id)));
      return Promise.resolve(gone);
    });
    const service = createErasureService({
      purgeUow: {
        transaction: (fn) => fn({ purge: { findBySubject, eraseRuns, runStatus: vi.fn() } }),
      },
      apiUow: {
        transaction: (fn) => fn({ audit: { append: vi.fn<AuditRepository['append']>() } }),
      },
      workspaceId: 'ws_default',
      batch: 1,
    });
    const log = pino({ level: 'silent' });
    expect(await service.eraseSubject('x@example.com', log, CLI_SOURCE)).toEqual({
      ok: true,
      value: { erased: 1, held: 1, live: 0, more: true },
    });
    expect(stored).toEqual(['run_held']);
    // Only the held run is left: the next call reports it and says there is nothing more.
    expect(await service.eraseSubject('x@example.com', log, CLI_SOURCE)).toEqual({
      ok: true,
      value: { erased: 0, held: 1, live: 0, more: false },
    });
  });
});
