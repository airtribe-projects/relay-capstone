import { describe, expect, it } from 'vitest';
import { scrubParams } from '../../../src/services/workspace-template-service.js';
import { TemplateManifest } from '@relay/contract';

const R = '[Redacted]';

describe('workspace template secret stripping', () => {
  it('REQ-345: masks every value sent under a credential-looking name in a named group, whatever its type', () => {
    const params = {
      query: { access_key: 'k_q_55', page: '2' },
      path: { token: 7 },
      header: { 'X-Auth': { token: 'x' }, Accept: 'json' },
      headers: { 'X-Api-Key': 12345, 'Content-Type': 'application/json' },
      body: { note: 'kept' },
    };
    expect(scrubParams(params, params, 'params', false)).toEqual({
      query: { access_key: R, page: '2' },
      path: { token: R },
      header: { 'X-Auth': R, Accept: 'json' },
      headers: { 'X-Api-Key': R, 'Content-Type': 'application/json' },
      body: { note: 'kept' },
    });
  });

  it('REQ-345: keeps a secret reference, which is a name, and puts back one the read path masked', () => {
    const source = {
      headers: { Authorization: { $secret: 'CRM' } },
      query: { api_key: { $connection: 'c' } },
    };
    const redacted = { headers: { Authorization: R }, query: { api_key: { $connection: 'c' } } };
    expect(scrubParams(redacted, source, 'params', false)).toEqual(source);
  });

  it('REQ-345: masks credentials in a URL, keeping it a URL', () => {
    const params = { url: 'https://bob:pw@h.test/x?api_key=k1&page=2&sig=abc' };
    expect(scrubParams(params, params, 'params', false)).toEqual({
      url: `https://${R}@h.test/x?api_key=${R}&page=2&sig=${R}`,
    });
  });
});

describe('workspace template credentials, encoded and referenced', () => {
  it('REQ-345: masks a URL query value whose credential name is percent-encoded, keeping the name as written', () => {
    const params = { url: 'https://h.test/x?%74oken=t1&%61pi_%6Bey=k1&page=2&bad%zz=ok' };
    expect(scrubParams(params, params, 'params', false)).toEqual({
      url: `https://h.test/x?%74oken=${R}&%61pi_%6Bey=${R}&page=2&bad%zz=ok`,
    });
  });

  it('REQ-345: a manifest keeps a $connection reference in an http_request credential header and still refuses a literal', () => {
    const manifest = (auth: unknown) => ({
      id: 'tpl',
      definition: {
        id: 'wf_t',
        name: 'T',
        trigger: { type: 'manual' },
        entry: 'call',
        limits: { max_steps: 5 },
        nodes: [
          {
            id: 'call',
            type: 'http_request',
            params: {
              method: 'GET',
              url: 'https://crm.example/x',
              headers: { Authorization: auth },
            },
            next: null,
          },
        ],
      },
      fields: [],
      samples: [],
    });
    const headerIssues = (auth: unknown): unknown[] => {
      const parsed = TemplateManifest.safeParse(manifest(auth));
      return parsed.success ? [] : parsed.error.issues.filter((i) => i.path.includes('headers'));
    };
    expect(headerIssues({ $connection: 'CRM' })).toEqual([]);
    expect(headerIssues({ $secret: 'CRM' })).toEqual([]);
    expect(headerIssues('Bearer tok')).toHaveLength(1);
    expect(headerIssues({ $connection: 'not a name' })).toHaveLength(1);
  });
});
