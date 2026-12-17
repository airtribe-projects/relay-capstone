/** Value checks the api config shares, kept here so config.ts stays under its size ceiling. */

/**
 * True when a URL carries a query or fragment delimiter, even an empty one: `URL.search` is ''
 * for `https://x/app?`, yet `href` keeps the `?`, and a path appended to it lands in the query.
 */
export function hasQueryOrFragment(url: URL): boolean {
  return url.href.includes('?') || url.href.includes('#');
}

/** A comma-separated secret list as the webhook check reads it: trimmed, blanks dropped. */
export function secretList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** At least one secret, and every one at least `min` long, so a rotation pair still loads. */
export function usableSecretList(raw: string, min: number): boolean {
  const list = secretList(raw);
  return list.length > 0 && list.every((s) => s.length >= min);
}
