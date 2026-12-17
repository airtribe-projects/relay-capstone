import { recoveryCeilingFeature } from '@relay/engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUTH, startApi, type ApiHarness } from '../../support/api-harness.js';

const production = { RELAY_PROFILE: 'production', ENGINE_MAX_STEPS_CEILING: '500' };

// /ops/flags caches the presence read for 30 s, so each case gets its own api and seeds first.
let lowered: ApiHarness;
let unlowered: ApiHarness;
beforeAll(async () => {
  [lowered, unlowered] = await Promise.all([
    startApi({ env: production }),
    startApi({ env: production }),
  ]);
});
afterAll(async () => {
  await Promise.all([lowered.close(), unlowered.close()]);
});

const flags = (h: ApiHarness) => h.app.inject({ method: 'GET', url: '/ops/flags', headers: AUTH });

async function announce(
  h: ApiHarness,
  owner: string,
  features: readonly string[],
  seenAt = 'now()',
): Promise<void> {
  await h.tdb.pool.query(
    `INSERT INTO worker_presence (owner, worker_version, features, seen_at)
     VALUES ($1, 'test', $2, ${seenAt})`,
    [owner, features],
  );
}

describe('GET /ops/flags step ceiling from live workers (REQ-373, D-2982)', () => {
  it('REQ-373: the lowest ceiling a fresh worker announces lowers step_ceiling; stale rows and other features do not', async () => {
    await announce(lowered, 'low', ['failed_run_recovery', recoveryCeilingFeature(51)]);
    await announce(lowered, 'high', [recoveryCeilingFeature(2000)]);
    await announce(lowered, 'no-ceiling', ['secret_refs']);
    // A worker that went quiet no longer holds runs to its ceiling.
    await announce(lowered, 'gone', [recoveryCeilingFeature(7)], "'-infinity'");

    const res = await flags(lowered);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ profile: 'production', step_ceiling: 51 });
  });

  it("REQ-373: workers at or above the api's ceiling leave step_ceiling at the api's", async () => {
    await announce(unlowered, 'above', [recoveryCeilingFeature(2000)]);
    await announce(unlowered, 'old', ['failed_run_recovery']);

    const res = await flags(unlowered);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ profile: 'production', step_ceiling: 500 });
  });
});
