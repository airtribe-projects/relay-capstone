import { describe, expect, it } from 'vitest';
import { createApiClient } from '../../../src/api/api-fetch.js';
import { probeSession } from '../../../src/api/session-probe.js';
import { createTokenStore } from '../../../src/api/token-store.js';
import {
  apiError,
  fakeFetch,
  json,
  memoryStorage,
  type Responder,
} from '../../support/fake-api.js';

const METHODS = { local: true };

function probe(session: Responder) {
  const fake = fakeFetch({
    'GET /auth/methods': () => json(200, METHODS),
    'GET /auth/session': session,
  });
  return probeSession(
    createApiClient({ fetch: fake.fetch, tokens: createTokenStore(memoryStorage()) }),
  );
}

describe('session probe', () => {
  it("REQ-211: Relay's unauthorized answer means signed out", async () => {
    await expect(probe(() => apiError(401, 'unauthorized', 'No active session'))).resolves.toEqual({
      status: 'signed_out',
      methods: METHODS,
      ended: false,
    });
  });

  it("REQ-038: a proxy's own 401 is a failed probe, not a sign-out", async () => {
    await expect(probe(() => new Response('<html>401</html>', { status: 401 }))).resolves.toEqual({
      status: 'token_only',
    });
  });
});
