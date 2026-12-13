// Builds the GitHub wiki pages from the repo docs (REQ-578), run at each gate exit:
//   node scripts/wiki-build.mjs --out <dir> [--diff <wiki-clone>] [--repo owner/name]
// The wiki is a reading copy: README sections become pages (the README-only ones are left out),
// RUNBOOK and CAPACITY are copied whole, and the Architecture page ends with a map of the SAD's
// sections.
// Repo-relative links become blob/tree URLs, links between pages stay wiki links. With --diff it
// prints which pages differ from a checkout of the wiki, so the output is read before it's posted.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';

/** README H2 sections per wiki page, in order; the first heading is the page's own. */
export const README_PAGES = {
  'Use-cases': ['Use cases', 'Built for both sides'],
  Security: ['Security you can check'],
  Setup: ['Setup', 'Console', 'Demo workflows'],
  API: ['API documentation'],
  Architecture: ['Architecture', 'Deployment view'],
  'Design-decisions': ['Design decisions'],
  'Run-state-machine-and-recovery': ['Run state machine', 'Exactly-once recovery approach'],
  Limits: ['Throughput and capacity', 'Known limitations'],
  Questions: ['Questions'],
  Glossary: ['Glossary'],
};
/** README sections that go on Home, after the intro and before the page table. */
const HOME_SECTIONS = ['Quickstart', 'Features', 'Price', 'How a run moves'];
/** README sections kept off the wiki: they carry the review checks and requirement test commands. */
export const README_ONLY = ['For reviewers', 'Verification', 'Published proof'];
/** Old page names kept as one-line stubs, so links to them still land. */
const MOVED = { 'Verification-and-limitations': 'Limits' };
/** Home's page table and the sidebar follow the landing's order. */
const ORDER = [
  'Use-cases',
  'Security',
  'Setup',
  'API',
  'Architecture',
  'Design-decisions',
  'Run-state-machine-and-recovery',
  'Limits',
  'Questions',
  'Glossary',
  'Runbook',
  'Throughput-and-capacity',
];
/** README sections that close Home: the repo docs index and the licence. */
const HOME_FOOTER = ['Docs', 'License'];

/** Whole docs copied as a page, their H1 dropped. */
export const DOC_PAGES = {
  'docs/RUNBOOK.md': 'Runbook',
  'docs/CAPACITY.md': 'Throughput-and-capacity',
};

const TITLES = {
  'Use-cases': [
    'Use cases',
    'Finance, support and IT work to start from, and what ops teams and developers each get',
  ],
  Security: ['Security', 'Audit log, roles, secrets, the SSRF guard and where your data lives'],
  Setup: ['Setup', 'Install, run, the checks, the console and the seeded demo workflows'],
  API: ['API', 'Routes, auth and a first request'],
  Architecture: [
    'Architecture',
    'Context, containers, deployment and a map of the design document',
  ],
  'Design-decisions': ['Design decisions', 'The decisions that shape the engine'],
  'Run-state-machine-and-recovery': [
    'Run state machine and recovery',
    'Run states, and the exactly-once recovery approach',
  ],
  Limits: ['Limits', "Throughput, capacity and what Relay doesn't do yet"],
  Questions: ['Questions', 'Crashes, the AI, your data and hosting it yourself'],
  'Throughput-and-capacity': [
    'Throughput and capacity',
    'What one deployment sustains, daily capacity and how to size workers',
  ],
  Runbook: ['Runbook', 'What to check and do when something misbehaves'],
  Glossary: ['Glossary', 'Terms used across the docs'],
};

