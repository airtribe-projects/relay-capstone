import { QueryClientProvider } from '@tanstack/react-query';
import type { JSX, ReactNode } from 'react';
import { ApiProvider } from '../../src/api/api-context.js';
import { createApiClient } from '../../src/api/api-fetch.js';
import { createSessionStore } from '../../src/api/session-store.js';
import { createTokenStore } from '../../src/api/token-store.js';
import { createWorkspaceStore } from '../../src/api/workspace-store.js';
import { createQueryClient, moveCacheToWorkspace } from '../../src/app/query-client.js';
import { SessionsContext } from '../../src/app/shell.js';
import { fakeFetch, type Responder } from './fake-api.js';
import { TEST_SESSION } from './render.js';

/** A hook's providers: the console's real client and cache, signed in to ws_1 on a fake api. */
export function hookHarness(routes: Record<string, Responder>) {
  const tokens = createTokenStore(window.sessionStorage);
  tokens.set('rly_test');
  const workspace = createWorkspaceStore(window.sessionStorage);
  workspace.set('ws_1');
  const fake = fakeFetch(routes);
  const client = createApiClient({ fetch: fake.fetch, tokens, workspace });
  const queryClient = createQueryClient(workspace.get());
  const sessions = createSessionStore();
  sessions.set({
    status: 'signed_in',
    methods: { local: true, oidc: false },
    session: TEST_SESSION,
  });
  const wrapper = (props: { children: ReactNode }): JSX.Element => (
    <ApiProvider services={{ client, tokens, workspace }}>
      <QueryClientProvider client={queryClient}>
        <SessionsContext value={sessions}>{props.children}</SessionsContext>
      </QueryClientProvider>
    </ApiProvider>
  );
  const move = (id: string): void => {
    workspace.set(id);
    moveCacheToWorkspace(queryClient, id);
  };
  return { wrapper, queryClient, sessions, calls: fake.calls, move };
}

/** A response the test answers by hand. */
export function heldResponse(): { promise: Promise<Response>; answer: (r: Response) => void } {
  let answer: (r: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  return { promise, answer };
}
