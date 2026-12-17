import { describe, expect, it } from 'vitest';
import type { ApiClient, RequestOptions } from '../../../src/api/api-fetch.js';
import {
  ADDON_CHAT_TIMEOUT_MS,
  ADDON_COMPILE_TIMEOUT_MS,
  chatWithKey,
  compileWithKey,
} from '../../../src/api/addon-endpoints.js';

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

// RELAY_BYOK_TIMEOUT_MS tops out at 120 s per model call; a compile makes up to three.
const MAX_CALL_MS = 120_000;

describe('REQ-653: add-on calls on the caller’s key', () => {
  it('REQ-653: a compile waits for a first answer and two repairs at the longest per-call limit', async () => {
    const { client, seen } = recording();
    const body = { description: 'd', model: 'openai/gpt-x' };
    await expect(compileWithKey(client, '/addons', 'k', body)).rejects.toThrow('recorded');
    await expect(
      chatWithKey(client, '/addons', 'k', { prompt: 'p', model: 'openai/gpt-x' }),
    ).rejects.toThrow('recorded');
    expect(ADDON_COMPILE_TIMEOUT_MS).toBeGreaterThan(3 * MAX_CALL_MS);
    expect(ADDON_CHAT_TIMEOUT_MS).toBeGreaterThan(MAX_CALL_MS);
    expect(ADDON_CHAT_TIMEOUT_MS).toBeLessThan(ADDON_COMPILE_TIMEOUT_MS);
    expect(seen[0]?.options?.timeoutMs).toBe(ADDON_COMPILE_TIMEOUT_MS);
    expect(seen[1]?.options?.timeoutMs).toBe(ADDON_CHAT_TIMEOUT_MS);
  });
});