/** What each SAD section covers. The build fails if the SAD gains or loses a section, so the map can't go stale. */
export const SAD_MAP = {
  1: 'Scope and quality targets',
  2: 'Actors, outside systems and quality attributes',
  3: 'What the pack and the brief fix',
  4: 'api, worker, console, engine, db and clients, and how they talk',
  5: 'Screens, polling, token handling and the CSP',
  6: 'Node catalog, template resolution, the AI node and its repair retry',
  7: 'Tables, keys, indexes and data governance',
  8: 'States and transitions',
  9: 'Trigger, claim, step, approval, cancel and each crash window',
  10: 'SKIP LOCKED claim, leases, fencing and lock order',
  11: 'Auth, webhook secrets, untrusted payloads and model output',
  12: 'Logs, traces and metrics',
  13: 'Env schema, compose and the container baseline',
  14: 'Support triage, NL compiler and Prism-lite',
  15: 'Every dependency, its version and why',
  16: 'Index of the ADRs',
  17: 'Choices still open or decided, each with its D-entry',
  18: "What can go wrong and what's deferred",
};

/** GitHub's heading anchor. */
export const slug = (heading) =>
  heading
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/ /g, '-');

// Text between readme-only fences stays in the repo docs: grading steps, pack paths, gate commands.
// A fence may close a table row, where GitHub drops it as an extra cell, so the wiki loses whole rows.
const stripMarkers = (text) => {
  // Fences must alternate start, end, start, end; anything else would pair them wrongly.
  const order = [...text.matchAll(/<!-- readme-only:(start|end) -->/g)].map((m) => m[1]);
  if (order.some((kind, i) => kind !== (i % 2 === 0 ? 'start' : 'end')) || order.length % 2 !== 0)
    throw new Error('a readme-only fence is not closed');
  return text
    .replace(/^<!-- doc:[^>]*-->\n/, '')
    .replace(/ ?<!-- v2: [^>]*-->/g, '')
    .replace(/\n?<!-- readme-only:start -->[\s\S]*?<!-- readme-only:end -->/g, '');
};

const REQ = String.raw`REQ-\d+[a-z]?(?: part (?:\d+|one|two|three|four|five))?`;
const REQ_LIST = new RegExp(String.raw`^${REQ}(?:(?:, | and | or )${REQ})*$`);

/** Drops a table column headed "REQ", with its cells, from every row of that table. */
function dropReqColumns(text) {
  const lines = text.split('\n');
  for (let i = 0; i + 1 < lines.length; i++) {
    const cells = (lines[i] ?? '').split('|');
    const col = cells.findIndex((c) => c.trim() === 'REQ');
    if (col <= 0 || !/^\|[\s|:-]+\|$/.test(lines[i + 1] ?? '')) continue;
    for (let j = i; j < lines.length && (lines[j] ?? '').startsWith('|'); j++)
      lines[j] = (lines[j] ?? '')
        .split('|')
        .filter((_, k) => k !== col)
        .join('|');
  }
  return lines.join('\n');
}

/** Drops requirement ids: "REQ-1: " prefixes, and REQ items inside a parenthetical (all of it if nothing else is left). */
export function stripRequirements(text) {
  return (
    dropReqColumns(text)
      .replace(new RegExp(String.raw`\b${REQ}(?:(?:, | and )${REQ})*: `, 'g'), '')
      .replace(/ ?\(([^()\n]*)\)/g, (whole, inner) => {
        if (!/REQ-\d/.test(inner)) return whole;
        const items = inner.split(/[,;] /);
        const kept = items.filter((i) => !REQ_LIST.test(i.trim()));
        if (kept.length === items.length) return whole;
        return kept.length === 0 ? '' : `${whole.startsWith(' ') ? ' ' : ''}(${kept.join(', ')})`;
      })
      // A parenthetical that holds a link has nested brackets, so its REQ ids go one by one.
      .replace(new RegExp(String.raw`, ${REQ}(?=\))`, 'g'), '')
      .replace(
        /\[([^\]]*)\]\(https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/main\/(?:specs\/[^)]*|docs\/traceability\.md[^)]*)\)/g,
        '$1',
      )
  );
}

