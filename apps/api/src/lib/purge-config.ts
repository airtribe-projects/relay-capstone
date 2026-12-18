import type { DatabasePoolConfig } from '@relay/db';
import type { ApiConfig } from '../config.js';

/** The purge login's pool when retention or the trial's sweep needs one; null otherwise. */
export function purgeDatabaseOf(
  config: Pick<ApiConfig, 'retention' | 'demo'>,
): DatabasePoolConfig | null {
  return config.retention?.purgeDatabase ?? config.demo?.purgeDatabase ?? null;
}

/** Why the trial's sweep can't run, for an error at start (REQ-486); null when it can or the trial is off. */
export function demoSweepProblem(config: Pick<ApiConfig, 'demo'>): string | null {
  return config.demo !== null && config.demo.purgeDatabase === null
    ? 'the hosted trial is on but DATABASE_PURGE_URL is not set: expired visitors and their runs will not be cleared (RUNBOOK, Hosted trial)'
    : null;
}
