import {
  filesOf,
  proofAnchor,
  REPO,
  type Claim,
  type ClaimsData,
  type Limit,
  type Measured,
  type Proof,
} from './claims.js';

// Renders the proof list twice from one source: the site's proof page and docs/proof.md for
// readers on GitHub. Both are committed and a test fails when either drifts from the data.

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const md = (s: string): string => s.replace(/\|/g, '\\|');

const repoLink = (path: string): string => {
  const [file = '', anchor] = path.split('#');
  return `${REPO}/blob/main/${file}${anchor === undefined ? '' : `#${anchor}`}`;
};
const commitLink = (commit: string): string => `${REPO}/commit/${commit}`;

interface Row {
  readonly id: string;
  readonly what: string;
  readonly result: string;
  readonly date: string | null;
  readonly commit: string | null;
  readonly command: string | null;
  readonly record: { readonly label: string; readonly path: string } | null;
  readonly caveat: string | null;
}

const LEAD_PROOF_ID = 'gate-duplicates';
const LEAD_TITLE = 'Duplicate side effects after a live kill -9';

function rowOf(id: string, data: ClaimsData, byReq: ReadonlyMap<string, readonly string[]>): Row {
  const proof: Proof | undefined = data.proofs.find((p) => p.id === id);
  if (proof?.kind === 'tests') {
    const files = filesOf(proof, byReq);
    return {
      id,
      what: `${proof.what} (${proof.reqs.join(', ')})`,
      result: proof.result,
      date: proof.date,
      commit: proof.commit,
      command: `pnpm vitest run ${files.join(' ')}`,
      record: { label: 'docs/traceability.md', path: 'docs/traceability.md' },
      caveat: null,
    };
  }
  if (proof?.kind === 'record') {
    return {
      id,
      what: proof.what,
      result: proof.result,
      date: proof.date,
      commit: proof.commit,
      command: proof.command,
      record: { label: proof.path.split('#')[0] ?? proof.path, path: proof.path },
      caveat: null,
    };
  }
  if (proof?.kind === 'document') {
    return {
      id,
      what: proof.what,
      result: 'A document, not a result: what each control stops and what it doesn’t',
      date: null,
      commit: null,
      command: null,
      record: { label: proof.path.split('#')[0] ?? proof.path, path: proof.path },
      caveat: null,
    };
  }
  const m: Measured | undefined = data.measured.find((r) => r.id === id);
  if (m === undefined) throw new Error(`no proof ${id}`);
  return {
    id,
    what: m.what,
    result: m.figure,
    date: m.date,
    commit: m.commit,
    command: m.command,
    record: { label: m.source, path: m.source_path },
    caveat: m.caveat,
  };
}

function leadFigureParts(result: string): { readonly number: string; readonly rest: string } {
  const match = /^(\d[\d,]*)(?:\s+(.*))?$/.exec(result);
  if (match === null) throw new Error(`${LEAD_PROOF_ID}: result must start with a number`);
  return { number: match[1] ?? '', rest: match[2] ?? '' };
}

function htmlLead(row: Row): string {
  if (row.command === null) throw new Error(`${LEAD_PROOF_ID}: missing command`);
  if (row.date === null) throw new Error(`${LEAD_PROOF_ID}: missing date`);
  if (row.commit === null) throw new Error(`${LEAD_PROOF_ID}: missing commit`);
  if (row.record === null) throw new Error(`${LEAD_PROOF_ID}: missing record`);
  const figure = leadFigureParts(row.result);
  return [
    '<section class="proof-lead" aria-labelledby="proof-lead-title">',
    `<h2 id="proof-lead-title">${esc(LEAD_TITLE)}</h2>`,
    `<p class="proof-lead-figure"><span class="proof-lead-number">${esc(figure.number)}</span> <span>${esc(figure.rest)}</span></p>`,
    `<p>Produced by <code>${esc(row.command)}</code> on ${esc(row.date)} at <a href="${commitLink(row.commit)}"><code>${esc(row.commit)}</code></a>.</p>`,
    `<p><a href="${repoLink(row.record.path)}">${esc(row.record.label)}</a></p>`,
    '</section>',
  ].join('');
}

