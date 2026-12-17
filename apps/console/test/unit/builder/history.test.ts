import { describe, expect, it } from 'vitest';
import {
  canRedo,
  canUndo,
  HISTORY_DEPTH,
  record,
  redo,
  startHistory,
  undo,
} from '../../../src/builder/history.js';

describe('builder undo and redo', () => {
  it('REQ-316: undo and redo step through edits one at a time', () => {
    let h = record(record(startHistory('a'), 'b'), 'c');
    expect(canRedo(h)).toBe(false);
    h = undo(h);
    expect(h.present).toBe('b');
    h = undo(h);
    expect(h.present).toBe('a');
    expect(canUndo(h)).toBe(false);
    expect(undo(h)).toBe(h);
    h = redo(h);
    expect(h.present).toBe('b');
    h = redo(h);
    expect(h.present).toBe('c');
    expect(redo(h)).toBe(h);
  });

  it('REQ-316: a new edit after an undo drops the redo stack', () => {
    const h = record(undo(record(record(startHistory('a'), 'b'), 'c')), 'd');
    expect(h.present).toBe('d');
    expect(canRedo(h)).toBe(false);
    expect(undo(h).present).toBe('b');
  });

  it('REQ-316: undo keeps the last 100 edits', () => {
    let h = startHistory(0);
    for (let i = 1; i <= HISTORY_DEPTH + 20; i += 1) h = record(h, i);
    expect(HISTORY_DEPTH).toBe(100);
    expect(h.past).toHaveLength(HISTORY_DEPTH);
    while (canUndo(h)) h = undo(h);
    expect(h.present).toBe(20);
  });

  it('REQ-316: recording the same value adds no step', () => {
    const value = { v: 1 };
    const h = startHistory(value);
    expect(record(h, value)).toBe(h);
  });

  it('REQ-318: edits to one field coalesce into one undo step until another edit comes between', () => {
    let h = record(startHistory('a'), 'b');
    h = record(h, 'b1', 'classify\u0000prompt');
    h = record(h, 'b12', 'classify\u0000prompt');
    expect(h.past).toEqual(['a', 'b']);
    h = record(h, 'c', 'classify\u0000other');
    expect(h.past).toEqual(['a', 'b', 'b12']);
    h = record(h, 'd');
    h = record(h, 'd1', 'classify\u0000other');
    expect(h.past).toEqual(['a', 'b', 'b12', 'c', 'd']);
    h = undo(h);
    expect(h.present).toBe('d');
    h = record(h, 'd2', 'classify\u0000other');
    expect(h.past).toEqual(['a', 'b', 'b12', 'c', 'd']);
    expect(h.present).toBe('d2');
  });
  it('REQ-318: a typing run that returns to its starting value keeps redo', () => {
    const same = { sameAsTypingBase: (a: string, b: string) => a === b };
    let h = undo(record(startHistory('a'), 'b'));
    expect(canRedo(h)).toBe(true);
    h = record(h, 'a1', 'f', same);
    expect(canRedo(h)).toBe(false);
    h = record(h, 'a', 'f', same);
    expect(h.present).toBe('a');
    expect(h.future).toEqual(['b']);
    h = record(record(h, 'a1', 'f', same), 'a2', 'f', same);
    expect(canRedo(h)).toBe(false);
  });

  it('REQ-316: a typing run that cancels itself keeps the oldest undo step at the cap', () => {
    const same = { sameAsTypingBase: (a: number, b: number) => a === b };
    let h = startHistory(0);
    for (let i = 1; i <= HISTORY_DEPTH; i += 1) h = record(h, i);
    expect(h.past[0]).toBe(0);
    h = record(h, 1000, 'f', same);
    h = record(h, HISTORY_DEPTH, 'f', same);
    expect(h.present).toBe(HISTORY_DEPTH);
    expect(h.past).toHaveLength(HISTORY_DEPTH);
    expect(h.past[0]).toBe(0);
  });
});
