import { spawnSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// REQ-800 (D-3332): the real Authelia with the VPS monitoring's own authelia.yml, started the way
// its compose file starts it, answers the edge's forward-auth check. A request with no session
// goes to the portal, a password alone isn't enough, and a session with the TOTP step passes with
// the user in Remote-User. Another domain is refused outright.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');
const IMAGE =
  /image: (authelia\/authelia:\S+)/.exec(
    read('deploy/hosted-trial/vps/monitor/compose.yaml'),
  )?.[1] ?? 'missing';
const DOMAIN = 'relay.example.com';
// Made per run so no credential-shaped literal sits in the repo.
const PASSWORD = randomBytes(18).toString('base64url');
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_KEY = randomBytes(20);
// RFC 4648 base32 of the 160-bit key (no padding needed), registered with Authelia's own CLI.
const TOTP_SECRET = (
  [...TOTP_KEY]
    .map((b) => b.toString(2).padStart(8, '0'))
    .join('')
    .match(/.{5}/g) ?? []
)
  .map((chunk) => BASE32.charAt(parseInt(chunk, 2)))
  .join('');
const totp = (at: number): string => {
  const key = TOTP_KEY;
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac('sha1', key).update(counter).digest();
  const offset = (h[h.length - 1] ?? 0) & 0xf;
  return String((h.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
};

let authelia: StartedTestContainer;
let base: string;

beforeAll(async () => {
  const hash = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'none',
      IMAGE,
      'authelia',
      'crypto',
      'hash',
      'generate',
      'argon2',
      '--password',
      PASSWORD,
    ],
    { encoding: 'utf8' },
  );
  const digest = /Digest: (\S+)/.exec(hash.stdout)?.[1];
  if (digest === undefined) throw new Error(`no digest: ${hash.stderr}`);
  authelia = await new GenericContainer(IMAGE)
    .withEnvironment({
      X_AUTHELIA_CONFIG_FILTERS: 'template',
      RELAY_MONITOR_DOMAIN: DOMAIN,
      AUTHELIA_SESSION_SECRET: 's'.repeat(64),
      AUTHELIA_STORAGE_ENCRYPTION_KEY: 'k'.repeat(64),
      AUTHELIA_IDENTITY_VALIDATION_RESET_PASSWORD_JWT_SECRET: 'j'.repeat(64),
    })
    .withCopyContentToContainer([
      {
        content: read('deploy/hosted-trial/vps/monitor/authelia.yml'),
        target: '/config/configuration.yml',
      },
      {
        content: `users:\n  admin:\n    displayname: "Ops"\n    email: "ops@${DOMAIN}"\n    password: "${digest}"\n`,
        target: '/config/users.yml',
      },
    ])
    // The compose file gives it a named volume here.
    .withTmpFs({ '/data': 'rw' })
    // As the compose file runs it: authelia itself, not the image's chown-and-su-exec entrypoint.
    .withEntrypoint(['authelia'])
    .withCommand(['--config', '/config/configuration.yml'])
    .withExposedPorts(9091)
    .withWaitStrategy(Wait.forLogMessage(/Startup complete/))
    .start();
  base = `http://${authelia.getHost()}:${String(authelia.getMappedPort(9091))}/authelia`;
  const registered = await authelia.exec([
    'authelia',
    'storage',
    'user',
    'totp',
    'generate',
    'admin',
    '--secret',
    TOTP_SECRET,
    '--config',
    '/config/configuration.yml',
  ]);
  if (registered.exitCode !== 0) throw new Error(registered.output);
}, 180_000);

afterAll(async () => {
  await authelia.stop();
});

// What the edge's forward_auth sends: the original request's scheme, host and path.
const forwarded = (uri: string) => ({
  'X-Forwarded-Proto': 'https',
  'X-Forwarded-Host': DOMAIN,
  'X-Forwarded-Uri': uri,
  'X-Forwarded-Method': 'GET',
  'X-Forwarded-For': '203.0.113.7',
});

async function check(
  uri: string,
  cookie?: string,
  host = DOMAIN,
  extra: Record<string, string> = {},
) {
  return fetch(`${base}/api/authz/forward-auth`, {
    redirect: 'manual',
    headers: {
      ...forwarded(uri),
      'X-Forwarded-Host': host,
      ...(cookie === undefined ? {} : { Cookie: cookie }),
      ...extra,
    },
  });
}
const basic = (user: string, password: string) => ({
  Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
});

const portalHeaders = (cookie?: string) => ({
  'Content-Type': 'application/json',
  'X-Forwarded-Proto': 'https',
  'X-Forwarded-Host': DOMAIN,
  'X-Forwarded-For': '203.0.113.7',
  Origin: `https://${DOMAIN}`,
  ...(cookie === undefined ? {} : { Cookie: cookie }),
});

async function firstFactor(password: string) {
  return fetch(`${base}/api/firstfactor`, {
    method: 'POST',
    headers: portalHeaders(),
    body: JSON.stringify({ username: 'admin', password, keepMeLoggedIn: false }),
  });
}

const sessionOf = (r: Response) =>
  /authelia_session=[^;]+/.exec(r.headers.get('set-cookie') ?? '')?.[0];

describe('REQ-800: Authelia in front of the ops paths', () => {
  it('REQ-800: a request with no session is sent to the portal, which carries where it was going', async () => {
    for (const uri of [
      '/grafana/',
      '/prometheus/graph',
      '/jaeger/search',
      '/pgweb/trial/',
      '/docs',
    ]) {
      const r = await check(uri);
      expect(r.status, uri).toBe(302);
      const location = new URL(r.headers.get('location') ?? '');
      expect(`${location.origin}${location.pathname}`, uri).toBe(`https://${DOMAIN}/authelia/`);
      expect(location.searchParams.get('rd'), uri).toBe(`https://${DOMAIN}${uri}`);
    }
  });

  it('REQ-800: the right password alone signs in to the first step but opens no ops path', async () => {
    expect((await firstFactor('wrong-password')).status).toBe(401);
    const signIn = await firstFactor(PASSWORD);
    expect(signIn.status).toBe(200);
    const cookie = sessionOf(signIn);
    expect(cookie).toBeDefined();
    const r = await check('/grafana/', cookie);
    expect(r.status).not.toBe(200);
    expect(r.headers.get('remote-user')).toBeNull();
    // Nor does the password sent as a header instead of through the portal: cookie sessions only.
    for (const header of [
      basic('admin', PASSWORD),
      { 'Proxy-Authorization': basic('admin', PASSWORD).Authorization },
    ]) {
      const viaHeader = await check('/grafana/', undefined, DOMAIN, header);
      expect(viaHeader.status).not.toBe(200);
      expect(viaHeader.headers.get('remote-user')).toBeNull();
    }
  });

  it('REQ-800: with the TOTP step too, each ops path passes and names the user; another domain is refused', async () => {
    const signIn = await firstFactor(PASSWORD);
    const cookie = sessionOf(signIn);
    const second = await fetch(`${base}/api/secondfactor/totp`, {
      method: 'POST',
      headers: portalHeaders(cookie),
      body: JSON.stringify({ token: totp(Date.now()) }),
    });
    expect(second.status).toBe(200);
    const elevated = sessionOf(second) ?? cookie;
    for (const uri of ['/grafana/', '/prometheus/graph', '/jaeger/search', '/docs']) {
      const r = await check(uri, elevated);
      expect(r.status, uri).toBe(200);
      expect(r.headers.get('remote-user'), uri).toBe('admin');
    }
    // pgweb's own login rides along in Authorization; Authelia neither reads it nor minds it.
    const pgweb = await check('/pgweb/trial/', elevated, DOMAIN, basic('ops', 'pgweb-password'));
    expect(pgweb.status).toBe(200);
    expect(pgweb.headers.get('remote-user')).toBe('admin');
    const elsewhere = await check('/grafana/', elevated, 'other.example.com');
    expect(elsewhere.status).not.toBe(200);
    expect(elsewhere.headers.get('remote-user')).toBeNull();
  });
});
