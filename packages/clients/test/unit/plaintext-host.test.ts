import { describe, expect, it } from 'vitest';
import { plaintextCredentialHost } from '../../src/http/plaintext-host.js';

describe('plaintext credential hosts (REQ-274)', () => {
  it('REQ-274: only a loopback address or a one-word service name may receive a credential in the clear', () => {
    for (const host of ['localhost', '127.0.0.1', '127.8.0.1', '[::1]', 'otel-collector', 'api']) {
      expect(plaintextCredentialHost(host), host).toBe(true);
    }
    for (const host of [
      'collector.example.com',
      '10.0.0.5',
      '[fd00::1]',
      '2130706433',
      '0x7f000001',
      'localhost.example.com',
      '',
    ]) {
      expect(plaintextCredentialHost(host), host).toBe(false);
    }
  });
});