/** Words and ids that frame the wiki as coursework. Code spans are product strings (`RELAY_PROFILE=graded`, an error message) and pass, except the grading commands `gate:graded` and `test:graded` and paths into `pack/`; the bare folder passes, so the licence can name what it doesn't cover. */
export const NOT_PRODUCT =
  /\b(graded|capstone|assignment|reviewers?|grader)\b|pack\/|REQ-\d+|gate:graded|test:graded/i;

/** "Page:line: text" for every line of a built page that reads as coursework rather than a product. */
export function productVoiceProblems(pages) {
  const problems = [];
  for (const [page, text] of pages)
    text.split('\n').forEach((line, i) => {
      // Link targets are URLs and anchors, not prose.
      const prose = line
        .replace(/\]\([^)\s]*\)/g, ']')
        .replace(/`[^`]*`/g, (span) => (/(gate|test):graded|pack\/[^`]/i.test(span) ? span : ''));
      if (NOT_PRODUCT.test(prose)) problems.push(`${page}:${String(i + 1)}: ${line.trim()}`);
    });
  return problems;
}

/** H2 sections of a Markdown file, headings inside code fences ignored. */
export function sections(text) {
  const out = new Map([['__intro__', '']]);
  let current = '__intro__';
  let fence = false;
  for (const line of text.split(/(?<=\n)/)) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (!fence && line.startsWith('## ')) {
      current = line.slice(3).trim();
      out.set(current, '');
    } else out.set(current, (out.get(current) ?? '') + line);
  }
  return out;
}

/** README anchor -> the wiki page (and anchor) that now holds it. */
function readmeAnchors() {
  const map = new Map();
  for (const [page, heads] of Object.entries(README_PAGES))
    heads.forEach((h, i) => map.set(slug(h), i === 0 ? page : `${page}#${slug(h)}`));
  for (const h of HOME_SECTIONS) map.set(slug(h), `Home#${slug(h)}`);
  map.set('docs', 'Home#docs-in-the-repo');
  map.set('license', 'Home#license');
  return map;
}

/** GitHub anchor -> wiki anchor, for each heading in a doc that loses its REQ ids on the wiki. */
export function movedAnchors(text) {
  const moved = new Map();
  for (const [, heading = ''] of text.matchAll(/^#{1,6} (.+)$/gm)) {
    const before = slug(heading);
    const after = slug(stripRequirements(heading));
    if (before !== after) moved.set(before, after);
  }
  return moved;
}

/** Rewrites the links in a doc at `docPath` for the wiki; `moved` maps a doc path to its movedAnchors. */
export function rewriteLinks(text, docPath, repo, moved = new Map()) {
  const blob = `https://github.com/${repo}/blob/main/`;
  const tree = `https://github.com/${repo}/tree/main/`;
  const anchors = readmeAnchors();
  const dir = posix.dirname(docPath);
  const raw = `https://raw.githubusercontent.com/${repo}/main/`;
  // HTML in the README (banner, badges, the stats picture): images load from raw, links as below.
  const html = text.replace(/\b(src|srcset|href)="([^"]+)"/g, (whole, attr, url) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return whole;
    if (attr !== 'href') return `${attr}="${raw}${posix.normalize(posix.join(dir, url))}"`;
    const md = /\(([^)]*)\)$/.exec(rewriteOne('x', url))?.[1] ?? url;
    return `href="${md}"`;
  });
  // Images render from raw; a blob URL would show the GitHub file page instead of the picture.
  const images = html.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (whole, alt, url) =>
    /^[a-z][a-z0-9+.-]*:/i.test(url)
      ? whole
      : `![${alt}](${raw}${posix.normalize(posix.join(dir, url))})`,
  );
  // A label may hold an image, as in a clickable screenshot: [![alt](src)](href).
  return images.replace(
    /\[((?:[^[\]]|!\[[^\]]*\]\([^)]*\))*)\]\(([^)\s]+)\)/g,
    (whole, label, url) => rewriteOne(label, url, whole),
  );

  // Only wiki pages lose REQ ids from headings; repo files keep GitHub's anchor.
  function follow(doc, frag) {
    return moved.get(doc)?.get(frag) ?? frag;
  }

  function rewriteOne(label, url, whole = `[${label}](${url})`) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return whole;
    if (url.startsWith('#')) {
      if (docPath !== 'README.md') {
        const frag = follow(docPath, url.slice(1));
        return frag === url.slice(1) ? whole : `[${label}](#${frag})`;
      }
      const page = anchors.get(url.slice(1));
      return `[${label}](${page ?? `${blob}README.md${url}`})`;
    }
    const [path = '', frag] = url.split('#');
    const hash = frag ? `#${frag}` : '';
    let target = posix.normalize(posix.join(dir, path));
    if (path.endsWith('/') && !target.endsWith('/')) target += '/';
    if (target === 'README.md' && frag && anchors.has(frag))
      return `[${label}](${anchors.get(frag)})`;
    if (DOC_PAGES[target])
      return `[${label}](${DOC_PAGES[target]}${frag ? `#${follow(target, frag)}` : ''})`;
    return `[${label}](${target.endsWith('/') ? tree : blob}${target}${hash})`;
  }
}

