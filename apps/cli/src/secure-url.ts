const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * https, or http to a loopback host only. A bearer token rides on the first request, before any
 * redirect to https could help, so a remote plain-http address would hand it to the network.
 */
export function secureOrLoopback(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname));
}
