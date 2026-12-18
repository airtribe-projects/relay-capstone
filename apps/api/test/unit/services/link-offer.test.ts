import { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import {
  createDb,
  createRepositories,
  createSlackLinkRepository,
  createTeamsLinkRepository,
  DEFAULT_WORKSPACE_ID,
} from '@relay/db';
import { createSlackLinkService } from '../../../src/services/slack-link-service.js';
import { createTeamsLinkService } from '../../../src/services/teams-link-service.js';

const down = new Error('connection terminated');

describe('link offers when the code cannot be stored', () => {
  it('REQ-461: a Slack offer answers a failed result, so the press can ask for a retry', async () => {
    const db = createDb(new Pool());
    try {
      const scope = { workspaceId: DEFAULT_WORKSPACE_ID };
      const repos = {
        slackLinks: createSlackLinkRepository(db, scope),
        audit: createRepositories(db).audit,
      };
      vi.spyOn(repos.slackLinks, 'offerCode').mockRejectedValue(down);
      const service = createSlackLinkService({ uow: { transaction: (fn) => fn(repos) } });
      const res = await service.offer({
        teamId: 'T0',
        userId: 'U0',
        userName: 'ana',
        teamDomain: 'acme',
      });
      expect(res).toMatchObject({ ok: false, error: { code: 'internal_error' } });
    } finally {
      await db.destroy();
    }
  });

  it('REQ-462: a Teams offer answers a failed result, so the card can ask for a retry', async () => {
    const db = createDb(new Pool());
    try {
      const scope = { workspaceId: DEFAULT_WORKSPACE_ID };
      const repos = {
        teamsLinks: createTeamsLinkRepository(db, scope),
        audit: createRepositories(db).audit,
      };
      vi.spyOn(repos.teamsLinks, 'offerCode').mockRejectedValue(down);
      const service = createTeamsLinkService({ uow: { transaction: (fn) => fn(repos) } });
      const res = await service.offer({ tenantId: 'tn', aadObjectId: 'aad', userName: 'Ana' });
      expect(res).toMatchObject({ ok: false, error: { code: 'internal_error' } });
    } finally {
      await db.destroy();
    }
  });
});
