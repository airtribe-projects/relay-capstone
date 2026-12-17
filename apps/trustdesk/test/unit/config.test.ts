import { describe, expect, it } from 'vitest';
import { ConfigError, loadTrustdeskConfig } from '../../src/config.js';

const URL_OK = 'postgres://relay:relay@localhost:5432/relay';

describe('trustdesk config', () => {
  it('REQ-540: needs only a database URL and defaults the rest', () => {
    const c = loadTrustdeskConfig({ TRUSTDESK_DATABASE_URL: URL_OK });
    expect(c.http).toEqual({ host: '127.0.0.1', port: 8095, drainMs: 5000 });
    expect(c.dataDir).toBeUndefined();
    expect(c.relay).toEqual({ baseUrl: 'http://127.0.0.1:8080', timeoutMs: 3000 });
    expect(c.authCacheMs).toBe(30_000);
  });

  it('REQ-541: bounds the Relay timeout and the auth cache', () => {
    let err: unknown;
    try {
      loadTrustdeskConfig({
        TRUSTDESK_DATABASE_URL: URL_OK,
        TRUSTDESK_RELAY_URL: 'not a url',
        TRUSTDESK_RELAY_TIMEOUT_MS: '10',
        TRUSTDESK_AUTH_CACHE_MS: '-1',
      });
    } catch (e) {
      err = e;
    }
    if (!(err instanceof ConfigError)) throw new Error('expected a ConfigError');
    expect([...err.variables].sort()).toEqual([
      'TRUSTDESK_AUTH_CACHE_MS',
      'TRUSTDESK_RELAY_TIMEOUT_MS',
      'TRUSTDESK_RELAY_URL',
    ]);
  });

  it('REQ-540: an empty TRUSTDESK_DATA_DIR means the bundled dataset', () => {
    expect(
      loadTrustdeskConfig({ TRUSTDESK_DATABASE_URL: URL_OK, TRUSTDESK_DATA_DIR: '' }).dataDir,
    ).toBeUndefined();
    expect(
      loadTrustdeskConfig({ TRUSTDESK_DATABASE_URL: URL_OK, TRUSTDESK_DATA_DIR: '/pack/data' })
        .dataDir,
    ).toBe('/pack/data');
  });

  it('REQ-540: names every bad variable and never reads Relay variables', () => {
    let err: unknown;
    try {
      loadTrustdeskConfig({
        DATABASE_URL: URL_OK,
        TRUSTDESK_PORT: '70000',
      });
    } catch (e) {
      err = e;
    }
    if (!(err instanceof ConfigError)) throw new Error('expected a ConfigError');
    expect([...err.variables].sort()).toEqual(['TRUSTDESK_DATABASE_URL', 'TRUSTDESK_PORT']);
  });

  it('REQ-541: the Relay URL is http or https, with no credentials in it', () => {
    for (const url of ['ftp://api:8080', 'http://u:p@api:8080', 'file:///etc/passwd'])
      expect(() =>
        loadTrustdeskConfig({ TRUSTDESK_DATABASE_URL: URL_OK, TRUSTDESK_RELAY_URL: url }),
      ).toThrow(ConfigError);
    expect(
      loadTrustdeskConfig({
        TRUSTDESK_DATABASE_URL: URL_OK,
        TRUSTDESK_RELAY_URL: 'https://r.example',
      }).relay.baseUrl,
    ).toBe('https://r.example');
  });

  it("REQ-269: the Relay URL that gets callers' bearer tokens is https, or http only to loopback or a service name", () => {
    // A service name over http needs TRUSTDESK_RELAY_HTTP_HOSTS as well (D-3458).
    const load = (url: string) =>
      loadTrustdeskConfig({
        TRUSTDESK_DATABASE_URL: URL_OK,
        TRUSTDESK_RELAY_URL: url,
        TRUSTDESK_RELAY_HTTP_HOSTS: 'api',
      });
    for (const url of ['https://r.example', 'http://127.0.0.1:8080', 'http://api:8080'])
      expect(load(url).relay.baseUrl).toBe(url);
    for (const url of ['http://relay.example', 'http://203.0.113.9:8080'])
      expect(() => load(url), url).toThrow(ConfigError);
  });

  // The engine's credentialTransportOk cases (packages/engine/test/unit/secrets/
  // credential-transport.test.ts), copied because TrustDesk may not depend on the engine.
  // Every host is named in TRUSTDESK_RELAY_HTTP_HOSTS, so only the copied rule decides.
  it('REQ-269: the Relay URL check gives the same answers as the engine rule it copies', () => {
    const named = [
      'api',
      'prism-lite',
      'relay-trial-chaos-x1y2',
      '127.9.0.1',
      'api.example.com',
      'gateway.example',
      '93.184.216.34',
      '10.0.0.5',
      '[2001:db8::1]',
      'localhost.',
    ].join(',');
    const load = (url: string) =>
      loadTrustdeskConfig({
        TRUSTDESK_DATABASE_URL: URL_OK,
        TRUSTDESK_RELAY_URL: url,
        TRUSTDESK_RELAY_HTTP_HOSTS: named,
      });
    for (const ok of [
      'https://api.example.com/v1',
      'https://93.184.216.34',
      'http://localhost:9001/v1',
      'http://127.0.0.1:8080',
      'http://127.9.0.1',
      'http://[::1]:8090',
      'http://api:8080',
      'http://prism-lite:8090/v1',
      'http://relay-trial-chaos-x1y2:9213',
    ])
      expect(() => load(ok), ok).not.toThrow();
    for (const refused of [
      'http://api.example.com/v1',
      'http://gateway.example/v1',
      'http://93.184.216.34:80',
      'http://10.0.0.5:8080',
      'http://167772165',
      'http://[2001:db8::1]',
      'http://localhost.',
      'ftp://api',
      'not a url',
    ])
      expect(() => load(refused), refused).toThrow(ConfigError);
  });

  it('REQ-541: a remote Relay URL needs https unless TRUSTDESK_RELAY_HTTP_HOSTS names its host', () => {
    const load = (env: Record<string, string>) =>
      loadTrustdeskConfig({ TRUSTDESK_DATABASE_URL: URL_OK, ...env });
    let err: unknown;
    try {
      load({ TRUSTDESK_RELAY_URL: 'http://relay.example:8080' });
    } catch (e) {
      err = e;
    }
    if (!(err instanceof ConfigError)) throw new Error('expected a ConfigError');
    expect(err.variables).toEqual(['TRUSTDESK_RELAY_URL']);
    expect(() =>
      load({ TRUSTDESK_RELAY_URL: 'http://api:8080', TRUSTDESK_RELAY_HTTP_HOSTS: 'other' }),
    ).toThrow(ConfigError);
    for (const url of ['http://localhost:8080', 'http://[::1]:8080', 'https://relay.example'])
      expect(load({ TRUSTDESK_RELAY_URL: url }).relay.baseUrl).toBe(url);
    expect(
      load({ TRUSTDESK_RELAY_URL: 'http://api:8080', TRUSTDESK_RELAY_HTTP_HOSTS: 'db, api' }).relay
        .baseUrl,
    ).toBe('http://api:8080');
  });

  it('REQ-545: the tool token is off unless set, and must be at least 32 characters', () => {
    expect(loadTrustdeskConfig({ TRUSTDESK_DATABASE_URL: URL_OK }).toolToken).toBeNull();
    expect(
      loadTrustdeskConfig({ TRUSTDESK_DATABASE_URL: URL_OK, TRUSTDESK_TOOL_TOKEN: '' }).toolToken,
    ).toBeNull();
    const token = 't'.repeat(32);
    expect(
      loadTrustdeskConfig({ TRUSTDESK_DATABASE_URL: URL_OK, TRUSTDESK_TOOL_TOKEN: token })
        .toolToken,
    ).toBe(token);
    for (const bad of ['short', `${'t'.repeat(32)} x`]) {
      expect(() =>
        loadTrustdeskConfig({ TRUSTDESK_DATABASE_URL: URL_OK, TRUSTDESK_TOOL_TOKEN: bad }),
      ).toThrow(ConfigError);
    }
  });
});
