import { describe, expect, it } from 'vitest';
import { WorkflowUiNote } from '@relay/contract';
import { buildGraph } from '../../../src/builder/graph-model.js';
import { layoutGraph } from '../../../src/builder/layout.js';
import { newNotePlace } from '../../../src/builder/layout-sidecar.js';
import {
  mergeNotes,
  NOTE_SIZE,
  NOTES_MAX,
  noteCardId,
  noteIdOf,
  noteName,
  NOTES_TEXT_BUDGET,
  notesRoom,
  type Note,
} from '../../../src/builder/notes.js';
import { layoutTooLarge } from '../../../src/builder/use-layout-save.js';
import { workflowFor } from '../../support/fixtures.js';

const note = (id: string, text = id): Note => ({ id, x: 0, y: 0, w: 10, h: 10, text });

describe('canvas notes (REQ-326 part four)', () => {
  it('REQ-326: a note card id never reads as a step id', () => {
    expect(noteIdOf(noteCardId('n1'))).toBe('n1');
    expect(noteIdOf('n1')).toBeNull();
    expect(noteIdOf('note:n1')).toBeNull();
  });

  it('REQ-326: a note is named by its first line, cut short', () => {
    expect(noteName('  \n ')).toBe('Empty note');
    expect(noteName('Owned by support\nsecond line')).toBe('Owned by support');
    expect(noteName('x'.repeat(80))).toBe(`${'x'.repeat(59)}…`);
  });

  it('REQ-326: merging keeps edits here, notes only the store has, and deletions here', () => {
    const stored = [note('a', 'theirs'), note('b'), note('c')];
    const ours = [note('a', 'ours')];
    // `b` was deleted here; `c` was added by another tab.
    const merged = mergeNotes(stored, ours, new Set(['a', 'b']));
    expect(merged.map((n) => [n.id, n.text])).toEqual([
      ['a', 'ours'],
      ['c', 'c'],
    ]);
    const many = Array.from({ length: NOTES_MAX }, (_, i) => note(`s${String(i)}`));
    expect(mergeNotes(many, [note('mine')], new Set(['mine']))).toHaveLength(NOTES_MAX);
  });

  it("REQ-326: a new note goes above the top left card, stepped so a few don't stack", () => {
    const { definition } = workflowFor('wf_support_triage');
    const cards = layoutGraph(buildGraph(definition)).nodes;
    const top = Math.min(0, ...cards.map((c) => c.position.y));
    const first = newNotePlace(definition, {}, 0);
    expect(first.y).toBe(top - NOTE_SIZE.h - 48);
    expect(newNotePlace(definition, {}, 1)).toEqual({ x: first.x + 24, y: first.y + 24 });
    // A card placed by hand higher up moves the note above it.
    const higher = newNotePlace(definition, { classify: { x: 0, y: -500 } }, 0);
    expect(higher.y).toBe(-500 - NOTE_SIZE.h - 48);
  });

  it('REQ-326: a new note never lands outside the range a saved layout may hold', () => {
    const { definition } = workflowFor('wf_support_triage');
    const edge = { classify: { x: -999_999, y: -999_999 } };
    for (const count of [0, 1, 7]) {
      const place = newNotePlace(definition, edge, count);
      expect(WorkflowUiNote.safeParse({ id: 'n', ...place, ...NOTE_SIZE, text: '' }).success).toBe(
        true,
      );
    }
  });
});

describe('notesRoom (REQ-326 part four)', () => {
  it('REQ-326: all notes share one text budget that keeps the layout under its cap', () => {
    expect(notesRoom([])).toBe(NOTES_TEXT_BUDGET);
    expect(notesRoom([note('a', 'x'.repeat(4_000))])).toBe(NOTES_TEXT_BUDGET - 4_000);
    const full = Array.from({ length: 20 }, (_, i) => note(`n${String(i)}`, 'x'.repeat(4_000)));
    expect(notesRoom(full)).toBe(0);
    const ui = {
      schema: 1 as const,
      nodes: Object.fromEntries(
        Array.from({ length: 1_000 }, (_, i) => [
          `step_${String(i)}`,
          { x: -100_000, y: -100_000, label: 'x'.repeat(120) },
        ]),
      ),
      notes: full.map((n) => ({ ...n, text: '一'.repeat(4_000) })),
      groups: [],
    };
    expect(layoutTooLarge(ui)).toBeNull();
  });
});

describe('notesRoom counts the stored size (REQ-326 part four)', () => {
  it('REQ-326: text that JSON escapes costs its stored bytes, so a full budget still saves', () => {
    const control = '\u0001'.repeat(4_000);
    // Six stored bytes each: two characters of the budget, at three bytes a character.
    expect(notesRoom([note('a', control)])).toBe(NOTES_TEXT_BUDGET - 8_000);
    expect(notesRoom([note('a', '一'.repeat(4_000))])).toBe(NOTES_TEXT_BUDGET - 4_000);
    const notes = Array.from({ length: 20 }, (_, i) => note(`n${String(i)}`, control));
    expect(notesRoom(notes)).toBe(0);
    const kept = mergeNotes(notes, [], new Set());
    expect(kept).toHaveLength(10);
    expect(layoutTooLarge({ schema: 1, nodes: {}, notes: kept, groups: [] })).toBeNull();
  });
});

describe('mergeNotes within the budget (REQ-326 part four)', () => {
  it('REQ-326: notes another tab added join only while the text budget has room', () => {
    const big = (id: string) => note(id, 'x'.repeat(30_000));
    const merged = mergeNotes(
      [big('t1'), big('t2'), note('t3', 'short')],
      [big('o1'), big('o2')],
      new Set(['o1', 'o2']),
    );
    expect(merged.map((n) => n.id)).toEqual(['o1', 'o2', 't3']);
  });
});
