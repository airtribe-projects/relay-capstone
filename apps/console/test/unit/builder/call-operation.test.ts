import { describe, expect, it } from 'vitest';
import type { IntegrationOperation } from '@relay/contract';
import {
  authOptions,
  connectionFor,
  groupValue,
  scalarFrom,
  withConnection,
  withGroupValue,
  firstServer,
  operationForm,
  pickOperation,
  pinIn,
  pinOf,
  sameServerOrigin,
  searchOperations,
  type OperationSummary,
} from '../../../src/builder/call-operation.js';

const op = (
  id: string,
  method: OperationSummary['method'],
  path: string,
  tags: string[] = [],
  description?: string,
): OperationSummary => ({
  id,
  name: id,
  method,
  path,
  tags,
  ...(description === undefined ? {} : { description }),
});

const OPS = [
  op('ListCharges', 'get', '/v1/charges', ['charges']),
  op('PostCharges', 'post', '/v1/charges', ['charges'], 'Create a charge'),
  op('GetCustomer', 'get', '/v1/customers/{id}', ['customers']),
  op('RefundCharge', 'post', '/v1/refunds', ['refunds'], 'Refund a charge'),
];

describe('REQ-494: operation search', () => {
  it('REQ-494: every word must match; name hits sort before path or tag hits', () => {
    expect(searchOperations(OPS, 'charge').map((o) => o.id)).toEqual([
      'ListCharges',
      'PostCharges',
      'RefundCharge',
    ]);
    expect(searchOperations(OPS, 'post charge').map((o) => o.id)).toEqual([
      'PostCharges',
      'RefundCharge',
    ]);
    expect(searchOperations(OPS, 'customers').map((o) => o.id)).toEqual(['GetCustomer']);
    expect(searchOperations(OPS, 'nothing here')).toEqual([]);
  });

  it('REQ-494: TRACE operations are never offered, since the step has no TRACE method', () => {
    expect(
      searchOperations([op('Trace', 'trace', '/v1/charges'), ...OPS], 'charges'),
    ).not.toContainEqual(expect.objectContaining({ id: 'Trace' }));
  });

  it('REQ-494: an empty query lists operations in spec order, capped', () => {
    expect(searchOperations(OPS, '  ', 2).map((o) => o.id)).toEqual(['ListCharges', 'PostCharges']);
  });
});

describe('REQ-494: operation pin', () => {
  it('REQ-494: pins integration, version, operation id and the upper-case method', () => {
    const pin = pinOf('stripe', 3, op('PostCharges', 'post', '/v1/charges'));
    expect(pin).toEqual({
      integration: 'stripe',
      version: 3,
      operation: 'PostCharges',
      method: 'POST',
    });
    expect(pinIn(pin)).toEqual(pin);
  });

  it('REQ-494: a half-filled or wrongly typed pin reads as no pin', () => {
    expect(
      pinIn({ integration: 'stripe', version: '3', operation: 'x', method: 'GET' }),
    ).toBeNull();
    expect(pinIn({ integration: 'stripe', version: 0, operation: 'x', method: 'GET' })).toBeNull();
    expect(pinIn({ integration: '', version: 1, operation: 'x', method: 'GET' })).toBeNull();
    expect(pinIn(null)).toBeNull();
  });

  it('REQ-494: re-picking keeps values the new operation still takes and drops the rest', () => {
    const form = operationForm({
      type: 'object',
      properties: {
        path: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      },
    });
    const next = pickOperation(
      {
        integration: 'stripe',
        version: 1,
        operation: 'A',
        method: 'POST',
        path: { id: '{{input.id}}', gone: 'x' },
        query: { limit: 5 },
        body: { a: 1 },
        auth: { Authorization: { $connection: 'stripe' } },
      },
      { integration: 'stripe', version: 4, operation: 'GetCustomer', method: 'GET' },
      form,
      true,
    );
    expect(next).toEqual({
      integration: 'stripe',
      version: 4,
      operation: 'GetCustomer',
      method: 'GET',
      path: { id: '{{input.id}}' },
      auth: { Authorization: { $connection: 'stripe' } },
    });
  });
  it('REQ-494: re-picking keeps a header value whatever its spelling, as HTTP matches names', () => {
    const form = operationForm({
      type: 'object',
      properties: {
        header: { type: 'object', properties: { 'x-example': { type: 'string' } } },
        query: { type: 'object', properties: { limit: { type: 'integer' } } },
      },
    });
    const next = pickOperation(
      { integration: 'stripe', header: { 'X-Example': 'v' }, query: { Limit: 5 } },
      { integration: 'stripe', version: 2, operation: 'A', method: 'GET' },
      form,
      true,
    );
    expect(next['header']).toEqual({ 'x-example': 'v' });
    // Query names stay case-sensitive.
    expect(next).not.toHaveProperty('query');
  });

  it('REQ-494: re-picking keeps the exact spelling when old params hold a header twice', () => {
    const form = operationForm({
      type: 'object',
      properties: { header: { type: 'object', properties: { 'x-example': { type: 'string' } } } },
    });
    const pin = { integration: 'stripe', version: 2, operation: 'A', method: 'GET' } as const;
    for (const header of [
      { 'x-example': 'exact', 'X-Example': 'other' },
      { 'X-Example': 'other', 'x-example': 'exact' },
    ]) {
      expect(pickOperation({ integration: 'stripe', header }, pin, form, true)['header']).toEqual({
        'x-example': 'exact',
      });
    }
  });

  it('REQ-494: a connection chosen for another integration is dropped on re-pick', () => {
    const next = pickOperation(
      { integration: 'github', auth: { Authorization: { $connection: 'gh' } } },
      { integration: 'stripe', version: 1, operation: 'A', method: 'GET' },
      operationForm(undefined),
      true,
    );
    expect(next).not.toHaveProperty('auth');
  });

  it('REQ-494: a connection is dropped when a re-pick moves the call to another origin', () => {
    const prev = { integration: 'stripe', auth: { Authorization: { $connection: 'stripe' } } };
    const pin = { integration: 'stripe', version: 2, operation: 'A', method: 'GET' };
    const old = ['https://api.stripe.com/v1'];
    const moved = sameServerOrigin(old, ['https://eu.stripe.com/v1']);
    expect(moved).toBe(false);
    expect(pickOperation(prev, pin, operationForm(undefined), moved)).not.toHaveProperty('auth');
    const same = sameServerOrigin(old, ['https://api.stripe.com/v2']);
    expect(same).toBe(true);
    expect(pickOperation(prev, pin, operationForm(undefined), same)).toHaveProperty('auth');
    // The old operation couldn't be read: nothing says the connection still fits.
    expect(sameServerOrigin(null, old)).toBe(false);
  });
});

