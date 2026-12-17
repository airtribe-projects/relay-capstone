import { describe, expect, it } from 'vitest';
import type { UndoAction } from '@relay/contract/undo-handler';
import type { NodeDef } from '../../../src/builder/edits.js';
import {
  resetUndos,
  setUndo,
  startTrack,
  trackSteps,
  undosOf,
} from '../../../src/builder/undo-steps.js';

const step = (id: string, message: string): NodeDef => ({
  id,
  type: 'notify',
  params: { message },
  next: null,
});
const cancel: UndoAction = { type: 'order_action', params: { action: 'cancel' } };
const other: UndoAction = { type: 'order_action', params: { action: 'other' } };

describe('undo actions follow their step (REQ-583)', () => {
  it('REQ-583: a step deleted twice under one id gives each its own undo back', () => {
    const first = step('notify', 'first');
    const second = step('notify', 'second');
    const none = {};
    let t = setUndo(startTrack([first]), none, 'notify', cancel);
    t = trackSteps(t, [], none);
    t = trackSteps(t, [second], none);
    expect(undosOf(t, none)).toEqual({});
    t = setUndo(t, none, 'notify', other);
    t = trackSteps(t, [], none);
    t = trackSteps(t, [first], none);
    expect(undosOf(t, none)).toEqual({ notify: cancel });
    t = trackSteps(t, [], none);
    t = trackSteps(t, [second], none);
    expect(undosOf(t, none)).toEqual({ notify: other });
  });

  it('REQ-583: a saved undo is out of force while its step is deleted and after a publish', () => {
    const first = step('notify', 'first');
    const saved = { notify: cancel };
    let t = trackSteps(startTrack([first]), [], saved);
    expect(undosOf(t, saved)).toEqual({});
    t = trackSteps(t, [step('notify', 'new')], saved);
    expect(undosOf(t, saved)).toEqual({});
    t = trackSteps(t, [first], saved);
    expect(undosOf(t, saved)).toEqual({ notify: cancel });
    t = resetUndos(trackSteps(t, [], saved));
    expect(undosOf(t, {})).toEqual({});
  });
});
