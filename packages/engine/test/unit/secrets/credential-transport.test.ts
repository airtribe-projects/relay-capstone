import { describe, expect, it } from 'vitest';
import { credentialTransportOk } from '../../../src/secrets/credential-transport.js';

describe('credential transport rule (REQ-269, D-3438)', () => {
  it('REQ-269: a credential goes over https anywhere and over http only to loopback or a service name', () => {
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
      expect(credentialTransportOk(ok), ok).toBe(true);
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
      expect(credentialTransportOk(refused), refused).toBe(false);
  });
});
