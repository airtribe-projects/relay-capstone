// Where a drill may send the demo token, a webhook secret or a visitor token (REQ-269, D-3461):
// the engine's credentialTransportOk rule, kept here because a drill runs as plain Node with no
// build. A drill runs on the operator's machine, where a one-word name can resolve through a DNS
// search domain to another host, so it allows http to loopback only.

/** In words, for a refusal message. */
export const DRILL_TRANSPORT_RULE =
  'https, or http only to loopback (localhost, 127.0.0.0/8, [::1])';

/** This machine: `localhost`, 127.0.0.0/8 or `[::1]`, as the URL parser spells them. */
export function isLoopbackHost(hostname) {
  return hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}

/** Whether a drill may send a credential to `url`. A string that doesn't parse is refused. */
export function drillTransportOk(url) {
  const u = typeof url === 'string' ? URL.parse(url) : url;
  if (u === null) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && isLoopbackHost(u.hostname);
}

/** The api a drill's own core compose stack publishes. */
export const LOCAL_API = 'http://localhost:8080';

/** Throws, naming the setting, when a credential may not go to `url`. */
export function assertDrillTransport(url, name) {
  if (!drillTransportOk(url))
    throw new Error(
      `${name} ${String(url)} must be ${DRILL_TRANSPORT_RULE}; no credential was sent`,
    );
}

/** The api base from RELAY_API_URL, or the local stack's, checked before any request. */
export function drillApiBase(env) {
  const base = env.RELAY_API_URL ?? LOCAL_API;
  assertDrillTransport(base, 'RELAY_API_URL');
  return base;
}
