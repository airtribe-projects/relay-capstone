// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import { useRef, type JSX } from 'react';
import { describe, expect, it } from 'vitest';
import '../../support/dom.js';
import { usePageTop } from '../../../src/builder/use-page-top.js';

function Probe(): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  usePageTop(box);
  return <div ref={box} data-testid="box" />;
}

function placeAt(el: HTMLElement, top: number): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => new DOMRectReadOnly(0, top, 100, 100),
  });
}

describe('usePageTop', () => {
  it('REQ-315: reads where the panes start on the page, scroll included', async () => {
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 40 });
    const { rerender } = render(<Probe />);
    placeAt(screen.getByTestId('box'), 160);
    rerender(<Probe />);
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    await waitFor(() => {
      expect(screen.getByTestId('box').style.getPropertyValue('--page-top')).toBe('200px');
    });
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
  });

  it('REQ-315: follows a tip or notice above the panes going away', async () => {
    render(<Probe />);
    const box = screen.getByTestId('box');
    placeAt(box, 280);
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    await waitFor(() => {
      expect(box.style.getPropertyValue('--page-top')).toBe('280px');
    });
    // Dismissing the tip moves the panes up; the page's height changes with it.
    placeAt(box, 200);
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    await waitFor(() => {
      expect(box.style.getPropertyValue('--page-top')).toBe('200px');
    });
  });
});
