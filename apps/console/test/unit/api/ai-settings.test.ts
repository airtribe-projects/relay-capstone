import { describe, expect, it } from 'vitest';
import type { ApiClient, RequestOptions } from '../../../src/api/api-fetch.js';
import { API_TIMEOUT_MS } from '../../../src/api/api-fetch.js';
import { getRouteGates, ROUTE_TEST_TIMEOUT_MS, testRoute } from '../../../src/api/ai-settings.js';

function recording(): { client: ApiClient; seen: { path: string; options?: RequestOptions }[] } {
  const seen: { path: string; options?: RequestOptions }[] = [];
  const client: ApiClient = {
    openRunEvents: () => Promise.reject(new Error('not used')),
    // Only the request is under test, so every call is refused once it is recorded.
    request: (path: string, options?: RequestOptions): Promise<never> => {
      seen.push(options === undefined ? { path } : { path, options });
      return Promise.reject(new Error('recorded'));
    },
  };
  return { client, seen };
}

describe('REQ-426: route test call', () => {
  it('REQ-426: a route test waits past the api’s 35 s gateway budget; other calls keep the default', async () => {
    const { client, seen } = recording();
    await expect(testRoute(client, 'default')).rejects.toThrow('recorded');
    await expect(getRouteGates(client, new AbortController().signal)).rejects.toThrow('recorded');
    expect(ROUTE_TEST_TIMEOUT_MS).toBeGreaterThan(35_000);
    expect(seen[0]?.options).toMatchObject({ method: 'POST', timeoutMs: ROUTE_TEST_TIMEOUT_MS });
    expect(seen[1]?.options?.timeoutMs ?? API_TIMEOUT_MS).toBe(API_TIMEOUT_MS);
  });
});
