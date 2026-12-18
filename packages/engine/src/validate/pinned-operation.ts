import type { NodeDef } from '../definition/definition.js';

/** What publish needs of a pinned operation (REQ-494, D-1517). */
export interface PublishOperation {
  readonly method: string;
  readonly paramsCheck: unknown;
  readonly outputCheck: unknown;
}

/** The key `ValidateOptions.operations` is read by. */
export const operationKey = (integration: string, version: number, operation: string): string =>
  JSON.stringify([integration, version, operation]);

export interface PinnedOperationRef {
  readonly integration: string;
  readonly version: number;
  readonly operation: string;
}

/** The operation a call_operation node pins, when its three names are literal. */
export function pinnedOperationOf(node: NodeDef): PinnedOperationRef | null {
  if (node.type !== 'call_operation') return null;
  const integration = node.params?.['integration'];
  const version = node.params?.['version'];
  const operation = node.params?.['operation'];
  if (
    typeof integration !== 'string' ||
    typeof operation !== 'string' ||
    typeof version !== 'number' ||
    !Number.isSafeInteger(version) ||
    version < 1
  )
    return null;
  return { integration, version, operation };
}
