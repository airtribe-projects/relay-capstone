/**
 * Where a credential may travel over plain http (REQ-269, D-3438). Everything that sends a key,
 * token or password asks this one rule: https anywhere, http only when no other network carries
 * the request.
 */

/** In words, for a refusal message: what a credential-bearing URL must be. */
export const CREDENTIAL_TRANSPORT_RULE =
  'https, or http only to loopback or a one-word service name on a private network (such as http://api:8080)';

/** This machine: `localhost`, 127.0.0.0/8 or `[::1]`, as the URL parser spells them. */
export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}

// A one-label name such as a compose or Kubernetes service resolves only on the deployment's own
// network. The parser has already turned a numeric host into a dotted IPv4, so no IP gets here.
function isServiceName(hostname: string): boolean {
  return /^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/.test(hostname);
}

/** Whether a credential may be sent to `url`. A string that doesn't parse is refused. */
export function credentialTransportOk(url: string | URL): boolean {
  const u = typeof url === 'string' ? URL.parse(url) : url;
  if (u === null) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && (isLoopbackHost(u.hostname) || isServiceName(u.hostname));
}
