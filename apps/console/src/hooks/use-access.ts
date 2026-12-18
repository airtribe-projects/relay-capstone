import type {
  PasswordResetConfirm,
  PasswordResetRequest,
  ResendVerificationRequest,
  SignInOptions,
  SignupRequest,
} from '@relay/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import {
  acceptInvite,
  confirmPasswordReset,
  getInvitePreview,
  getSignInOptions,
  requestPasswordReset,
  resendVerification,
  signUp,
  verifyEmail,
} from '../api/accounts.js';
import { useApi } from '../api/api-context.js';
import { queryKeys } from './query-keys.js';
import { readServiceStatus, type ServiceStatus } from '../api/service-status.js';

/** What sign-up offers on this install; null when the api has no v3 access routes. */
export function useSignInOptions() {
  const { client } = useApi();
  return useQuery({
    queryKey: queryKeys.authOptions(),
    queryFn: ({ signal }) => getSignInOptions(client, signal),
    retry: false,
  });
}

/** The Turnstile site key the email forms show the check with (REQ-724); null without one. */
export function useCaptchaSiteKey(): string | null {
  return useSignInOptions().data?.captcha_site_key ?? null;
}

/**
 * The same options for the sign-in page, kept out of the query cache: signing out empties the
 * cache and the sign-in page is what shows next, so it must not refill it (REQ-211). Any failure
 * reads as null, so sign-in looks as it did before v3.
 */
export function useSignInExtras(): SignInOptions | null {
  const { client } = useApi();
  const [options, setOptions] = useState<SignInOptions | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    getSignInOptions(client, abort.signal).then(setOptions, () => {
      setOptions(null);
    });
    return () => {
      abort.abort();
    };
  }, [client]);
  return options;
}

/** Whether the api can sign anyone in (`GET /ready`), for the sign-in footer; null when unknown. */
export function useServiceStatus(): ServiceStatus | null {
  const { client } = useApi();
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    readServiceStatus(client, abort.signal).then(setStatus, () => {
      setStatus(null);
    });
    return () => {
      abort.abort();
    };
  }, [client]);
  return status;
}

export function useInvitePreview(token: string) {
  const { client } = useApi();
  return useQuery({
    queryKey: queryKeys.invitePreview(token),
    queryFn: ({ signal }) => getInvitePreview(client, token, signal),
    retry: false,
  });
}

/**
 * The one-shot calls of the signed-out pages. They are plain promises, not mutations, since
 * each page keeps its own busy and failure state. Only an accepted invite changes what a signed-in
 * console has cached: the org list.
 */
export function useAccessActions() {
  const { client } = useApi();
  const cache = useQueryClient();
  return useMemo(
    () => ({
      signUp: (request: SignupRequest) => signUp(client, request),
      verifyEmail: (token: string) => verifyEmail(client, token),
      resendVerification: (request: ResendVerificationRequest) =>
        resendVerification(client, request),
      requestPasswordReset: (request: PasswordResetRequest) =>
        requestPasswordReset(client, request),
      confirmPasswordReset: (request: PasswordResetConfirm) =>
        confirmPasswordReset(client, request),
      acceptInvite: async (token: string) => {
        await acceptInvite(client, token);
        await cache.invalidateQueries({ queryKey: queryKeys.myOrgs() });
      },
    }),
    [client, cache],
  );
}
