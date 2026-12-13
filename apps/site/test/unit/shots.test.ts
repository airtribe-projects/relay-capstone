import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { SHOT_MAX_BYTES, SHOTS, shotFile, THEMES } from '../../src/shots.js';

const html = readFileSync(fileURLToPath(new URL('../../index.html', import.meta.url)), 'utf8');
const shotsDir = fileURLToPath(new URL('../../public/shots/', import.meta.url));

function card(id: string): string {
  return new RegExp(`<li class="shot-card" id="${id}">([\\s\\S]*?)</li>`).exec(html)?.[1] ?? '';
}

function attr(tag: string, name: string): string | undefined {
  return new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
}

describe('console screenshots on the landing page (REQ-398)', () => {
  it('REQ-398: each gallery card shows its console screenshot as AVIF or WebP, light or dark', () => {
    for (const { id, card: cardId } of SHOTS) {
      const item = card(cardId);
      const sources = [...item.matchAll(/<source([\s\S]*?)\/>/g)].map((m) => m[1] ?? '');
      expect(
        sources.map((s) => [attr(s, 'type'), attr(s, 'media') ?? null, attr(s, 'srcset')]),
        cardId,
      ).toEqual([
        ['image/avif', '(prefers-color-scheme: dark)', `/shots/${shotFile(id, 'dark', 'avif')}`],
        ['image/avif', null, `/shots/${shotFile(id, 'light', 'avif')}`],
        ['image/webp', '(prefers-color-scheme: dark)', `/shots/${shotFile(id, 'dark', 'webp')}`],
      ]);
      const img = /<img([\s\S]*?)\/>/.exec(item)?.[1] ?? '';
      expect(attr(img, 'data-shot'), cardId).toBe(id);
      expect(attr(img, 'src'), cardId).toBe(`/shots/${shotFile(id, 'light', 'webp')}`);
      expect(attr(img, 'loading'), cardId).toBe('lazy');
      expect(attr(img, 'decoding'), cardId).toBe('async');
    }
  });

  it('REQ-398: every image is checked in, and the page gives each its size so nothing shifts', async () => {
    for (const { id, card: cardId } of SHOTS) {
      const img = /<img([\s\S]*?)\/>/.exec(card(cardId))?.[1] ?? '';
      const width = Number(attr(img, 'width'));
      const height = Number(attr(img, 'height'));
      expect(width, id).toBeGreaterThan(300);
      expect(height, id).toBeGreaterThan(200);
      for (const theme of THEMES) {
        for (const format of ['avif', 'webp'] as const) {
          const file = `${shotsDir}${shotFile(id, theme, format)}`;
          expect(existsSync(file), file).toBe(true);
          const meta = await sharp(file).metadata();
          expect(meta.format, file).toBe(format === 'avif' ? 'heif' : 'webp');
          // Taken at twice the CSS size, for sharp text on high-density screens.
          expect([meta.width, meta.height], file).toEqual([width * 2, height * 2]);
          // Lazy and below the fold, but still kept small.
          expect(readFileSync(file).length, file).toBeLessThan(SHOT_MAX_BYTES);
        }
      }
    }
  });
});
