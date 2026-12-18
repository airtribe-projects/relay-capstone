import { createLocalKekSealer } from '@relay/clients';
import type {
  LoginThrottleRepository,
  PendingTotp,
  StoredTotp,
  TotpRepository,
  UnitOfWork,
} from '@relay/db';
import { describe, expect, it } from 'vitest';
import { totpAt, TOTP_STEP_SECONDS } from '../../../src/lib/totp.js';
import { createTotpVault } from '../../../src/lib/totp-vault.js';
import {
  createTotpEnrolmentService,
  type TotpRepositories,
} from '../../../src/services/totp-enrolment-service.js';

const OLD_KEK = Buffer.alloc(32, 1);
const NEW_KEK = Buffer.alloc(32, 2);
const USER = { id: 'u_1', email: 'one@example.test' };
const NOW = 1_800_000_000_000;

/** One user's TOTP rows in memory: a pending set-up and what `enable` stored. */
function memoryTotp(pending: StoredTotp, replaced = false) {
  const enabled: StoredTotp[] = [];
  const totp: TotpRepository = {
    state: () => Promise.resolve({ totp: null, lastStep: 0, passwordHash: 'h' }),
    begin: () => Promise.resolve(new Date(NOW + 600_000)),
    pending: (): Promise<PendingTotp> =>
      Promise.resolve({ totp: pending, expiresAt: new Date(NOW + 600_000), expired: false }),
    abandon: () => Promise.resolve(true),
    take: () => Promise.resolve(!replaced),
    sweep: () => Promise.resolve(0),
    enable: (_userId, stored) => {
      enabled.push(stored);
      return Promise.resolve(true);
    },
    disable: () => Promise.resolve(false),
    inSharedOrg: () => Promise.resolve(false),
    mustEnrol: () => Promise.resolve(false),
  };
  const throttle: LoginThrottleRepository = {
    admit: () => Promise.resolve({ allowed: true }),
    recordFailure: () => Promise.resolve(false),
    recordSuccess: () => Promise.resolve(),
    sweep: () => Promise.resolve(0),
  };
  const uow: UnitOfWork<TotpRepositories> = {
    transaction: (fn) => fn({ totp, throttle, audit: { append: () => Promise.resolve() } }),
  };
  return { uow, enabled };
}

describe('TOTP enrolment across a KEK rotation', () => {
  it('REQ-276: a set-up begun under the previous KEK is stored under the current one on confirm', async () => {
    const secret = Buffer.alloc(20, 5);
    const pending = createTotpVault(createLocalKekSealer(OLD_KEK, [])).seal(USER.id, secret);
    const rotated = createLocalKekSealer(NEW_KEK, [OLD_KEK]);
    const { uow, enabled } = memoryTotp(pending);
    const service = createTotpEnrolmentService({
      uow,
      vault: createTotpVault(rotated),
      hasher: { verify: () => Promise.resolve(true) },
      tenancy: 'multi',
      now: () => NOW,
    });

    const res = await service.confirm(
      USER,
      totpAt(secret, Math.floor(NOW / 1000 / TOTP_STEP_SECONDS)),
    );

    expect(res.ok).toBe(true);
    expect(enabled).toHaveLength(1);
    const stored = enabled[0];
    expect(stored?.kind === 'sealed' ? stored.kekId : null).toBe(rotated.currentKekId);
    // Once the previous KEK is dropped the stored secret still opens.
    const afterRetire = createTotpVault(createLocalKekSealer(NEW_KEK, []));
    expect(stored === undefined ? null : afterRetire.open(USER.id, stored)).toEqual(secret);
  });
});

describe('TOTP enrolment racing a new set-up', () => {
  it('REQ-725: a confirm whose set-up was replaced after its code was checked turns nothing on', async () => {
    const secret = Buffer.alloc(20, 7);
    const sealer = createLocalKekSealer(NEW_KEK, []);
    const { uow, enabled } = memoryTotp(createTotpVault(sealer).seal(USER.id, secret), true);
    const service = createTotpEnrolmentService({
      uow,
      vault: createTotpVault(sealer),
      hasher: { verify: () => Promise.resolve(true) },
      tenancy: 'multi',
      now: () => NOW,
    });

    const res = await service.confirm(
      USER,
      totpAt(secret, Math.floor(NOW / 1000 / TOTP_STEP_SECONDS)),
    );

    expect(res).toMatchObject({ ok: false, error: { code: 'totp_code_invalid' } });
    expect(enabled).toEqual([]);
  });
});

describe('TOTP set-up sweep', () => {
  it('REQ-725: the sweep runs on the background unit of work, never the request one', async () => {
    const pending = createTotpVault(createLocalKekSealer(NEW_KEK, [])).seal(
      USER.id,
      Buffer.alloc(20, 9),
    );
    const { uow: background } = memoryTotp(pending);
    const request: UnitOfWork<TotpRepositories> = {
      transaction: () => Promise.reject(new Error('request unit of work used')),
    };
    const service = createTotpEnrolmentService({
      uow: request,
      sweepUow: background,
      vault: createTotpVault(createLocalKekSealer(NEW_KEK, [])),
      hasher: { verify: () => Promise.resolve(true) },
      tenancy: 'multi',
      now: () => NOW,
    });
    expect(await service.sweep()).toBe(0);
  });
});
