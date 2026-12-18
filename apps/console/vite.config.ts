import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, type Plugin, type UserConfig } from 'vite';
import { LAZY_GROUPS, type LazyGroup, lazyGroupOf } from './bundle-budget.js';

// The contract has no /api prefix, so dev proxies these paths as they are (REQ-042).
export const CONTRACT_ROUTES = [
  '/workflows',
  '/workspace',
  '/runs',
  '/approvals',
  '/hooks',
  // The single-use sample capture address the simulator copies (REQ-336).
  '/capture',
  '/ops/flags',
  '/admin/features',
  '/auth',
  '/events',
  '/api-keys',
  '/audit-events',
  '/catalog',
  '/sandbox',
  '/templates',
  '/secrets',
  '/settings/retention',
  '/settings/runtime',
  '/data/erasure',
  '/webhooks',
] as const;
const API_ORIGIN = 'http://localhost:8080';
const BASE = '/console/';

/**
 * Preloads the Latin Plex Sans file, the only face every page needs before first paint
 * (REQ-302). Mono and Latin Extended load when text needs them, so they aren't preloaded.
 */
export function preloadSansFont(): Plugin {
  return {
    name: 'relay-preload-sans',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const file = Object.keys(ctx.bundle ?? {}).find((f) =>
          /(^|\/)ibm-plex-sans-latin-wght-normal-[^/]+\.woff2$/.test(f),
        );
        if (file === undefined) return [];
        // Fonts are fetched in CORS mode, so the preload needs crossorigin to be reused.
        const attrs = { rel: 'preload', href: BASE + file, as: 'font', type: 'font/woff2' };
        return [{ tag: 'link', attrs: { ...attrs, crossorigin: true }, injectTo: 'head' }];
      },
    },
  };
}

const COMPRESSIBLE = /\.(js|css|svg|html|json)$/;
const COMPRESS_MIN_BYTES = 1024;

/**
 * Writes a `.br` and a `.gz` next to each text asset of at least 1 KB, for the api's
 * `preCompressed` static serving (REQ-244). Source maps aren't served, and woff2 and images are
 * already compressed, so none of those get one.
 */
export function precompressAssets(): Plugin {
  let outDir = '';
  return {
    name: 'relay-precompress',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      for (const rel of readdirSync(outDir, { recursive: true, encoding: 'utf8' })) {
        if (!COMPRESSIBLE.test(rel)) continue;
        const file = join(outDir, rel);
        const bytes = readFileSync(file);
        if (bytes.length < COMPRESS_MIN_BYTES) continue;
        writeFileSync(
          `${file}.br`,
          brotliCompressSync(bytes, {
            params: {
              [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
              [zlibConstants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
            },
          }),
        );
        writeFileSync(`${file}.gz`, gzipSync(bytes, { level: 9 }));
      }
    },
  };
}

/** The part of Rolldown's chunking context this config reads. */
interface ModuleGraph {
  getModuleInfo(id: string): { readonly importedIds: readonly string[] } | null;
}

/**
 * Every module `entries` reach through static imports. Type-only imports are gone by the time
 * Rolldown chunks, so only what runs counts.
 */
export function staticallyReached(graph: ModuleGraph, entries: readonly string[]): Set<string> {
  const reached = new Set<string>();
  const pending = [...entries];
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined || reached.has(id)) continue;
    reached.add(id);
    pending.push(...(graph.getModuleInfo(id)?.importedIds ?? []));
  }
  return reached;
}

/**
 * One Rolldown chunk group for a lazy group. A module that a carved group's entries reach goes
 * to that group's chunk instead (D-3029). Rolldown makes every `test` call of a group before its
 * first `name` call, so the entries' full ids are known by the time names are asked for.
 */
export function chunkGroup(group: LazyGroup) {
  const carved = LAZY_GROUPS.filter((g) => g.carvedFrom?.group === group.name);
  const entryIds = new Map<string, string>();
  const reachedBy = new WeakMap<ModuleGraph, readonly [string, Set<string>][]>();
  return {
    test: (id: string) => {
      const path = id.replaceAll('\\', '/');
      for (const g of carved)
        for (const entry of g.carvedFrom?.entries ?? [])
          if (path.endsWith(`/${entry}`)) entryIds.set(entry, id);
      return lazyGroupOf(id) === group.name;
    },
    name: (id: string, ctx: ModuleGraph) => {
      let reached = reachedBy.get(ctx);
      if (reached === undefined) {
        reached = carved.map((g) => {
          const ids = (g.carvedFrom?.entries ?? []).flatMap((e) => entryIds.get(e) ?? []);
          return [g.name, staticallyReached(ctx, ids)] as const;
        });
        reachedBy.set(ctx, reached);
      }
      return reached.find(([, ids]) => ids.has(id))?.[0] ?? group.name;
    },
    // Only the group's own modules: by default Rolldown also pulls in everything they import,
    // React included, and the entry would then load the group's chunk.
    includeDependenciesRecursively: false,
  };
}

export const consoleConfig: UserConfig = {
  // The api serves the build under /console/ (SAD 5.9, REQ-048); dev uses the same base.
  base: BASE,
  resolve: { conditions: ['@relay/source', ...defaultClientConditions] },
  // Tailwind runs at build time only and emits a static stylesheet (REQ-240, ADR-0002).
  plugins: [react(), tailwindcss(), preloadSansFont(), precompressAssets()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: Object.fromEntries(CONTRACT_ROUTES.map((route) => [route, API_ORIGIN])),
  },
  // No data: URIs: default-src 'self' blocks them, so every asset ships as its own file (REQ-083).
  build: {
    sourcemap: true,
    assetsInlineLimit: 0,
    // Each lazy group's modules go into one named chunk, so `pnpm check:bundle` can see that
    // it stays out of the first load and within its budget (REQ-244).
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: LAZY_GROUPS.filter((group) => group.carvedFrom === undefined).map(chunkGroup),
        },
      },
    },
  },
};

// Vite reads the default export; the named one is for tests.
export default defineConfig(consoleConfig);
