const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * https, or http to a loopback host only. These scripts send a key or a caller's credential on
 * their first request, so a remote plain-http target would hand it to the network.
 */
export function credentialSafeUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
}
