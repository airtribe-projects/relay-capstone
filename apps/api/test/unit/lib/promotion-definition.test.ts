import { describe, expect, it } from 'vitest';
import type { WorkflowDefinition } from '@relay/engine';
import { literalCredentials } from '../../../src/lib/promotion-definition.js';

const withParams = (params: Record<string, unknown>): WorkflowDefinition => ({
  id: 'wf_p',
  name: 'P',
  trigger: { type: 'manual' },
  entry: 'call',
  limits: { max_steps: 5 },
  nodes: [{ id: 'call', type: 'http_request', params, next: null }],
});

const paths = (params: Record<string, unknown>): string[] =>
  literalCredentials(withParams(params)).map((f) => f.path);

describe('promotion credential scan (REQ-590)', () => {
  it('REQ-590: a fixed credential next to a template is refused; a value made only of templates passes', () => {
    expect(
      paths({ url: 'https://a.example', query: { api_key: 'sk_live{{trigger.body.x}}' } }),
    ).toEqual(['nodes.0.params.query.api_key']);
    expect(paths({ url: 'https://a.example?token=sk_live{{trigger.body.x}}' })).toEqual([
      'nodes.0.params.url',
    ]);
    expect(
      paths({
        url: 'https://a.example?token={{trigger.body.token}}',
        query: { api_key: '{{trigger.body.token}}', cursor: '{{nodes.page.output.next}}' },
      }),
    ).toEqual([]);
  });

  it('REQ-590: a templated url is still searched for a fixed query credential and userinfo', () => {
    expect(paths({ url: '{{trigger.body.base}}/resource?api_key=literal-secret' })).toEqual([
      'nodes.0.params.url',
    ]);
    expect(paths({ url: 'https://user:pw@{{trigger.body.host}}/x' })).toEqual([
      'nodes.0.params.url',
    ]);
    expect(paths({ url: '{{trigger.body.base}}/resource?page={{trigger.body.page}}' })).toEqual([]);
  });

  it('REQ-590: a credential header nested inside another header value is refused, as reads redact it', () => {
    expect(
      paths({
        url: 'https://a.example',
        headers: {
          Accept: 'json',
          'X-Forward': { headers: { Authorization: 'Bearer literal' } },
          'X-Proxy': { headers: { Authorization: { $secret: 'S' } } },
        },
      }),
    ).toEqual(['nodes.0.params.headers.X-Forward.headers.Authorization']);
  });
});
