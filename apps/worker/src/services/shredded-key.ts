import { WorkspaceKeyShreddedError } from '@relay/engine';

/**
 * A key read that answers `'shredded'` for a crypto-shredded key (REQ-763) instead of throwing:
 * no retry or reclaim brings that key back, so the caller fails its step permanently. Any other
 * error, a database failure included, still propagates.
 */
export async function keyOrShredded<K>(read: () => Promise<K>): Promise<K | 'shredded'> {
  try {
    return await read();
  } catch (err) {
    if (err instanceof WorkspaceKeyShreddedError) return 'shredded';
    throw err;
  }
}
