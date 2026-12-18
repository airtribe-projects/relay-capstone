import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RuntimeSettingKey, SettingWrite } from '@relay/contract/settings';
import { useApi } from '../api/api-context.js';
import { ApiError } from '../api/api-fetch.js';
import { getOrganization, putOrgSetting, renameOrganization } from '../api/organization.js';
import { listRuntimeSettings } from '../api/runtime-settings.js';
import { queryKeys } from './query-keys.js';

/** The organization this workspace belongs to (REQ-448) and its rename (REQ-449). */
export function useOrganization() {
  const { client } = useApi();
  const cache = useQueryClient();
  const organization = useQuery({
    queryKey: queryKeys.organization(),
    queryFn: ({ signal }) => getOrganization(client, signal),
  });
  const rename = useMutation({
    mutationFn: (name: string) => renameOrganization(client, name),
    onSuccess: async (updated) => {
      // A read still in flight carries the old name and would land over this one.
      await cache.cancelQueries({ queryKey: queryKeys.organization() });
      cache.setQueryData(queryKeys.organization(), updated);
      // The switcher shows the org's name too, and doesn't re-read it on its own for a minute.
      await Promise.all([
        cache.invalidateQueries({ queryKey: queryKeys.audit() }),
        cache.invalidateQueries({ queryKey: queryKeys.myOrgs() }),
      ]);
    },
  });
  return { organization, rename };
}

/**
 * Organization defaults over the same runtime settings read Admin's limits use, so both pages
 * stay in step. A save that loses a version race rereads and resolves 'conflict'.
 */
export function useOrgSettings() {
  const { client } = useApi();
  const cache = useQueryClient();
  const queryKey = queryKeys.runtimeSettings();
  const settings = useQuery({
    queryKey,
    queryFn: ({ signal }) => listRuntimeSettings(client, signal),
    staleTime: Infinity,
    refetchOnMount: 'always',
  });
  const save = useMutation({
    mutationFn: async ({ key, write }: { key: RuntimeSettingKey; write: SettingWrite }) => {
      try {
        return await putOrgSetting(client, key, write);
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409) throw error;
        // A failed reread must surface, or the page says the latest values loaded when they didn't.
        await settings.refetch({ throwOnError: true });
        return 'conflict' as const;
      }
    },
    onSuccess: async (updated) => {
      if (updated === 'conflict') return;
      await cache.cancelQueries({ queryKey });
      void cache.invalidateQueries({ queryKey: queryKeys.audit() });
      await cache.invalidateQueries({ queryKey });
    },
  });
  return { settings, save };
}
