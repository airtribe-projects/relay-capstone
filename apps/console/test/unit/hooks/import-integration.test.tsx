// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { JSX, ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { ApiProvider } from '../../../src/api/api-context.js';
import { ApiError, type ApiClient, type RequestOptions } from '../../../src/api/api-fetch.js';
import { INTEGRATION_IMPORT_TIMEOUT_MS } from '../../../src/api/integrations.js';
import { createTokenStore } from '../../../src/api/token-store.js';
import { createQueryClient } from '../../../src/app/query-client.js';
import { queryKeys } from '../../../src/hooks/query-keys.js';
import { useImportIntegration } from '../../../src/hooks/use-integrations.js';

describe('useImportIntegration (REQ-493)', () => {
  it('REQ-493: waits out the api’s fetch and import budgets, and rereads the integration after a timeout', async () => {
    const seen: RequestOptions[] = [];
    const client: ApiClient = {
      openRunEvents: () => Promise.reject(new Error('not used')),
      request: (_path: string, options?: RequestOptions): Promise<never> => {
        seen.push(options ?? {});
        return Promise.reject(new ApiError({ kind: 'timeout', message: 'slow', requestId: 'r' }));
      },
    };
    const tokens = createTokenStore(window.sessionStorage);
    const queryClient = createQueryClient();
    queryClient.setQueryData(queryKeys.integration('payments'), { name: 'payments' });
    queryClient.setQueryData(queryKeys.integrations(), { integrations: [] });
    const wrapper = (props: { children: ReactNode }): JSX.Element => (
      <ApiProvider services={{ client, tokens }}>
        <QueryClientProvider client={queryClient}>{props.children}</QueryClientProvider>
      </ApiProvider>
    );
    const { result } = renderHook(() => useImportIntegration(), { wrapper });
    await expect(
      result.current.mutateAsync({ name: 'payments', body: { url: 'https://example.com/o.yaml' } }),
    ).rejects.toMatchObject({ kind: 'timeout' });
    // The api's spec fetch and its importer thread each get 15 s.
    expect(INTEGRATION_IMPORT_TIMEOUT_MS).toBeGreaterThan(30_000);
    expect(seen[0]?.timeoutMs).toBe(INTEGRATION_IMPORT_TIMEOUT_MS);
    // The import may still have been stored, so neither read can be trusted any more.
    await waitFor(() => {
      expect(queryClient.getQueryState(queryKeys.integration('payments'))?.isInvalidated).toBe(
        true,
      );
      expect(queryClient.getQueryState(queryKeys.integrations())?.isInvalidated).toBe(true);
    });
  });
});
