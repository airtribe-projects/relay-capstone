import { ApiError, type ApiClient } from './api-fetch.js';

export type ServiceStatus = 'ready' | 'degraded';

/**
 * Whether the api can serve sign-ins, from the public `GET /ready` (REQ-069): ready when it
 * answers, degraded when it answers 503 because the database is out of reach. Anything else
 * (an older api, no network) is unknown and rejects, so the page says nothing.
 */
export async function readServiceStatus(
  client: ApiClient,
  signal?: AbortSignal,
): Promise<ServiceStatus> {
  try {
    await client.request<unknown>('/ready', {
      cookieOnly: true,
      ...(signal === undefined ? {} : { signal }),
    });
    return 'ready';
  } catch (err) {
    if (err instanceof ApiError && err.status === 503) return 'degraded';
    throw err;
  }
}
