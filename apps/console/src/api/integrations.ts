import type {
  Integration,
  IntegrationDiff,
  IntegrationList,
  IntegrationMark,
  PutIntegrationMarkRequest,
  PutIntegrationRequest,
} from '@relay/contract';
import type { ApiClient } from './api-fetch.js';

const seg = (name: string): string => encodeURIComponent(name);

/** Imported OpenAPI integrations (REQ-493), production with `RELAY_OPENAPI_IMPORT` on. */
export async function listIntegrations(
  client: ApiClient,
  signal: AbortSignal,
): Promise<IntegrationList> {
  return (await client.request<IntegrationList>('/integrations', { signal })).body;
}

/** One integration's current version, with its stored versions newest first. */
export async function getIntegration(
  client: ApiClient,
  name: string,
  signal: AbortSignal,
): Promise<Integration> {
  return (await client.request<Integration>(`/integrations/${seg(name)}`, { signal })).body;
}

/**
 * What changed between two stored versions (REQ-495). Left out, `to` is the current version and
 * `from` the one before it, as the api decides.
 */
export async function getIntegrationDiff(
  client: ApiClient,
  name: string,
  versions: { readonly from: number | null; readonly to: number | null },
  signal: AbortSignal,
): Promise<IntegrationDiff> {
  const query = new URLSearchParams();
  if (versions.from !== null) query.set('from', String(versions.from));
  if (versions.to !== null) query.set('to', String(versions.to));
  const tail = query.size === 0 ? '' : `?${query.toString()}`;
  return (
    await client.request<IntegrationDiff>(`/integrations/${seg(name)}/diff${tail}`, { signal })
  ).body;
}

// The api fetches a URL spec for up to 15 s, then gives the importer thread another 15 s.
export const INTEGRATION_IMPORT_TIMEOUT_MS = 40_000;

/**
 * Imports a spec, inline or by URL, as the integration's next version (REQ-493). `stored` is
 * false on a 200: the text was byte for byte the current version, so nothing was saved.
 */
export async function putIntegration(
  client: ApiClient,
  name: string,
  body: PutIntegrationRequest,
): Promise<{ integration: Integration; stored: boolean }> {
  const res = await client.request<Integration>(`/integrations/${seg(name)}`, {
    method: 'PUT',
    body,
    timeoutMs: INTEGRATION_IMPORT_TIMEOUT_MS,
  });
  return { integration: res.body, stored: res.status === 201 };
}

/** Uploads the mark, replacing any earlier one; the api sanitises and may refuse it. */
export async function putIntegrationMark(
  client: ApiClient,
  name: string,
  body: PutIntegrationMarkRequest,
): Promise<IntegrationMark> {
  return (
    await client.request<IntegrationMark>(`/integrations/${seg(name)}/mark`, {
      method: 'PUT',
      body,
    })
  ).body;
}

export async function deleteIntegrationMark(client: ApiClient, name: string): Promise<void> {
  await client.request<null>(`/integrations/${seg(name)}/mark`, { method: 'DELETE' });
}
