/**
 * Whether a credential may travel in the clear to this URL host name: a loopback address, or a
 * one-word service name, which resolves only on a private network such as a compose network.
 * Anything else needs TLS. A one-word name must start with a letter, so a numeric or hex
 * spelling of an address (`2130706433`, `0x7f000001`) does not pass as a name.
 */
export function plaintextCredentialHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host === '[::1]') return true;
  if (/^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(host)) return true;
  return /^[a-z](?:[a-z0-9-]*[a-z0-9])?$/.test(host);
}
