import type { SimulationEvent } from '@relay/contract';
import { plural } from '../app/format.js';

// Outside the builder chunk, so the template gallery's "Try it" (REQ-342) words results the same
// way as the builder's Simulation panel (REQ-335) without loading the canvas.
const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);
/** One result line in words. Every line says what would happen, never what did. */
export function describeEvent(e: SimulationEvent): string {
  if (e.type === 'approval') {
    return `${e.node_id} would be ${e.decision === 'approve' ? 'approved' : 'rejected'} (simulated decision).`;
  }
  if (e.type === 'step') {
    if (e.pinned === true) return `${e.node_id} would use its pinned output.`;
    switch (e.status) {
      case 'succeeded':
        return `${e.node_id} would succeed.`;
      case 'failed':
        return `${e.node_id} would fail: ${sentence(e.error?.message ?? 'no reason given')}`;
      case 'retry':
        return `${e.node_id} would fail and try again (attempt ${String(e.attempt)}).`;
      case 'waiting':
        return e.node_type === 'approval'
          ? `${e.node_id} would wait for approval.`
          : `${e.node_id} would wait.`;
    }
  }
  switch (e.status) {
    case 'succeeded':
      return `The run would succeed after ${plural(e.steps_executed, 'step')}.`;
    case 'failed':
      return `The run would fail after ${plural(e.steps_executed, 'step')}${e.error === undefined ? '.' : `: ${sentence(e.error.message)}`}`;
    case 'cancelled':
      return `The run would be cancelled after ${plural(e.steps_executed, 'step')}.`;
    case 'stopped':
      return `Stopped after ${e.node_id ?? 'the chosen step'}, as asked.`;
    case 'budget_exceeded':
      return `The simulation stopped early: it reached its limit of ${limitsOf(e.error?.message)}.`;
  }
}

// The sandbox states its limits in the end event; a live simulation has a longer clock.
const LIMITS = /(\d+) events, (\d+) ms or (\d+) bytes/;

function limitsOf(message: string | undefined): string {
  const m = message === undefined ? null : LIMITS.exec(message);
  if (m === null) return '500 events, 5 seconds or 256 KiB';
  const [, events = '', ms = '', bytes = ''] = m;
  return `${events} events, ${String(Number(ms) / 1000)} seconds or ${String(Number(bytes) / 1024)} KiB`;
}
