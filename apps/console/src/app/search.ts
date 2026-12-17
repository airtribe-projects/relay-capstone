/**
 * Search params stay plain text in both directions, so `?workflowId=123` stays the string
 * "123" and v1 links keep their exact shape (TanStack's default would JSON-encode values).
 */
export function parseSearch(search: string): Record<string, string> {
  const out: Record<string, string> = {};
  // The first of a repeated name wins, as URLSearchParams.get did for v1's links.
  for (const [key, value] of new URLSearchParams(search.startsWith('?') ? search.slice(1) : search))
    if (!Object.hasOwn(out, key)) out[key] = value;
  return out;
}

export function stringifySearch(search: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (typeof value === 'string') params.set(key, value);
  }
  const query = params.toString();
  return query === '' ? '' : `?${query}`;
}
