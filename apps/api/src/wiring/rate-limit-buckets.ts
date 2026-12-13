import { failoverBuckets } from '@relay/adapters-redis';
import { createRateLimitRepository } from '@relay/db';
import type { RateLimitBuckets } from '@relay/platform';
import { mapDatabaseFailures } from '../adapters/rate-limit-buckets.js';
import type { Wiring } from '../wiring.js';

/** Postgres buckets, behind Redis when it is wired; a Redis fault falls back to Postgres. */
export function rateLimitBucketsFor(w: Wiring): RateLimitBuckets {
  const postgres = mapDatabaseFailures(createRateLimitRepository(w.db));
  if (w.redisRateLimitBuckets === undefined) return postgres;
  return failoverBuckets(w.redisRateLimitBuckets, postgres, {
    onFallback: (err) => {
      w.logger.warn({ err }, 'rate limit check fell back to Postgres: Redis did not answer');
      w.metrics?.adapterFallback('rate_limit');
    },
  });
}