describe('REQ-494: target server', () => {
  it('REQ-494: picks the first absolute http(s) server as the worker does', () => {
    expect(
      firstServer([
        '/relative',
        'https://{region}.example.com',
        'ftp://files.example.com',
        'https://api.example.com/v1?x=1',
        'https://api.stripe.com/',
        'https://second.example.com',
      ]),
    ).toBe('https://api.stripe.com/');
    expect(firstServer(['/only-relative'])).toBeNull();
  });
});

describe('REQ-494: operation form', () => {
  it('REQ-494: one field per path, query and header property, and a body flag', () => {
    const form = operationForm({
      type: 'object',
      properties: {
        path: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        query: {
          type: 'object',
          properties: {
            limit: { type: 'integer', description: 'page size' },
            sort: { type: 'string', enum: ['asc', 'desc'] },
            expand: { type: 'array' },
          },
        },
        header: { type: 'object', properties: { 'x-trace': { type: 'string' } } },
        body: { type: 'object' },
      },
      required: ['path', 'body'],
    });
    expect(form.fields).toEqual([
      { group: 'path', name: 'id', required: true, type: 'string', options: [] },
      {
        group: 'query',
        name: 'limit',
        required: false,
        type: 'integer',
        options: [],
        description: 'page size',
      },
      { group: 'query', name: 'sort', required: false, type: 'string', options: ['asc', 'desc'] },
      { group: 'query', name: 'expand', required: false, type: 'array', options: [] },
      { group: 'header', name: 'x-trace', required: false, type: 'string', options: [] },
    ]);
    expect(form.body).toEqual({ required: true });
  });

  it('REQ-494: an unexpected schema gives an empty form rather than a crash', () => {
    expect(operationForm(null)).toEqual({ fields: [], body: null });
    expect(operationForm({ properties: { path: 'nope' } })).toEqual({ fields: [], body: null });
  });

  it('REQ-494: an enum with a non-string value keeps every value reachable through JSON input', () => {
    const form = operationForm({
      properties: {
        query: { properties: { limit: { enum: [1, 'auto'] }, mode: { enum: ['a', 'b'] } } },
      },
    });
    expect(form.fields).toEqual([
      { group: 'query', name: 'limit', required: false, type: 'json', options: [] },
      { group: 'query', name: 'mode', required: false, type: 'json', options: ['a', 'b'] },
    ]);
  });
});

type Auth = Pick<IntegrationOperation, 'security' | 'auth_schemes'>;

