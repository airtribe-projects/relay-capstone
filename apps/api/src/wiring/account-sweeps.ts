import type { Kysely } from 'kysely';
import {
  createAccountExportRepository,
  createTotpRepository,
  createUnitOfWork,
  type Database,
  type UnitOfWorkOptions,
} from '@relay/db';
import type { Logger } from '../observability/logger.js';
import { runAccountSweeps, type AccountExportService } from '../services/account-export-service.js';
import type { TotpEnrolmentService } from '../services/totp-enrolment-service.js';
import { tenantOrDefault } from '../tenancy/request-tenant.js';

// Lapsed TOTP set-ups go within ten minutes of their hour's grace.
const TOTP_SWEEP_MS = 10 * 60_000;

/**
 * The account sweeps' units of work (REQ-725, REQ-726): background hooks, so the request hold
 * cap can't roll back a large cleanup batch on every tick.
 */
export function accountSweepUows(db: Kysely<Database>, bgHooks: UnitOfWorkOptions) {
  const hooks = { ...bgHooks, workspaceId: () => tenantOrDefault().workspaceId };
  return {
    totp: createUnitOfWork(db, (ex) => ({ totp: createTotpRepository(ex) }), hooks),
    exports: createUnitOfWork(db, (ex) => ({ exports: createAccountExportRepository(ex) }), hooks),
  };
}

/** The account page's periodic cleanup: lapsed TOTP set-ups and data exports. */
export function accountSweep(
  totp: Pick<TotpEnrolmentService, 'sweep'>,
  exports: Pick<AccountExportService, 'purge'>,
  log: Logger,
) {
  return {
    run: () => runAccountSweeps([() => totp.sweep(), () => exports.purge()]),
    everyMs: TOTP_SWEEP_MS,
    log,
  };
}
