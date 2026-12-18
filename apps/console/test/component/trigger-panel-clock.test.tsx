// @vitest-environment jsdom
import '../support/dom.js';
import { act, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowDefinition } from '@relay/contract';
import { TriggerPanel } from '../../src/builder/trigger-panel.js';

type Trigger = WorkflowDefinition['trigger'];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-12-01T09:00:30.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

function panel(trigger: Trigger) {
  return (
    <TriggerPanel
      workflowId="wf_1"
      trigger={trigger}
      sample={{ from: 'stored', input: {} }}
      onWantSample={() => {}}
      schedulesOn
      onChange={() => {}}
      onLeave={() => {}}
      now={() => new Date()}
      origin="https://relay.example"
    />
  );
}

const times = (): string[] =>
  within(screen.getByRole('list', { name: /^Next/ }))
    .getAllByRole('listitem')
    .map((li) => li.querySelector('time')?.getAttribute('dateTime') ?? '');

describe('schedule preview clock (REQ-329)', () => {
  it('REQ-329: the next times move on as they pass, and a new cron counts from the time it is set', () => {
    const view = render(panel({ type: 'schedule', cron: '* * * * *' }));
    expect(times()[0]).toBe('2026-12-01T09:01:00.000Z');
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(times()[0]).toBe('2026-12-01T09:02:00.000Z');

    // Clock moves on with no timer due (a sleeping laptop); a new cron counts from now.
    vi.setSystemTime(new Date('2026-12-01T10:00:30.000Z'));
    view.rerender(panel({ type: 'schedule', cron: '*/30 * * * *' }));
    expect(times()[0]).toBe('2026-12-01T10:30:00.000Z');
  });
});
