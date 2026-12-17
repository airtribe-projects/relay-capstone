// @vitest-environment jsdom
import '../support/dom.js';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CanvasToolbar } from '../../src/builder/canvas-toolbar.js';

// Each move hands back a promise the test settles, so the announcement's timing is the test's.
const view = vi.hoisted(() => {
  const moves: (() => void)[] = [];
  const move = (): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      moves.push(() => {
        resolve(true);
      });
    });
  return {
    moves,
    zoom: 1,
    getZoom: vi.fn(() => view.zoom),
    zoomIn: vi.fn(move),
    zoomOut: vi.fn(move),
    zoomTo: vi.fn(move),
    fitView: vi.fn(move),
  };
});

vi.mock('@xyflow/react', () => ({
  useReactFlow: () => view,
  useStore: (pick: (s: { transform: [number, number, number] }) => number) =>
    pick({ transform: [0, 0, view.zoom] }),
  Panel: (props: { children?: ReactNode; role?: string; 'aria-label'?: string }) => (
    <div role={props.role} aria-label={props['aria-label']}>
      {props.children}
    </div>
  ),
  MiniMap: () => null,
}));

beforeEach(() => {
  vi.useFakeTimers();
  view.moves.length = 0;
  view.zoom = 1;
  view.getZoom.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

const toolbar = () => render(<CanvasToolbar keysRef={{ current: null }} corner="top-left" />);
const live = (): HTMLElement => {
  const found = document.querySelector('[aria-live="polite"]');
  if (!(found instanceof HTMLElement)) throw new Error('no live region');
  return found;
};
const settle = async (index: number): Promise<void> => {
  await act(async () => {
    view.moves[index]?.();
    await Promise.resolve();
  });
};

describe('zoom announcement (REQ-515)', () => {
  it('REQ-515: Fit says the zoom only once its move has finished, however long that takes', async () => {
    toolbar();
    fireEvent.click(screen.getByRole('button', { name: 'Fit' }));
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(live().textContent).toBe('');
    view.zoom = 0.42;
    await settle(0);
    expect(live().textContent).toBe('Zoom 42%');
  });

  it('REQ-515: an older move that finishes after a newer one says nothing', async () => {
    toolbar();
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    view.zoom = 1.44;
    await settle(1);
    expect(live().textContent).toBe('Zoom 144%');
    view.zoom = 1.2;
    await settle(0);
    expect(live().textContent).toBe('Zoom 144%');
  });

  it('REQ-515: a move that finishes after the toolbar is gone reads nothing', async () => {
    const { unmount } = toolbar();
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    unmount();
    await settle(0);
    expect(view.getZoom).not.toHaveBeenCalled();
  });
});