function htmlRow(row: Row): string {
  const meta = [
    `<dt>Last result</dt><dd>${esc(row.result)}</dd>`,
    `<dt>Date</dt><dd>${row.date === null ? 'Not run yet' : esc(row.date)}</dd>`,
    `<dt>Commit</dt><dd>${
      row.commit === null
        ? 'none'
        : `<a href="${commitLink(row.commit)}"><code>${esc(row.commit)}</code></a>`
    }</dd>`,
    ...(row.command === null ? [] : [`<dt>Command</dt><dd><code>${esc(row.command)}</code></dd>`]),
    ...(row.record === null
      ? []
      : [
          `<dt>Record</dt><dd><a href="${repoLink(row.record.path)}">${esc(row.record.label)}</a></dd>`,
        ]),
    ...(row.caveat === null ? [] : [`<dt>What it doesn’t show</dt><dd>${esc(row.caveat)}</dd>`]),
  ];
  return `<li class="proof-entry"><h3>${esc(row.what)}</h3><dl class="measured-meta">${meta.join('')}</dl></li>`;
}

function htmlClaim(claim: Claim, rows: readonly Row[]): string {
  const where = claim.where === 'site' ? 'Landing page' : 'README';
  return [
    `<li class="claim" id="${proofAnchor(claim.id)}">`,
    `<h2>${esc(claim.claim)}</h2>`,
    `<p class="note-muted">${where}${claim.security ? ', security claim' : ''}</p>`,
    `<ul class="proof-entries">${rows.map(htmlRow).join('')}</ul>`,
    '</li>',
  ].join('');
}

/** A figure with each whole number of 10 or more marked to count up as it scrolls in (REQ-399). */
function countedFigure(figure: string): string {
  return esc(figure).replace(/(?<![\d.,])\d[\d,]*(?![\d,]|\.\d)/g, (n) => {
    const value = Number(n.replace(/,/g, ''));
    return value < 10 ? n : `<span class="count" data-count="${String(value)}">${n}</span>`;
  });
}

function htmlMeasured(m: Measured): string {
  const commit =
    m.commit === null
      ? 'none'
      : `<a href="${commitLink(m.commit)}" aria-label="Commit ${esc(m.commit)} on GitHub"><code>${esc(m.commit)}</code></a>`;
  return [
    `<li class="measured-item" id="measured-${m.id}">`,
    `<h3>${esc(m.what)}</h3>`,
    `<p class="measured-figure">${countedFigure(m.figure)}</p>`,
    `<p>${esc(m.setup)}</p>`,
    `<p class="note-muted">${esc(m.caveat)}</p>`,
    '<dl class="measured-meta">',
    `<dt>Date</dt><dd>${m.date === null ? 'Not run yet' : esc(m.date)}</dd>`,
    `<dt>Commit</dt><dd>${commit}</dd>`,
    `<dt>Command</dt><dd><code>${esc(m.command)}</code></dd>`,
    `<dt>Record</dt><dd><a href="${repoLink(m.source_path)}">${esc(m.source)}</a></dd>`,
    '</dl></li>',
  ].join('');
}

// Setting names read as code, as in the README's table.
const htmlLimit = (l: Limit): string =>
  `<tr id="limit-${l.id}"><th scope="row">${esc(l.what)}</th><td>${esc(l.value)}</td><td>${esc(l.set_by).replace(/([A-Z_]{4,})/g, '<code>$1</code>')}</td></tr>`;

/** The measured results and documented limits, moved here from the landing page (D-3055). */
function htmlMeasuredSection(data: ClaimsData): string {
  return [
    '<section class="measured" aria-labelledby="measured-title">',
    '<h2 id="measured-title">Measured, with the command to repeat it</h2>',
    '<p class="note-muted">Each result names the date, the commit and the command it came from, and what it doesn’t show. They come from small test hosts, so read them as a floor for that setup.</p>',
    `<ul class="measured-list">${data.measured.map(htmlMeasured).join('')}</ul>`,
    '<h3 id="limits-title">Documented limits</h3>',
    '<table class="limits" aria-labelledby="limits-title">',
    '<thead><tr><th scope="col">Limit</th><th scope="col">Default</th><th scope="col">Set by</th></tr></thead>',
    `<tbody>${data.limits.map(htmlLimit).join('')}</tbody>`,
    '</table>',
    '</section>',
  ].join('');
}

