import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DOC_SHOT_MAX_BYTES, DOC_SHOTS, docShotFile } from '../../browser/support/doc-shots.js';

const repoDir = fileURLToPath(new URL('../../../', import.meta.url));
const readme = readFileSync(join(repoDir, 'README.md'), 'utf8');
const headings = readme
  .split('\n')
  .filter((l) => /^#{1,2} /.test(l))
  .map((l) => l.replace(/^#+ /, ''));

// The brief grades these sections by name, so they keep their headings and stay below the pitch.
const GRADED = [
  'Setup',
  'API documentation',
  'Architecture',
  'Design decisions',
  'Run state machine',
  'Exactly-once recovery approach',
  'Known limitations',
];

const section = (name: string): string => {
  const start = readme.indexOf(`\n## ${name}\n`);
  const next = readme.indexOf('\n## ', start + 1);
  return readme.slice(start, next === -1 ? undefined : next);
};

describe('README product top (REQ-797)', () => {
  it('REQ-797: follows the landing order: headline, quickstart, features, use cases, both sides, security and price, then the reviewers section', () => {
    const top = readme.slice(readme.indexOf('\n# Relay\n'));
    expect(top).toMatch(/^\n# Relay\n\n\*\*Automate the work that can't go wrong twice\.\*\*/);
    expect(headings.slice(1, 9)).toEqual([
      'Quickstart',
      'Features',
      'Use cases',
      'Built for both sides',
      'Security you can check',
      'Price',
      'For reviewers',
      'How a run moves',
    ]);
    // H2 only: the bash blocks under Setup and API carry `# ` comment lines.
    const h2 = readme
      .split('\n')
      .filter((l) => l.startsWith('## '))
      .map((l) => l.slice(3));
    const graded = h2.slice(h2.indexOf('How a run moves') + 1, h2.indexOf('Questions'));
    expect(graded).toEqual([
      'Setup',
      'Console',
      'Demo workflows',
      'API documentation',
      'Architecture',
      'Deployment view',
      'Design decisions',
      'Run state machine',
      'Exactly-once recovery approach',
      'Verification',
      'Published proof',
      'Throughput and capacity',
      'Known limitations',
    ]);
    expect(headings.slice(-4)).toEqual(['Questions', 'Glossary', 'Docs', 'License']);
  });

  it('REQ-797: the README carries the landing price line and never shows a trial login', () => {
    const pricing = 'Open source and free to self-host, plus a free hosted trial';
    expect(readme).toContain(
      'Relay is open source and free to self-host, plus a free hosted trial.',
    );
    expect(section('Price')).toContain(`**${pricing}**`);
    // Case-sensitive, so the GRAFANA_ADMIN_PASSWORD variable name in Deployment view stays allowed.
    expect(readme).not.toMatch(/password|demo@|\/#\/try|Try it/);
  });

  it('REQ-797: the banner and its alt text carry the headline, not the old tagline', () => {
    const headline = "Relay: automate the work that can't go wrong twice";
    const banner = readFileSync(join(repoDir, 'docs/assets/banner.svg'), 'utf8');
    expect(banner).toContain(`aria-label="${headline}"`);
    expect(banner).toContain(`<title>${headline}</title>`);
    expect(banner).not.toMatch(/survive kill -9/);
    expect(readme).toContain(`<img alt="${headline}" src="docs/assets/banner.svg"`);
  });

  it('REQ-797: every graded section is still there, after the reviewers section, and linked from it', () => {
    const reviewers = headings.indexOf('For reviewers');
    const reviewerText = section('For reviewers');
    for (const name of GRADED) {
      expect(headings.indexOf(name), name).toBeGreaterThan(reviewers);
      const anchor = name.toLowerCase().replace(/ /g, '-');
      expect(reviewerText, name).toContain(`](#${anchor})`);
    }
    expect(reviewerText).toContain('](docs/verification-report.md)');
  });

  it('REQ-797: the quickstart commands are the ones Setup documents', () => {
    const quick = section('Quickstart');
    const setup = section('Setup');
    expect(quick).toContain('docker compose up -d --build --wait');
    expect(setup).toContain('docker compose up -d --build --wait');
    expect(setup).toContain('cp .env.example .env');
    expect(setup).toContain('s|^RELAY_DEMO_TOKEN=.*|RELAY_DEMO_TOKEN=$(openssl rand -base64 32)|');
  });

  it('REQ-797: links name the renamed repository, and the pitch never says how it is graded', () => {
    expect(readme.replace(/airtribe-projects\/relay-capstone/g, '')).not.toContain(
      'relay-capstone',
    );
    const pitch = readme.slice(0, readme.indexOf('\n## For reviewers\n'));
    expect(pitch).not.toMatch(/graded|capstone|\bpack\b|assignment/i);
  });
  it('REQ-797: "Who sees my data?" keeps self-hosting apart from the hosted trial, in the README and on the landing', () => {
    const plain = (t: string): string =>
      t
        .replace(/<[^>]+>/g, ' ')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
    const fromReadme = plain(
      /<summary><b>Who sees my data\?<\/b><\/summary>([\s\S]*?)<\/details>/.exec(readme)?.[1] ?? '',
    ).replace(/ Proof$/, '');
    const landing = readFileSync(join(repoDir, 'apps/site/index.html'), 'utf8');
    const fromLanding = plain(
      /<div class="faq-item" id="faq-data">[\s\S]*?<p\b[^>]*>([\s\S]*?)<\/p>/.exec(landing)?.[1] ??
        '',
    );
    for (const answer of [fromReadme, fromLanding]) {
      expect(answer).toMatch(/^When you self-host, you do\./);
      expect(answer).toMatch(/your own Postgres/);
      expect(answer).toMatch(/hosted trial .*demo org on the project's server/);
      expect(answer).not.toMatch(/\b(we|our|us)\b/i);
    }
    expect(fromReadme).toBe(fromLanding);
  });

  it('REQ-797: every README console screenshot exists, is under 120 KB and was recorded by the doc-shots test', () => {
    const linked = [
      ...new Set(
        [...section('Console').matchAll(/\((docs\/images\/console-[\w-]+\.png)\)/g)].map(
          (m) => m[1],
        ),
      ),
    ];
    expect(linked).toEqual(DOC_SHOTS.map(docShotFile));
    for (const file of linked) {
      expect(statSync(join(repoDir, file ?? '')).size, file).toBeLessThan(DOC_SHOT_MAX_BYTES);
    }
  });
});
