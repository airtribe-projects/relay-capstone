import { definitionConnectionNames } from '@relay/engine';
import type {
  ConnectionRepository,
  OrgConnectionRepository,
  ScopedVersion,
  TriggerTarget,
} from '@relay/db';
import { fail, ok, type Result } from './result.js';

/** The connection versions a run pins, by scope (REQ-460 part four). */
export interface ConnectionPins {
  readonly workspace: Readonly<Record<string, number>>;
  readonly org: Readonly<Record<string, number>>;
}

export interface ConnectionPinRepositories {
  readonly connections?: Pick<ConnectionRepository, 'currentVersions'>;
  readonly orgConnections?: Pick<OrgConnectionRepository, 'resolve'>;
}

/**
 * The current version of each connection the definition references, read in the trigger's own
 * transaction like the secret pins (REQ-460, D-1272). A name the workspace doesn't have, or a
 * disabled one, refuses the trigger: the run could only fail at that step. Null when
 * connections are off or nothing is referenced; with them off a `$connection` object is v1
 * data and pins nothing.
 */
export async function pinConnections(
  enabled: boolean,
  repos: ConnectionPinRepositories,
  definition: TriggerTarget['definition'],
): Promise<Result<ConnectionPins | null>> {
  if (!enabled) return ok(null);
  const names = definitionConnectionNames(definition);
  if (names.length === 0) return ok(null);
  if (repos.connections === undefined) throw new Error('the connection repository is not wired');
  // A workspace connection of a name replaces the org's, in any status (REQ-450's rule).
  const current: ReadonlyMap<string, ScopedVersion> =
    repos.orgConnections === undefined
      ? new Map(
          [...(await repos.connections.currentVersions(names))].map(([n, version]) => [
            n,
            { scope: 'workspace' as const, version },
          ]),
        )
      : await repos.orgConnections.resolve(names);
  const missing = names.filter((n) => !current.has(n));
  if (missing.length > 0) {
    return fail(
      'connection_missing',
      `the workflow uses ${missing.join(', ')}, which ${missing.length === 1 ? 'is' : 'are'} missing or disabled`,
    );
  }
  const pinned = (scope: ScopedVersion['scope']) =>
    Object.fromEntries(
      [...current].flatMap(([n, v]) => (v.scope === scope ? [[n, v.version] as const] : [])),
    );
  return ok({ workspace: pinned('workspace'), org: pinned('org') });
}

/** The run's pin columns: none without pins, and the org's only when the run uses one. */
export function connectionPinFields(pins: ConnectionPins | null): {
  readonly connectionPins?: Readonly<Record<string, number>>;
  readonly orgConnectionPins?: Readonly<Record<string, number>>;
} {
  if (pins === null) return {};
  return {
    connectionPins: pins.workspace,
    ...(Object.keys(pins.org).length === 0 ? {} : { orgConnectionPins: pins.org }),
  };
}
