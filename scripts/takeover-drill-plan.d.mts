export interface Arm {
  readonly leaseMs: number;
  readonly heartbeatMs: number;
}

export interface Trial {
  readonly takeoverMs: number;
  readonly leftMs: number;
  readonly takeoverMinMs?: number;
}

export interface Cause {
  readonly run_id: string;
  readonly lease_version: string;
  readonly msg: string;
}

export declare function parseArms(text: string): Arm[];

export declare function percentile(values: readonly number[], p: number): number;

export declare function summarize(trials: readonly Trial[]): {
  trials: number;
  p50Ms: number;
  maxMs: number;
  overheadMaxMs: number;
};

export declare function trialOf(times: {
  expiresAt: number;
  killedAt: number;
  lastMissAt: number;
  seenAt: number;
}): Required<Trial>;

export declare const HANDED_BACK: string;
export declare const LEASE_LOST: string;

export declare function logEvidence(out: {
  readonly status: number | null;
  readonly signal?: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: Error;
}): { counts: Record<string, number>; causes: Cause[] };

export declare function reclaimsOf(
  rows: readonly { readonly run_id: string; readonly reclaim_count: number }[],
  causes: readonly Cause[],
): { total: number; handedBack: number; leaseLapsed: number; unclassified: number };

export declare function attemptAll(actions: readonly (() => unknown)[]): Promise<Error[]>;
