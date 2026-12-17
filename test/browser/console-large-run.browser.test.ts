import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '@relay/db';
import { createTestDatabase, type TestDatabase } from '../harness/test-db.js';
import {
  startStack,
  STACK_STOP_MS,
  STACK_TOKEN,
  type InProcessStack,
} from '../e2e/support/in-process-stack.js';
import { memberSession } from './support/console-session.js';

// A 200-step run's page (REQ-245, D-3027): the timeline draws only the rows near the screen and
// the read-only graph only the cards in its view, so the page stays light, and scrolling still
// reaches every step.
const CONSOLE_DIST = fileURLToPath(new URL('../../apps/console/dist/', import.meta.url));
const NO_MOCK_WORLD = 'http://127.0.0.1:9';
const TIMEOUT_MS = 240_000;
const STEPS = 200;
const PRODUCTION = { RELAY_PROFILE: 'production', RELAY_LOCAL_LOGIN: 'true' };
const AUTH = { authorization: `Bearer ${STACK_TOKEN}`, 'content-type': 'application/json' };

let db: TestDatabase | undefined;
let stack: InProcessStack | undefined;
let browser: Browser | undefined;
let runId = '';
let session = '';

function base(): string {
  if (stack === undefined) throw new Error('stack not started');
  return stack.url;
}

/** A string field of an api answer, or a loud failure. */
function field(value: unknown, key: string): string {
  const found: unknown =
    typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
  if (typeof found !== 'string') throw new Error(`no ${key} in ${JSON.stringify(value)}`);
  return found;
}

async function api(method: string, path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`${base()}${path}`, {
    method,
    headers: AUTH,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${String(res.status)} ${await res.text()}`);
  return res.json();
}

async function openRun(): Promise<Page> {
  if (browser === undefined) throw new Error('browser not started');
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  // The signed-in console, whose run page has the timeline and the graph (a token tab keeps v1's).
  await page.context().addCookies([
    {
      name: '__Host-relay_session',
      value: session,
      url: base().replace('http:', 'https:').replace('127.0.0.1', 'localhost'),
      secure: true,
      httpOnly: true,
    },
  ]);
  await page.goto(`${base().replace('127.0.0.1', 'localhost')}/console/#/runs/${runId}`);
  await page.getByRole('table', { name: 'Step timeline' }).waitFor({ timeout: 15_000 });
  return page;
}

beforeAll(async () => {
  if (!existsSync(`${CONSOLE_DIST}index.html`)) {
    throw new Error(`no console build in ${CONSOLE_DIST}: run pnpm build first`);
  }
  db = await createTestDatabase();
  stack = await startStack({
    databaseUrl: db.url,
    mockWorldUrl: NO_MOCK_WORLD,
    consoleDir: CONSOLE_DIST,
    apiEnv: { ...PRODUCTION, RELAY_DEMO_TOKEN_DISABLED: 'false' },
    workerEnv: PRODUCTION,
  });
  session = await memberSession(
    { db: createDb(db.pool) },
    'large-run@example.com',
    'admin',
    'Large Run',
  );
  // Delay steps need no outside service, so the worker finishes the run on its own.
  const nodes = Array.from({ length: STEPS }, (_, i) => ({
    id: `s${String(i + 1)}`,
    type: 'delay',
    params: { seconds: 0 },
    next: i + 1 < STEPS ? `s${String(i + 2)}` : null,
  }));
  await api('POST', '/workflows', {
    id: 'wf_large_run',
    name: 'Two hundred steps',
    trigger: { type: 'manual' },
    entry: 's1',
    limits: { max_steps: STEPS, timeout_seconds: 300, max_ai_tokens: 0 },
    nodes,
  });
  await api('POST', '/workflows/wf_large_run/publish');
  runId = field(await api('POST', '/workflows/wf_large_run/trigger', { input: {} }), 'run_id');
  const until = Date.now() + 120_000;
  for (;;) {
    const status = field(await api('GET', `/runs/${runId}`), 'status');
    if (status === 'succeeded') break;
    if (status === 'failed' || Date.now() > until) throw new Error(`seed run ended ${status}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  browser = await chromium.launch();
}, TIMEOUT_MS);

afterAll(async () => {
  await browser?.close();
  await stack?.stop();
  await db?.drop();
}, STACK_STOP_MS + 5_000);

describe('a 200-step run page (REQ-245)', () => {
  it(
    'REQ-245: the timeline draws the rows near the screen and the graph the cards in view, and scrolling reaches step 200',
    async () => {
      const page = await openRun();
      try {
        const table = page.getByRole('table', { name: 'Step timeline' });
        // Every step still counts for assistive tech: the header row plus 200.
        expect(await table.getAttribute('aria-rowcount')).toBe(String(STEPS + 1));
        await page.locator('.react-flow__node').first().waitFor({ timeout: 15_000 });
        const drawn = await page.evaluate(() => ({
          rows: document.querySelectorAll('[aria-label="Run steps"] tbody tr[aria-rowindex]')
            .length,
          cards: document.querySelectorAll('.react-flow__node').length,
          nodes: document.getElementsByTagName('*').length,
        }));
        expect(drawn.rows).toBeGreaterThan(0);
        expect(drawn.rows).toBeLessThan(STEPS / 2);
        expect(drawn.cards).toBeLessThan(STEPS / 2);
        expect(drawn.nodes).toBeLessThan(5_000);
        const last = page
          .getByRole('region', { name: 'Run steps' })
          .getByRole('link', { name: /^Step ?200$/ });
        expect(await last.count()).toBe(0);
        // Tab from the last drawn step goes on to the next step, not out of the table.
        const region = page.getByRole('region', { name: 'Run steps' });
        const edge = region.getByRole('link').last();
        const seq = Number((await edge.textContent())?.replace(/\D/g, ''));
        await edge.focus();
        await page.keyboard.press('Tab');
        await expect
          .poll(() => page.evaluate(() => document.activeElement?.textContent ?? ''))
          .toMatch(new RegExp(`^Step ?${String(seq + 1)}$`));
        // Down the page in screen-sized steps, as a reader scrolls.
        await expect
          .poll(
            async () => {
              await page.mouse.wheel(0, 800);
              return last.count();
            },
            { timeout: 30_000, interval: 50 },
          )
          .toBe(1);
        expect(await last.getAttribute('href')).toContain('step=200');
      } finally {
        await page.close();
      }
    },
    TIMEOUT_MS,
  );
});
