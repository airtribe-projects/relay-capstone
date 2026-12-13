import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { pino } from 'pino';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildApi, type RelayFastify, type RouteRegistrar } from '../../src/app.js';
import { CONSOLE_CSP } from '../../src/console.js';
import { loadApiConfig } from '../../src/config.js';

const TOKEN = 't'.repeat(43);
const config = loadApiConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://relay:relay@localhost:5432/relay',
  RELAY_DEMO_TOKEN: TOKEN,
});
const platform: RouteRegistrar = (app) => {
  app.get('/workflows', () => []);
};

// A stand-in for apps/console/dist: an index, a fingerprinted asset, a dotfile and a file
// outside the root that must never be reachable.
let root = '';
let dist = '';
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'relay-console-'));
  dist = join(root, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Relay</title>');
  writeFileSync(join(dist, 'assets', 'app-1a2b.js'), 'console.log(1)');
  writeFileSync(join(dist, 'assets', 'app-1a2b.js.map'), '{"sourcesContent":["MAP-SOURCE-9c"]}');
  writeFileSync(join(dist, 'assets', 'app-1a2b.js.br'), brotliCompressSync('console.log(1)'));
  writeFileSync(join(dist, 'assets', 'app-1a2b.js.gz'), gzipSync('console.log(1)'));
  writeFileSync(join(dist, 'assets', 'app-1a2b.js.map.br'), brotliCompressSync('MAP-BR-SOURCE'));
  writeFileSync(join(dist, 'favicon.svg'), '<svg/>');
  writeFileSync(join(dist, '.env'), 'SECRET=1');
  writeFileSync(join(root, 'outside.txt'), 'OUTSIDE-CONTENT-7f');
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

let app: RelayFastify | undefined;
function build(consoleDir: string | undefined, lines: string[] = []): RelayFastify {
  const out = new Writable({
    write(chunk: Buffer, _enc, done) {
      lines.push(chunk.toString('utf8'));
      done();
    },
  });
  app = buildApi(config, {
    logger: pino({ level: 'info' }, out),
    platformRoutes: [platform],
    publicRoutes: [],
    ...(consoleDir === undefined ? {} : { consoleDir }),
  });
  return app;
}
afterEach(async () => {
  await app?.close();
});

describe('console serving', () => {
  it('REQ-244: serves the precompressed sibling the client accepts, with the same headers', async () => {
    const api = build(dist);
    const url = '/console/assets/app-1a2b.js';
    const br = await api.inject({ method: 'GET', url, headers: { 'accept-encoding': 'br' } });
    expect(br.statusCode).toBe(200);
    expect(br.headers['content-encoding']).toBe('br');
    expect(br.rawPayload.equals(brotliCompressSync('console.log(1)'))).toBe(true);
    expect(br.headers['content-type']).toContain('javascript');
    expect(br.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(br.headers['content-security-policy']).toBe(CONSOLE_CSP);
    expect(String(br.headers['vary']).toLowerCase()).toContain('accept-encoding');
    const gz = await api.inject({ method: 'GET', url, headers: { 'accept-encoding': 'gzip' } });
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(gz.rawPayload.equals(gzipSync('console.log(1)'))).toBe(true);
    expect(gz.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    const raw = await api.inject({ method: 'GET', url });
    expect(raw.headers['content-encoding']).toBeUndefined();
    expect(raw.body).toBe('console.log(1)');
  });

  it('REQ-244: a source map stays unreachable in every encoding', async () => {
    const api = build(dist);
    for (const enc of ['br', 'gzip', 'br, gzip']) {
      const res = await api.inject({
        method: 'GET',
        url: '/console/assets/app-1a2b.js.map',
        headers: { 'accept-encoding': enc },
      });
      expect(res.statusCode).toBe(404);
    }
    for (const url of [
      '/console/assets/app-1a2b.js.map.br',
      '/console/assets/app-1a2b.js.map.gz',
    ]) {
      const res = await api.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(404);
      expect(res.body, url).not.toContain('MAP');
    }
  });

  it('REQ-244: a file with no compressed sibling is sent as it is to a client that accepts br', async () => {
    const api = build(dist);
    const headers = { 'accept-encoding': 'br, gzip' };
    const icon = await api.inject({ method: 'GET', url: '/console/favicon.svg', headers });
    expect(icon.statusCode).toBe(200);
    expect(icon.headers['content-encoding']).toBeUndefined();
    expect(icon.body).toBe('<svg/>');
    expect(String(icon.headers['vary']).toLowerCase()).toContain('accept-encoding');
    const index = await api.inject({ method: 'GET', url: '/console/', headers });
    expect(index.statusCode).toBe(200);
    expect(index.headers['content-encoding']).toBeUndefined();
    expect(index.body).toContain('<title>Relay</title>');
    expect(index.headers['cache-control']).toBe('no-cache');
  });

  it('REQ-048, REQ-083: /console/ serves the build without auth, with the console CSP', async () => {
    const api = build(dist);
    const index = await api.inject({ method: 'GET', url: '/console/' });
    expect(index.statusCode).toBe(200);
    expect(index.headers['content-type']).toContain('text/html');
    expect(index.body).toContain('<title>Relay</title>');
    expect(index.headers['content-security-policy']).toBe(CONSOLE_CSP);
    expect(index.headers['cache-control']).toBe('no-cache');
    const asset = await api.inject({ method: 'GET', url: '/console/assets/app-1a2b.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['content-security-policy']).toBe(CONSOLE_CSP);
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    // A public/ file isn't fingerprinted, so it must not be cached as immutable.
    const icon = await api.inject({ method: 'GET', url: '/console/favicon.svg' });
    expect(icon.statusCode).toBe(200);
    expect(icon.headers['cache-control']).toBe('no-cache');
    // The build carries no data; the data routes still need the token.
    expect((await api.inject({ method: 'GET', url: '/workflows' })).statusCode).toBe(401);
  });

  it('REQ-048: /console redirects 301 to /console/', async () => {
    const res = await build(dist).inject({ method: 'GET', url: '/console' });
    expect(res.statusCode).toBe(301);
    expect(res.headers['location']).toBe('/console/');
    expect(res.headers['content-security-policy']).toBe(CONSOLE_CSP);
    const query = await build(dist).inject({ method: 'GET', url: '/console?next=//evil.example' });
    expect(query.headers['location']).toBe('/console/');
  });

  it('REQ-048: no SPA fallback, no dotfiles, no source maps and nothing outside the build', async () => {
    const lines: string[] = [];
    const api = build(dist, lines);
    // The encoded forms reach @fastify/static; a refused path is the contract 404, never a
    // logged 500 an unauthenticated caller could repeat.
    for (const url of [
      '/console/runs/run_1',
      '/console/.env',
      '/console/assets/app-1a2b.js.map',
      '/console/../outside.txt',
      '/console/%2e%2e/outside.txt',
      '/console/..%2foutside.txt',
      '/console/%2e%2e%2foutside.txt',
      '/console/..%5coutside.txt',
      '/console//index.html',
      '/console/assets/../../outside.txt',
    ]) {
      const res = await api.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(404);
      expect(res.body, url).not.toContain('SECRET');
      expect(res.body, url).not.toContain('OUTSIDE-CONTENT-7f');
      expect(res.body, url).not.toContain('MAP-SOURCE-9c');
    }
    const errors = lines.filter((l) => /"level":(50|60)/.test(l));
    expect(errors, errors.join('\n')).toEqual([]);
  });

  it('REQ-048: a missing build boots, warns once and answers 404', async () => {
    const lines: string[] = [];
    const api = build(join(root, 'nope'), lines);
    await api.ready();
    expect((await api.inject({ method: 'GET', url: '/console/' })).statusCode).toBe(404);
    const warnings = lines.filter((l) => l.includes('console build not found'));
    expect(warnings).toHaveLength(1);
  });

  it('REQ-083: every response carries nosniff and no-referrer, errors and 404s included', async () => {
    const api = build(undefined);
    for (const url of ['/workflows', '/nope', '/console/']) {
      const res = await api.inject({ method: 'GET', url });
      expect(res.headers['x-content-type-options'], url).toBe('nosniff');
      expect(res.headers['referrer-policy'], url).toBe('no-referrer');
    }
    const bad = await api.inject({ method: 'GET', url: '/%E0%A4%A' });
    expect(bad.headers['x-content-type-options']).toBe('nosniff');
    expect(bad.headers['referrer-policy']).toBe('no-referrer');
  });
});
