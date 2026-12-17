import { loadEmailTemplates } from '@relay/clients';
import { describe, expect, it } from 'vitest';
import {
  queueFollowUpLink,
  type AccountEmailRepositories,
} from '../../../src/services/account-email-service.js';

const USER = { id: 'usr_1', email: 'a@example.com', displayName: null };
const LINKS = {
  publicUrl: 'https://relay.example',
  product: 'Relay',
  templates: loadEmailTemplates(new URL('../../../../../', import.meta.url)),
};

function fakeRepos(opts: { readonly alive: boolean }) {
  const calls: string[] = [];
  const tokens: AccountEmailRepositories['tokens'] = {
    holdUser: () => {
      calls.push('holdUser');
      return Promise.resolve(opts.alive);
    },
    retire: (purpose) => {
      calls.push(`retire:${purpose}`);
      return Promise.resolve(1);
    },
    admit: () => {
      calls.push('admit');
      return Promise.resolve();
    },
    // Inside the cooldown, so the resend is refused and nothing is minted.
    issuedSince: () => Promise.resolve(1),
    issue: () => Promise.reject(new Error('no link expected')),
    spend: () => Promise.reject(new Error('no spend expected')),
  };
  const outbox: AccountEmailRepositories['outbox'] = {
    enqueue: () => Promise.reject(new Error('no email expected')),
  };
  return { repos: { tokens, outbox }, calls };
}

describe('follow-up link', () => {
  it('REQ-721: the user row is held before the verify links are retired, as account deletion locks them', async () => {
    const { repos, calls } = fakeRepos({ alive: true });
    expect(await queueFollowUpLink(repos, LINKS, USER, true)).toBe(false);
    expect(calls.slice(0, 2)).toEqual(['holdUser', 'retire:verify_email']);
  });

  it('REQ-721: an account deleted meanwhile has nothing retired and gets no link', async () => {
    const { repos, calls } = fakeRepos({ alive: false });
    expect(await queueFollowUpLink(repos, LINKS, USER, true)).toBe(false);
    expect(calls).toEqual(['holdUser']);
  });
});
