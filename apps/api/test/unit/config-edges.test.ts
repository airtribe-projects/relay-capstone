import { describe, expect, it } from 'vitest';
import { ConfigError, loadApiConfig, MIN_TOKEN_LENGTH } from '../../src/config.js';

const STRONG = 'k'.repeat(MIN_TOKEN_LENGTH);
const BASE = { DATABASE_URL: 'postgres://relay:relay@localhost:5432/relay' };
// setTimeout and AbortSignal.timeout take a signed 32-bit delay; one past it misfires or throws.
const TIMER_MAX = 2_147_483_647;

function variables(env: Record<string, string>): readonly string[] {
  try {
    loadApiConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) return err.variables;
    throw err;
  }
  return [];
}

describe('timer settings the runtime can schedule', () => {
  const env = { ...BASE, RELAY_DEMO_TOKEN: STRONG };

  it('REQ-073: API_DRAIN_MS past the timer range stops the api at startup', () => {
    expect(loadApiConfig({ ...env, API_DRAIN_MS: String(TIMER_MAX) }).http.drainMs).toBe(TIMER_MAX);
    expect(variables({ ...env, API_DRAIN_MS: String(TIMER_MAX + 1) })).toEqual(['API_DRAIN_MS']);
  });

  it('REQ-107: AI_TIMEOUT_MS past the timer range stops the api at startup', () => {
    expect(variables({ ...env, AI_TIMEOUT_MS: String(TIMER_MAX) })).toEqual([]);
    expect(variables({ ...env, AI_TIMEOUT_MS: '4294967296' })).toEqual(['AI_TIMEOUT_MS']);
  });
});

describe('base URLs with a query or fragment delimiter', () => {
  it('REQ-419: AI_GATEWAY_ADMIN_URL with a query or fragment is refused, so paths join onto its mount', () => {
    const env = {
      ...BASE,
      RELAY_DEMO_TOKEN: STRONG,
      RELAY_PROFILE: 'production',
      RELAY_AI_GATEWAY: 'true',
      AI_GATEWAY_ADMIN_TOKEN: STRONG,
    };
    expect(variables({ ...env, AI_GATEWAY_ADMIN_URL: 'https://relay.example.com/prism' })).toEqual(
      [],
    );
    for (const url of [
      'https://relay.example.com/prism?x=1',
      'https://relay.example.com/prism?',
      'https://relay.example.com/prism#top',
      'https://relay.example.com/prism#',
    ])
      expect(variables({ ...env, AI_GATEWAY_ADMIN_URL: url }), url).toEqual([
        'AI_GATEWAY_ADMIN_URL',
      ]);
  });

  const kek = Buffer.alloc(32, 8).toString('base64');
  const APPROVALS = {
    ...BASE,
    RELAY_DEMO_TOKEN: STRONG,
    RELAY_PROFILE: 'production',
    RELAY_LOCAL_LOGIN: 'true',
    RELAY_SECRETS: 'true',
    RELAY_SECRETS_KEK: kek,
    RELAY_WEBHOOKS: 'true',
    RELAY_SLACK_APPROVALS: 'true',
    RELAY_SLACK_SIGNING_SECRET: 'a-slack-signing-secret',
    RELAY_TEAMS_APPROVALS: 'true',
    RELAY_TEAMS_APP_ID: '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0',
    RELAY_TEAMS_APP_PASSWORD: 'a-teams-app-client-secret',
    RELAY_TEAMS_TENANT_ID: '11111111-2222-3333-4444-555555555555',
  };

  it('REQ-461: RELAY_PUBLIC_URL with an empty query or fragment is refused, not appended to', () => {
    for (const url of ['https://relay.example.com/app?', 'https://relay.example.com/app#'])
      expect(variables({ ...APPROVALS, RELAY_PUBLIC_URL: url }), url).toEqual(['RELAY_PUBLIC_URL']);
  });

  it('REQ-462: Slack and Teams build their links from the validated public URL', () => {
    const c = loadApiConfig({ ...APPROVALS, RELAY_PUBLIC_URL: 'https://Relay.Example.com/app//' });
    expect(c.slack?.publicUrl).toBe('https://relay.example.com/app');
    expect(c.teams?.publicUrl).toBe('https://relay.example.com/app');
    expect(c.publicUrl).toBe('https://relay.example.com/app');
  });

  it('REQ-771: Checkout refuses a public URL with an empty query, so the return URL stays a path', () => {
    const env = {
      ...BASE,
      RELAY_DEMO_TOKEN: STRONG,
      RELAY_PROFILE: 'production',
      RELAY_BILLING: 'true',
      STRIPE_WEBHOOK_SECRET: 'whsec_current_secret',
      STRIPE_SECRET_KEY: 'k'.repeat(32),
      STRIPE_TEAM_PRICE_ID: 'price_Team123',
    };
    expect(variables({ ...env, RELAY_PUBLIC_URL: 'https://relay.example.com/app?' })).toEqual([
      'RELAY_PUBLIC_URL',
    ]);
  });
});

describe('Stripe signing secrets, checked after the split', () => {
  const READY = {
    ...BASE,
    RELAY_DEMO_TOKEN: STRONG,
    RELAY_PROFILE: 'production',
    RELAY_BILLING: 'true',
  };

  it('REQ-771: a list with no secret in it, or a short secret beside a good one, stops the api', () => {
    for (const secret of [',,,,,,,,,,,,,,,,', ' , , , , , , , , ', 'whsec_current_secret,short'])
      expect(variables({ ...READY, STRIPE_WEBHOOK_SECRET: secret }), secret).toEqual([
        'STRIPE_WEBHOOK_SECRET',
      ]);
  });

  it('REQ-771: a rotation pair of full-length secrets still loads, trimmed', () => {
    expect(
      loadApiConfig({
        ...READY,
        STRIPE_WEBHOOK_SECRET: ' whsec_current_secret , whsec_previous_secret ,',
      }).billing?.webhookSecrets,
    ).toEqual(['whsec_current_secret', 'whsec_previous_secret']);
  });
});
