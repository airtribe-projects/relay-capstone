// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openingView, viewActionFor, viewDuration } from '../../../src/builder/canvas-view.js';
import { MOTION } from '../../../src/motion/tokens.js';

function press(key: string, init: KeyboardEventInit = {}, target?: HTMLElement): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  if (target !== undefined) Object.defineProperty(event, 'target', { value: target });
  return event;
}

afterEach(() => {
  delete document.documentElement.dataset.motion;
});

describe('canvas view keys (REQ-515)', () => {
  it('REQ-515: maps equals, plus, minus, 0 and F, and nothing else', () => {
    expect(viewActionFor(press('='))).toBe('in');
    expect(viewActionFor(press('+', { shiftKey: true }))).toBe('in');
    expect(viewActionFor(press('-'))).toBe('out');
    expect(viewActionFor(press('0'))).toBe('actual');
    expect(viewActionFor(press('f'))).toBe('fit');
    expect(viewActionFor(press('F', { shiftKey: true }))).toBe('fit');
    expect(viewActionFor(press('g'))).toBeNull();
    expect(viewActionFor(press('1'))).toBeNull();
  });

  it('REQ-515: leaves modifiers, typing and handled keys alone', () => {
    expect(viewActionFor(press('=', { ctrlKey: true }))).toBeNull();
    expect(viewActionFor(press('-', { metaKey: true }))).toBeNull();
    expect(viewActionFor(press('0', { altKey: true }))).toBeNull();
    expect(viewActionFor(press('f', { isComposing: true }))).toBeNull();
    const handled = press('=');
    handled.preventDefault();
    expect(viewActionFor(handled)).toBeNull();
    expect(viewActionFor(press('f', {}, document.createElement('input')))).toBeNull();
    expect(viewActionFor(press('f', {}, document.createElement('textarea')))).toBeNull();
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    expect(viewActionFor(press('f', {}, checkbox))).toBe('fit');
  });

  it('REQ-515: moves take the base motion token, and none with reduced motion', () => {
    document.documentElement.dataset.motion = 'full';
    expect(viewDuration()).toBe(MOTION.base);
    document.documentElement.dataset.motion = 'reduced';
    expect(viewDuration()).toBe(0);
  });

  it('REQ-515: the minimap hides on a narrow canvas, measured by the canvas, not the window', () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '../../../src/builder/canvas.css'),
      'utf8',
    );
    expect(css).toMatch(/\.graph-canvas \{\s*container-type: inline-size;/);
    expect(css).toMatch(
      /@container \(max-width: 30rem\) \{\s*\.graph-canvas \.react-flow__minimap \{\s*display: none;/,
    );
  });

  it('REQ-315: the minimap is a quiet corner map, 176 by 120 px as in the app preview, light nodes, the view outlined', () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '../../../src/builder/canvas.css'),
      'utf8',
    );
    expect(css).toMatch(/\.react-flow__minimap svg \{\s*width: 176px;\s*height: 120px;/);
    expect(css).toContain('--xy-minimap-node-background-color: var(--border);');
    expect(css).toContain('--xy-minimap-mask-stroke-color: var(--border-strong);');
    expect(css).not.toMatch(/--xy-minimap-mask-background-color: [^;]*--accent/);
  });
});

describe('opening view (REQ-326)', () => {
  const pane = { width: 1000, height: 700 };
  const trigger = { x: 400, y: 0, width: 224, height: 88 };

  it('REQ-326: a flow that fits at 0.85 or more opens with the existing fit', () => {
    const bounds = { x: 0, y: 0, width: 600, height: 400 };
    expect(openingView(bounds, trigger, pane)).toEqual({ kind: 'fit' });
  });

  it('REQ-326: a tall flow opens at 0.85 with the trigger inside the pane under the top padding', () => {
    const bounds = { x: 0, y: 0, width: 624, height: 20000 };
    const view = openingView(bounds, trigger, pane);
    if (view.kind !== 'viewport') throw new Error('expected a viewport');
    expect(view.zoom).toBe(0.85);
    const top = trigger.y * view.zoom + view.y;
    const left = trigger.x * view.zoom + view.x;
    expect(top).toBeGreaterThanOrEqual(72);
    expect(top + trigger.height * view.zoom).toBeLessThanOrEqual(pane.height);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + trigger.width * view.zoom).toBeLessThanOrEqual(pane.width);
  });

  it('REQ-326: a wide flow centres on the trigger horizontally', () => {
    const bounds = { x: 0, y: 0, width: 5000, height: 300 };
    const wideTrigger = { x: 2400, y: 0, width: 224, height: 88 };
    const view = openingView(bounds, wideTrigger, pane);
    if (view.kind !== 'viewport') throw new Error('expected a viewport');
    const centre = (wideTrigger.x + wideTrigger.width / 2) * view.zoom + view.x;
    expect(centre).toBeCloseTo(pane.width / 2);
  });

  it('REQ-326: an unmeasured pane falls back to the fit', () => {
    const bounds = { x: 0, y: 0, width: 624, height: 20000 };
    expect(openingView(bounds, trigger, { width: 0, height: 0 })).toEqual({ kind: 'fit' });
  });
});
