import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { claimProblems } from '../../../console/src/copy/copy.js';

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const html = read('../../index.html');
const css = read('../../src/site.css');
const text = (fragment: string): string =>
  fragment
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const section = /<section class="story"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';

describe('the crash story (REQ-399, D-2159, D-3044)', () => {
  it('REQ-399: five steps in order, trigger to resume, after the integrations strip and before the feature grid', () => {
    const labels = [...section.matchAll(/<h3>([\s\S]*?)<\/h3>/g)].map((m) => text(m[1] ?? ''));
    expect(labels).toEqual([
      'A webhook starts the run',
      'The model picks from your list',
      'A person approves the big ones',
      'The worker dies mid-call',
      'Another worker finishes it, once',
    ]);
    expect(html.indexOf('id="story-title"')).toBeGreaterThan(html.indexOf('class="marquee"'));
    expect(html.indexOf('id="story-title"')).toBeLessThan(html.indexOf('id="features-title"'));
  });

  it('REQ-399: the words carry the story; the drawn trace is decoration', () => {
    expect(section).toMatch(/<section class="story" id="story" aria-labelledby="story-title">/);
    expect(section).toMatch(/<div class="story-trace" aria-hidden="true">/);
    // Nothing to tab to inside the story, and no inline style for the CSP.
    expect(section).not.toMatch(/<(a|button|input|select|textarea)\b|tabindex|\sstyle=/);
    for (const s of [...section.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((m) => text(m[1] ?? ''))) {
      expect(claimProblems(s), s).toEqual([]);
    }
  });

  it('REQ-399: the story pins and plays only with scroll timelines and full motion, and stays a plain list otherwise', () => {
    const block = /@supports \(animation-timeline: view\(\)\) \{[\s\S]*?\n\}/.exec(css)?.[0] ?? '';
    expect(block).toContain('prefers-reduced-motion: no-preference');
    expect(block).toMatch(/:root:not\(\[data-motion='reduce'\]\) \.story \{[^}]*height: 520vh;/);
    // Pinned under the sticky header, not behind it.
    expect(block).toMatch(/\.story-pin \{[^}]*position: sticky;[^}]*top: 4\.5rem;/);
    expect(block).toMatch(/animation-timeline: --story;/);
    // Outside that block nothing is sticky or tall, so no-JS, old browsers and reduce read it top to bottom.
    const outside = css.replace(block, '');
    expect(outside).not.toMatch(/\.story[^{]*\{[^}]*(position: sticky|520vh)/);
  });

  it('REQ-399: like the approved demo, the trace has a head, a kill mark, a red flash and a result row (D-3044)', () => {
    const trace =
      /<div class="story-trace" aria-hidden="true">[\s\S]*?<\/div>\s*<\/div>\s*<\/section>/.exec(
        section,
      )?.[0] ?? '';
    expect(text(/<p class="story-trace-head">([\s\S]*?)<\/p>/.exec(trace)?.[1] ?? '')).toBe(
      'Example trace Refund run 58.4 s',
    );
    expect(trace).toMatch(/<i class="story-kill"><\/i\s*>/);
    expect(trace).toMatch(/<i class="story-flash"><\/i>/);
    expect(trace).toMatch(
      /<p class="story-result"><i class="story-dot"><\/i>Succeeded, charged once<\/p>/,
    );
  });

  it('REQ-399: only the current step is lit, and the crash moves nothing but opacity and transform (D-3044)', () => {
    const block = /@supports \(animation-timeline: view\(\)\) \{[\s\S]*?\n\}/.exec(css)?.[0] ?? '';
    for (const n of ['1', '2', '3', '4', '5']) {
      expect(block).toMatch(
        new RegExp(
          `\\.story-step-${n}( h3)?(,[^{]*)? \\{[^}]*animation-range: contain \\d+% contain \\d+%;`,
        ),
      );
    }
    expect(block).toMatch(/\.story-step h3 \{[^}]*animation: lit linear both;/);
    for (const name of ['lit', 'lit-first', 'lit-last', 'flash', 'shake']) {
      const frames = new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`).exec(css)?.[1] ?? '';
      expect(frames, name).not.toBe('');
      const props = [...frames.matchAll(/([a-z-]+):/g)].map((m) => m[1]);
      expect(
        props.every((p) => p === 'opacity' || p === 'transform'),
        `${name}: ${props.join()}`,
      ).toBe(true);
    }
    // The shake stays at 6 px, inside ADR-0013's 12 px.
    const shake = /@keyframes shake \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    const moves = [...shake.matchAll(/(-?\d+)px/g)].map((m) => Math.abs(Number(m[1])));
    expect(moves.length).toBeGreaterThan(0);
    for (const px of moves) expect(px).toBeLessThanOrEqual(6);
    // Unlit headings wait at 60 %, which keeps them above 4.5:1; paragraphs never dim.
    for (const name of ['lit', 'lit-first', 'lit-last']) {
      const frames = new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`).exec(css)?.[1] ?? '';
      const values = [...frames.matchAll(/opacity: ([\d.]+)/g)].map((m) => Number(m[1]));
      expect(Math.min(...values), name).toBe(0.6);
    }
    expect(block).not.toMatch(/\.story-step p \{[^}]*animation/);
    // Every crash effect is off under the saved reduce setting.
    for (const sel of ['.story-step h3', '.story-kill', '.story-flash', '.story-trace']) {
      expect(block).toContain(`:root:not([data-motion='reduce']) ${sel} {`);
    }
  });
});