/** The SAD map table; throws if SAD_MAP and the SAD's sections disagree. */
export function sadMap(sad, repo) {
  const heads = [...sad.matchAll(/^## (\d+)\. (.+)$/gm)].map((m) => ({
    n: Number(m[1]),
    title: m[2] ?? '',
  }));
  const listed = Object.keys(SAD_MAP).map(Number);
  const missing = heads.filter((h) => !listed.includes(h.n)).map((h) => h.n);
  const gone = listed.filter((n) => !heads.some((h) => h.n === n));
  if (missing.length > 0 || gone.length > 0)
    throw new Error(
      `SAD_MAP is out of date: add sections ${missing.join(', ') || 'none'}, drop ${gone.join(', ') || 'none'}`,
    );
  const url = `https://github.com/${repo}/blob/main/docs/architecture/SAD.md`;
  const rows = heads.map(
    (h) =>
      `| [${String(h.n)}. ${h.title}](${url}#${slug(`${String(h.n)}. ${h.title}`)}) | ${SAD_MAP[h.n]} |`,
  );
  return `## Design document map\n\nThe full software architecture document is [SAD.md](${url}). Where to find each topic:\n\n| Section | Covers |\n|---|---|\n${rows.join('\n')}\n`;
}

/** Every page, as name -> Markdown. */
export function buildWiki(root, repo = 'geopjinfo/relay') {
  const read = (p) => stripMarkers(readFileSync(join(root, p), 'utf8'));
  const readme = sections(read('README.md'));
  // README anchors come from README_PAGES, so only the copied docs need their moved headings.
  const moved = new Map(Object.keys(DOC_PAGES).map((doc) => [doc, movedAnchors(read(doc))]));
  // Headings lose their REQ ids before links are rewritten, so links follow them to the new anchor.
  // The last pass over every page still runs: spec links are only absolute once rewritten.
  const wikiLinks = (text, doc) => rewriteLinks(stripRequirements(text), doc, repo, moved);
  const mapped = new Set([
    ...Object.values(README_PAGES).flat(),
    ...HOME_SECTIONS,
    ...HOME_FOOTER,
    ...README_ONLY,
    '__intro__',
  ]);
  const unmapped = [...readme.keys()].filter((k) => !mapped.has(k));
  if (unmapped.length > 0)
    throw new Error(`README sections with no wiki page: ${unmapped.join(', ')}`);

  const pages = new Map();
  for (const [page, heads] of Object.entries(README_PAGES)) {
    const body = heads
      .map((h, i) => {
        const text = readme.get(h);
        if (text === undefined) throw new Error(`README has no section '${h}'`);
        return (heads.length > 1 && i > 0 ? `## ${h}\n` : '') + text.replace(/^\n+/, '');
      })
      .join('\n');
    pages.set(page, wikiLinks(body, 'README.md').trimEnd() + '\n');
  }
  pages.set(
    'Architecture',
    `${pages.get('Architecture') ?? ''}\n${sadMap(readFileSync(join(root, 'docs/architecture/SAD.md'), 'utf8'), repo)}`,
  );
  for (const [doc, page] of Object.entries(DOC_PAGES)) {
    const text = read(doc).replace(/^# .*\n\n?/, '');
    pages.set(page, wikiLinks(text, doc).trimEnd() + '\n');
  }

  const order = ORDER.filter((p) => pages.has(p));
  const unordered = [...pages.keys()].filter((p) => !order.includes(p));
  if (unordered.length > 0) throw new Error(`pages missing from ORDER: ${unordered.join(', ')}`);
  for (const [from, to] of Object.entries(MOVED))
    pages.set(from, `This page moved to [${TITLES[to]?.[0] ?? to}](${to}).\n`);
  const table = order.map((p) => `| [${TITLES[p]?.[0] ?? p}](${p}) | ${TITLES[p]?.[1] ?? ''} |`);
  const intro = wikiLinks(readme.get('__intro__') ?? '', 'README.md')
    .replace(/^# .*\n/m, '')
    .trim();
  const section = (h) => wikiLinks(readme.get(h) ?? '', 'README.md').trim();
  const lead = HOME_SECTIONS.map((h) => `## ${h}\n\n${section(h)}`).join('\n\n');
  pages.set(
    'Home',
    `${intro}\n\n${lead}\n\n## Wiki pages\n\n| Page | What's in it |\n|---|---|\n${table.join('\n')}\n\n## Docs in the repo\n\nThe wiki is a reading copy, rebuilt from main at each gate exit. The repo docs are the source of truth.\n\n${section('Docs')}\n\n## License\n\n${section('License')}\n`,
  );
  pages.set(
    '_Sidebar',
    `**[Home](Home)**\n\n${order.map((p) => `- [${TITLES[p]?.[0] ?? p}](${p})`).join('\n')}\n`,
  );
  for (const [name, text] of pages) pages.set(name, stripRequirements(text));
  const problems = productVoiceProblems(pages);
  if (problems.length > 0)
    throw new Error(`wiki pages read as coursework:\n${problems.join('\n')}`);
  return pages;
}

/** Page names whose text differs from a wiki checkout, plus pages only one side has. */
export function diffWiki(pages, wikiDir) {
  const existing = existsSync(wikiDir)
    ? readdirSync(wikiDir)
        .filter((f) => f.endsWith('.md'))
        .map((f) => f.slice(0, -3))
    : [];
  const changed = [...pages.keys()].filter(
    (p) => !existing.includes(p) || readFileSync(join(wikiDir, `${p}.md`), 'utf8') !== pages.get(p),
  );
  const extra = existing.filter((p) => !pages.has(p));
  return { changed, extra };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const out = arg('--out');
  if (!out) {
    console.error(
      'usage: node scripts/wiki-build.mjs --out <dir> [--diff <wiki-clone>] [--repo owner/name]',
    );
    process.exit(2);
  }
  const pages = buildWiki(process.cwd(), arg('--repo'));
  mkdirSync(out, { recursive: true });
  for (const [name, text] of pages) writeFileSync(join(out, `${name}.md`), text);
  console.log(`wrote ${String(pages.size)} pages to ${out}`);
  const against = arg('--diff');
  if (against) {
    const { changed, extra } = diffWiki(pages, against);
    console.log(changed.length ? `changed: ${changed.join(', ')}` : 'no page changed');
    if (extra.length)
      console.log(`only in the wiki (delete by hand if meant): ${extra.join(', ')}`);
  }
}