describe('REQ-494: auth choices', () => {
  const schemes: Auth['auth_schemes'] = [
    { name: 'bearerAuth', scheme: { kind: 'bearer', connection_types: ['bearer'] } },
    {
      name: 'apiKey',
      scheme: { kind: 'api_key', connection_types: ['api_key'], header: 'X-Api-Key' },
    },
    {
      name: 'cookie',
      scheme: { kind: 'unsupported', connection_types: [], reason: 'an API key in the cookie' },
    },
  ];

  it('REQ-494: lists each alternative with the header its connection fills', () => {
    expect(
      authOptions({
        security: [['bearerAuth'], ['apiKey', 'cookie'], ['apiKey']],
        auth_schemes: schemes,
      }),
    ).toEqual({
      kind: 'choices',
      optional: false,
      alternatives: [
        [{ scheme: 'bearerAuth', header: 'Authorization', connectionTypes: ['bearer'] }],
        [{ scheme: 'apiKey', header: 'X-Api-Key', connectionTypes: ['api_key'] }],
      ],
    });
  });

  it('REQ-494: an alternative needing two credentials in one header is not offered', () => {
    const both: Auth['auth_schemes'] = [
      ...schemes,
      { name: 'basicAuth', scheme: { kind: 'basic', connection_types: ['basic'] } },
      {
        name: 'lowerKey',
        scheme: { kind: 'api_key', connection_types: ['api_key'], header: 'x-api-key' },
      },
    ];
    expect(
      authOptions({
        security: [
          ['bearerAuth', 'basicAuth'],
          ['apiKey', 'lowerKey'],
          ['bearerAuth', 'apiKey'],
        ],
        auth_schemes: both,
      }),
    ).toEqual({
      kind: 'choices',
      optional: false,
      alternatives: [
        [
          { scheme: 'bearerAuth', header: 'Authorization', connectionTypes: ['bearer'] },
          { scheme: 'apiKey', header: 'X-Api-Key', connectionTypes: ['api_key'] },
        ],
      ],
    });
    expect(
      authOptions({ security: [['bearerAuth', 'basicAuth'], []], auth_schemes: both }),
    ).toEqual({ kind: 'none' });
  });

  it('REQ-494: tells no auth, unsupported and unknown apart', () => {
    expect(authOptions({ security: [], auth_schemes: schemes })).toEqual({ kind: 'none' });
    expect(authOptions({ security: [['bearerAuth'], []], auth_schemes: schemes })).toEqual({
      kind: 'choices',
      optional: true,
      alternatives: [
        [{ scheme: 'bearerAuth', header: 'Authorization', connectionTypes: ['bearer'] }],
      ],
    });
    expect(authOptions({ security: [['cookie'], []], auth_schemes: schemes })).toEqual({
      kind: 'none',
    });
    expect(authOptions({ security: null, auth_schemes: schemes })).toEqual({ kind: 'unsupported' });
    expect(authOptions({ security: [['cookie']], auth_schemes: schemes })).toEqual({
      kind: 'unsupported',
    });
    expect(authOptions({ auth_schemes: schemes })).toEqual({ kind: 'unknown' });
    expect(authOptions({ security: [], auth_schemes: null })).toEqual({ kind: 'unknown' });
  });

  it('REQ-494: sets, reads and clears a header connection whatever its spelling', () => {
    const auth = withConnection(
      { authorization: { $connection: 'old' }, 'X-Other': { $connection: 'k' } },
      'Authorization',
      'stripe',
    );
    expect(auth).toEqual({
      'X-Other': { $connection: 'k' },
      Authorization: { $connection: 'stripe' },
    });
    expect(connectionFor(auth, 'AUTHORIZATION')).toBe('stripe');
    expect(connectionFor(auth, 'X-Missing')).toBeNull();
    expect(
      withConnection({ Authorization: { $connection: 'stripe' } }, 'authorization', null),
    ).toBeUndefined();
  });
});

describe('REQ-494: parameter values', () => {
  it('REQ-494: sets and clears one value of a group', () => {
    expect(groupValue({ path: { id: 'a' } }, 'path', 'id')).toBe('a');
    expect(groupValue({ path: { id: 'a' } }, 'query', 'id')).toBeUndefined();
    expect(withGroupValue({ id: 'a', b: 1 }, 'id', 'c')).toEqual({ b: 1, id: 'c' });
    expect(withGroupValue({ id: 'a' }, 'id', undefined)).toBeUndefined();
    expect(withGroupValue(undefined, 'id', 2)).toEqual({ id: 2 });
    // Header names match whatever their spelling, and a new value replaces the other spelling.
    expect(groupValue({ header: { 'X-Trace': 't' } }, 'header', 'x-trace')).toBe('t');
    expect(withGroupValue({ 'X-Trace': 't' }, 'x-trace', 'u', true)).toEqual({ 'x-trace': 'u' });
  });

  it('REQ-494: typed text becomes the type the check expects, and a template stays text', () => {
    expect(scalarFrom({ type: 'integer' }, ' 42 ')).toBe(42);
    expect(scalarFrom({ type: 'integer' }, '4.5')).toBe('4.5');
    expect(scalarFrom({ type: 'number' }, '4.5')).toBe(4.5);
    expect(scalarFrom({ type: 'number' }, '{{trigger.body.n}}')).toBe('{{trigger.body.n}}');
    expect(scalarFrom({ type: 'boolean' }, 'true')).toBe(true);
    expect(scalarFrom({ type: 'string' }, '42')).toBe('42');
    expect(scalarFrom({ type: 'integer' }, undefined)).toBeUndefined();
  });
});
