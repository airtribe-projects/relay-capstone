import { sql, type Kysely } from 'kysely';
import type { Database } from '../schema/tables.js';
import { DEFAULT_SCOPE, type WorkspaceScope } from './tenancy.js';

/** A saved workflow test case (REQ-337): the case file as stored, never logged. */
export interface TestCaseRow {
  readonly name: string;
  readonly body: unknown;
  readonly revision: number;
  readonly updatedBy: string | null;
  readonly updatedAt: Date;
}

/** What a save did: wrote the row, or found another revision there (and wrote nothing). */
export type TestCaseSave =
  | { readonly kind: 'saved'; readonly row: TestCaseRow }
  | { readonly kind: 'conflict'; readonly revision: number | null };

export interface TestCaseRepository {
  /** The workflow's cases, by name. */
  list(workflowId: string): Promise<TestCaseRow[]>;
  /**
   * Creates or replaces one case. `expected` is the revision the caller read: 0 creates only,
   * a number replaces only that revision, undefined writes whatever is there. A new case starts
   * one revision above any a deleted case of the workflow reached; the caller locks the workflow
   * row first, as for `remove`.
   */
  save(
    workflowId: string,
    name: string,
    body: unknown,
    updatedBy: string | null,
    expected: number | undefined,
  ): Promise<TestCaseSave>;
  /** Deletes the case and raises the workflow's revision floor to its revision. */
  remove(workflowId: string, name: string): Promise<boolean>;
}

interface Raw {
  readonly name: string;
  readonly body: unknown;
  readonly revision: number;
  readonly updated_by: string | null;
  readonly updated_at: Date;
}

const toRow = (r: Raw): TestCaseRow => ({
  name: r.name,
  body: r.body,
  revision: r.revision,
  updatedBy: r.updated_by,
  updatedAt: r.updated_at,
});

const COLUMNS = ['name', 'body', 'revision', 'updated_by', 'updated_at'] as const;

export function createTestCaseRepository(
  db: Kysely<Database>,
  scope: WorkspaceScope = DEFAULT_SCOPE,
): TestCaseRepository {
  const ws = scope.workspaceId;
  const ofWorkflow = (workflowId: string) =>
    db
      .selectFrom('workflow_test_cases')
      .where('workspace_id', '=', ws)
      .where('workflow_id', '=', workflowId);

  // Above every revision a deleted case had, so a revision read before the delete can't match.
  const startRevision = (workflowId: string) =>
    sql<number>`(SELECT revision_floor + 1 FROM workflows
                  WHERE workspace_id = ${ws} AND id = ${workflowId})::int`;

  return {
    async list(workflowId) {
      const rows = await ofWorkflow(workflowId).select(COLUMNS).orderBy('name').execute();
      return rows.map(toRow);
    },

    async save(workflowId, name, body, updatedBy, expected) {
      const json = JSON.stringify(body);
      if (expected === 0) {
        // Create only: a row already there is a conflict, whatever it holds.
        const created = await db
          .insertInto('workflow_test_cases')
          .values({
            workspace_id: ws,
            workflow_id: workflowId,
            name,
            body: sql`${json}::jsonb`,
            revision: startRevision(workflowId),
            updated_by: updatedBy,
          })
          .onConflict((oc) => oc.columns(['workspace_id', 'workflow_id', 'name']).doNothing())
          .returning(COLUMNS)
          .executeTakeFirst();
        if (created !== undefined) return { kind: 'saved', row: toRow(created) };
      } else if (expected !== undefined) {
        const updated = await db
          .updateTable('workflow_test_cases')
          .set({
            body: sql`${json}::jsonb`,
            revision: sql`revision + 1`,
            updated_by: updatedBy,
            updated_at: sql`now()`,
          })
          .where('workspace_id', '=', ws)
          .where('workflow_id', '=', workflowId)
          .where('name', '=', name)
          // A revision past int range must miss the row (a conflict), not fail to bind.
          .where('revision', '=', sql<number>`${expected}::bigint`)
          .returning(COLUMNS)
          .executeTakeFirst();
        if (updated !== undefined) return { kind: 'saved', row: toRow(updated) };
      } else {
        const upserted = await db
          .insertInto('workflow_test_cases')
          .values({
            workspace_id: ws,
            workflow_id: workflowId,
            name,
            body: sql`${json}::jsonb`,
            revision: startRevision(workflowId),
            updated_by: updatedBy,
          })
          .onConflict((oc) =>
            oc.columns(['workspace_id', 'workflow_id', 'name']).doUpdateSet({
              body: sql`excluded.body`,
              revision: sql`workflow_test_cases.revision + 1`,
              updated_by: sql`excluded.updated_by`,
              updated_at: sql`now()`,
            }),
          )
          .returning(COLUMNS)
          .executeTakeFirstOrThrow();
        return { kind: 'saved', row: toRow(upserted) };
      }
      const current = await ofWorkflow(workflowId)
        .select('revision')
        .where('name', '=', name)
        .executeTakeFirst();
      return { kind: 'conflict', revision: current?.revision ?? null };
    },

    async remove(workflowId, name) {
      const res = await db
        .with('gone', (qb) =>
          qb
            .deleteFrom('workflow_test_cases')
            .where('workspace_id', '=', ws)
            .where('workflow_id', '=', workflowId)
            .where('name', '=', name)
            .returning('revision'),
        )
        .updateTable('workflows')
        .from('gone')
        .set({ revision_floor: sql<string>`greatest(workflows.revision_floor, gone.revision)` })
        .where('workflows.workspace_id', '=', ws)
        .where('workflows.id', '=', workflowId)
        .executeTakeFirst();
      return res.numUpdatedRows > 0n;
    },
  };
}
