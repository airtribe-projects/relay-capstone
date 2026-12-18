// @vitest-environment jsdom
import '../support/dom.js';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { JSX } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createQueryClient,
  moveCacheToWorkspace,
  staysInWorkspace,
} from '../../src/app/query-client.js';
import { closeAllToasts } from '../../src/components/toast-manager.js';
import { ToastProvider } from '../../src/components/toaster.js';
import { useUndoToast } from '../../src/components/undo-toast.js';

// Offers on a click, once the lazy toast view is up: an add before it subscribes is dropped.
function Offers(props: { undo: () => Promise<unknown>; stays?: () => boolean }): JSX.Element {
  const { offer } = useUndoToast('workflow:wf_1');
  return (
    <button
      type="button"
      onClick={() => {
        offer(
          {
            title: 'Published wf_1',
            label: 'Undo',
            undo: props.undo,
            done: 'Rolled back',
            refresh: [],
          },
          props.stays,
        );
      }}
    >
      Publish
    </button>
  );
}

// The toast manager outlives a render, so one test's toast never shows in the next.
afterEach(() => {
  closeAllToasts();
});

describe('REQ-362: an Undo stays in the workspace it was offered in', () => {
  it('REQ-718: Undo after a workspace switch refuses instead of sending the reverse call to the new workspace', async () => {
    const user = userEvent.setup();
    const queryClient = createQueryClient('ws_a');
    const undo = vi.fn(() => Promise.resolve());
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <Offers undo={undo} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole('region', { name: /Notifications/ }, { timeout: 5_000 });
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    const button = await screen.findByRole('button', { name: 'Undo' }, { timeout: 5_000 });
    act(() => {
      moveCacheToWorkspace(queryClient, 'ws_b');
    });
    await user.click(button);
    expect(await screen.findAllByText('Couldn’t undo: Published wf_1')).not.toHaveLength(0);
    // Switching back doesn't bring the offer back, so the toast doesn't promise it.
    expect(
      await screen.findAllByText(/Reverse it by hand in the workspace you made it in/),
    ).not.toHaveLength(0);
    expect(undo).not.toHaveBeenCalled();
  });

  it('REQ-362: an Undo pressed again while its toast closes sends the reverse call once', async () => {
    const user = userEvent.setup();
    const queryClient = createQueryClient('ws_a');
    const undo = vi.fn(() => Promise.resolve());
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <Offers undo={undo} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole('region', { name: /Notifications/ }, { timeout: 5_000 });
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    const button = await screen.findByRole('button', { name: 'Undo' }, { timeout: 5_000 });
    act(() => {
      button.click();
      button.click();
    });
    expect(await screen.findAllByText('Rolled back')).not.toHaveLength(0);
    expect(undo).toHaveBeenCalledTimes(1);
  });

  it('REQ-718: an Undo offered after a switch keeps the workspace the change started in', async () => {
    const user = userEvent.setup();
    const queryClient = createQueryClient('ws_a');
    const undo = vi.fn(() => Promise.resolve());
    // The change starts in ws_a; the tab switches before it answers and the offer is made.
    const stays = staysInWorkspace(queryClient);
    moveCacheToWorkspace(queryClient, 'ws_b');
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <Offers undo={undo} stays={stays} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole('region', { name: /Notifications/ }, { timeout: 5_000 });
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    await user.click(await screen.findByRole('button', { name: 'Undo' }, { timeout: 5_000 }));
    expect(await screen.findAllByText('Couldn’t undo: Published wf_1')).not.toHaveLength(0);
    expect(undo).not.toHaveBeenCalled();
  });
});
