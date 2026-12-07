// Which copy of a sync map wins (ROADMAP Phase 5c): a map file bundled with the extension, and
// the user's local copy saved on top of it. Pure: the map store does the storage.

import { serializeSyncMap, type SyncMap } from './syncmap';

/**
 * bundled: the file's map, no local edits · edited: local edits on top of the file as it is now ·
 * conflict: local edits, but the file changed since (or came later) · local: no file.
 */
export type MapSource = 'none' | 'local' | 'bundled' | 'edited' | 'conflict';

export interface LayerResolution {
  source: MapSource;
  /** Use the local copy (else the file's map, if any). */
  useLocal: boolean;
  /** The local copy is the same as the file: drop it. */
  dropLocal: boolean;
}

/**
 * Decides between the local copy and the bundled file. `baseHash` is the file hash the local
 * edits were made on (null if unknown).
 */
export function resolveLayers(local: SyncMap | null, bundled: { hash: string; map: SyncMap } | null, baseHash: string | null): LayerResolution {
  if (!local) return { source: bundled ? 'bundled' : 'none', useLocal: false, dropLocal: false };
  if (!bundled) return { source: 'local', useLocal: true, dropLocal: false };
  if (serializeSyncMap(local) === serializeSyncMap(bundled.map)) return { source: 'bundled', useLocal: false, dropLocal: true };
  return { source: baseHash === bundled.hash ? 'edited' : 'conflict', useLocal: true, dropLocal: false };
}