/** The site's proof page, apps/site/proof.html, written as is (it's in .prettierignore). */
export function renderProofPage(
  data: ClaimsData,
  byReq: ReadonlyMap<string, readonly string[]>,
): string {
  const lead = rowOf(LEAD_PROOF_ID, data, byReq);
  const claims = data.claims
    .map((c) =>
      htmlClaim(
        c,
        c.proofs.map((id) => rowOf(id, data, byReq)),
      ),
    )
    .join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Relay trust center: the proof behind each claim</title>
<meta name="description" content="Every claim on the Relay landing page and README, with the tests, drills or measurements behind it: the command, the last result, its commit and date." />
<link rel="icon" href="./src/brand/favicon.ico" sizes="16x16 32x32 48x48" />
<link rel="icon" href="./src/brand/favicon.svg" type="image/svg+xml" />
<link rel="stylesheet" href="./src/site.css" />
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="bar"><a class="wordmark" href="/">relay</a></header>
<main id="main" tabindex="-1">
<section class="proof-page" aria-labelledby="proof-page-title">
<h1 id="proof-page-title">Trust center: the proof behind each claim</h1>
<p class="lead">Each claim on the landing page and in the README, with what backs it: the tests or drill, the command to repeat it, the last result, and the commit and date it came from.</p>
${htmlLead(lead)}
<p class="note-muted">Generated from <code>apps/site/src/claims.json</code> and <code>apps/site/src/measured.json</code>. A test on every change fails when a claim has no proof, or when a result behind it is older than the last release. The security claims also link the <a href="${repoLink('docs/architecture/threat-model.md')}">threat model</a>, which says what each control stops and what it doesn’t.</p>
<ol class="claims">${claims}</ol>
${htmlMeasuredSection(data)}
</section>
</main>
<script type="module" src="./src/demo/demo.ts"></script>
</body>
</html>
`;
}

function mdLead(row: Row): string {
  if (row.command === null) throw new Error(`${LEAD_PROOF_ID}: missing command`);
  if (row.date === null) throw new Error(`${LEAD_PROOF_ID}: missing date`);
  if (row.commit === null) throw new Error(`${LEAD_PROOF_ID}: missing commit`);
  if (row.record === null) throw new Error(`${LEAD_PROOF_ID}: missing record`);
  return `**${md(row.result)}.** Produced by \`${md(row.command)}\` on ${row.date} at [\`${row.commit}\`](${commitLink(row.commit)}); record: [${md(row.record.label)}](${repoLink(row.record.path)}).`;
}

function mdRow(row: Row): string {
  const cells = [
    md(row.what),
    md(row.result),
    row.date ?? 'Not run yet',
    row.commit === null ? 'none' : `[\`${row.commit}\`](${commitLink(row.commit)})`,
    row.command === null ? 'none' : `\`${md(row.command)}\``,
    row.record === null ? 'none' : `[${md(row.record.label)}](${repoLink(row.record.path)})`,
  ];
  return `| ${cells.join(' | ')} |`;
}

/** docs/proof.md, the same list for readers on GitHub. */
export function renderProofMarkdown(
  data: ClaimsData,
  byReq: ReadonlyMap<string, readonly string[]>,
): string {
  const lead = rowOf(LEAD_PROOF_ID, data, byReq);
  const sections = data.claims.map((c) => {
    const rows = c.proofs.map((id) => rowOf(id, data, byReq));
    const caveats = rows
      .filter((r) => r.caveat !== null)
      .map((r) => `- **${md(r.result)}.** ${r.caveat ?? ''}`);
    return [
      `<a id="${proofAnchor(c.id)}"></a>`,
      '',
      `### ${c.claim}`,
      '',
      `${c.where === 'site' ? 'Landing page' : 'README'}${c.security ? ', security claim' : ''}.`,
      '',
      '| Proof | Last result | Date | Commit | Command | Record |',
      '|---|---|---|---|---|---|',
      ...rows.map(mdRow),
      ...(caveats.length === 0 ? [] : ['', ...caveats]),
    ].join('\n');
  });
  // The hygiene gate wants a vetted date; the newest recorded result is when this was last checked.
  const dates = [
    ...data.proofs.flatMap((p) => (p.kind === 'document' ? [] : [p.date])),
    ...data.measured.flatMap((m) => (m.date === null ? [] : [m.date])),
  ].sort();
  return [
    `<!-- doc: vetted ${dates.at(-1) ?? '1970-01-01'} -->`,
    '<!-- Generated by `pnpm proof:render` from apps/site/src/claims.json: edit that, not this. -->',
    '',
    '# The proof behind each claim',
    '',
    'Each claim on the landing page and in the README, with what backs it: the tests or drill, the command to repeat it, the last result, and the commit and date it came from. `test/unit/tooling/claims.test.ts` fails when a claim has no proof, when a result behind it is older than the last release, or when this file drifts from the list. Security claims also cite the [threat model](architecture/threat-model.md).',
    '',
    mdLead(lead),
    '',
    ...sections.flatMap((s) => [s, '']),
    '## Measured results',
    '',
    "The landing page's measured section, each result with its own record.",
    '',
    '| Proof | Last result | Date | Commit | Command | Record |',
    '|---|---|---|---|---|---|',
    ...data.measured.map((m) => mdRow(rowOf(m.id, data, byReq))),
    '',
    ...data.measured.map((m) => `- **${md(m.figure)}.** ${m.caveat}`),
    '',
  ].join('\n');
}
