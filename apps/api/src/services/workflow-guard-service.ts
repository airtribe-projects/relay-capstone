import type { Repositories, WorkflowRecord } from '@relay/db';
import type { AuditSource } from '../lib/audit-source.js';
import { fail, type Result } from './result.js';

/**
 * A workflow managed in Git takes definition writes only from a Git deploy, one that names its
 * commit (REQ-504, D-GIT). The header is a guard against drift, not a credential: whoever holds
 * the scope can still send it, as they could still detach the link.
 */
export async function managedInGit(
  repos: Pick<Repositories, 'workflowGitSources'>,
  id: string,
  source: AuditSource,
): Promise<Result<never> | undefined> {
  if (source.gitCommit !== undefined) return undefined;
  const link = await repos.workflowGitSources.get(id);
  if (link === null) return undefined;
  return fail(
    'workflow_managed_in_git',
    `Workflow ${id} is managed in Git at ${link.repository} (${link.path}); change the file ` +
      'and deploy it, or detach it from Git first',
  );
}

/** The commit a Git deploy named, and its pull request, for the audit summary (REQ-504, REQ-506). */
export const commitOf = (gitWorkflows: boolean, source: AuditSource) =>
  gitWorkflows && source.gitCommit !== undefined
    ? {
        git_commit: source.gitCommit,
        ...(source.gitPullRequest === undefined ? {} : { git_pull_request: source.gitPullRequest }),
      }
    : {};

/** What a new version records of the Git deploy that published it (REQ-506). */
export const versionGitOf = (gitWorkflows: boolean, source: AuditSource) =>
  gitWorkflows && source.gitCommit !== undefined
    ? { commit: source.gitCommit, pullRequest: source.gitPullRequest ?? null }
    : undefined;

/**
 * If-Match on a workflow write (REQ-323): its `updated_at` is the revision, so a save or publish
 * from an editor that read an older one never replaces, or publishes, a change it didn't see.
 */
export function revisionConflict<T>(
  stored: WorkflowRecord,
  expected: string | undefined,
): Result<T> | undefined {
  if (expected === undefined || Date.parse(expected) === stored.updatedAt.getTime())
    return undefined;
  return revisionMoved(stored.id, stored.updatedAt, expected);
}

/** The If-Match refusal for a workflow whose revision is now `at`. */
export const revisionMoved = <T>(id: string, at: Date, expected: string | undefined): Result<T> =>
  fail(
    'revision_conflict',
    `Workflow ${id} changed at ${at.toISOString()}, after the ${String(expected)} you read; read it again first`,
  );
