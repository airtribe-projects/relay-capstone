import type { UndoAction } from '@relay/contract/undo-handler';
import type { NodeDef } from './edits.js';

// Undo actions are keyed by step id, but a deleted step's id is free for the next step of its
// type. A deleted step's undo is set aside with the step itself, so a new step under the same id
// starts with none, and an Undo that puts back that very step puts its undo back too (REQ-583).

type Undos = Readonly<Record<string, UndoAction>>;

interface Gone {
  /** The deleted step as it was: history hands back this same object when it restores it. */
  readonly node: NodeDef;
  readonly action: UndoAction | undefined;
  /** It took the saved handler's undo for its id out of force, which its return puts back. */
  readonly saved: boolean;
}

export interface UndoTrack {
  /** The steps last seen. */
  readonly nodes: readonly NodeDef[];
  /** The author's undos; null while the saved handler's are in force. */
  readonly edits: Undos | null;
  readonly gone: readonly Gone[];
  /** Ids whose saved undo belonged to a deleted step. */
  readonly dropped: ReadonlySet<string>;
}

export function startTrack(nodes: readonly NodeDef[]): UndoTrack {
  return { nodes, edits: null, gone: [], dropped: new Set() };
}

/** Every undo in force, by step id: the author's, else the saved handler's. */
export function undosOf(track: UndoTrack, saved: Undos): Undos {
  if (track.edits !== null) return track.edits;
  return Object.fromEntries(Object.entries(saved).filter(([id]) => !track.dropped.has(id)));
}

const without = (undos: Undos, id: string): Undos =>
  Object.fromEntries(Object.entries(undos).filter(([key]) => key !== id));

/** Sets aside the undos of steps gone since the last look, and returns those of steps back. */
export function trackSteps(track: UndoTrack, nodes: readonly NodeDef[], saved: Undos): UndoTrack {
  if (track.nodes === nodes) return track;
  const now = new Map(nodes.map((n) => [n.id, n]));
  let { edits } = track;
  const dropped = new Set(track.dropped);
  const gone: Gone[] = [];
  for (const g of track.gone) {
    if (now.get(g.node.id) !== g.node) {
      gone.push(g);
    } else {
      if (g.saved) dropped.delete(g.node.id);
      // While no undo is edited, the saved handler's is the one in force again.
      if (edits !== null && g.action !== undefined) edits = { ...edits, [g.node.id]: g.action };
    }
  }
  for (const n of track.nodes) {
    if (now.has(n.id)) continue;
    if (edits === null) {
      const fromSaved = !dropped.has(n.id);
      gone.push({ node: n, action: fromSaved ? saved[n.id] : undefined, saved: fromSaved });
      dropped.add(n.id);
    } else {
      gone.push({ node: n, action: edits[n.id], saved: false });
      edits = without(edits, n.id);
    }
  }
  return { nodes, edits, gone, dropped };
}

/** The author sets or removes one step's undo. */
export function setUndo(
  track: UndoTrack,
  saved: Undos,
  id: string,
  action: UndoAction | undefined,
): UndoTrack {
  const rest = without(undosOf(track, saved), id);
  return { ...track, edits: action === undefined ? rest : { ...rest, [id]: action } };
}

/** After a publish the saved handler is the starting point again, deleted steps' undos too. */
export function resetUndos(track: UndoTrack): UndoTrack {
  return startTrack(track.nodes);
}
