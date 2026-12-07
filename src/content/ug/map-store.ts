// Where sync maps come from (ROADMAP Phase 5c): map files bundled with the extension (maps/ in the
// repo → dist/maps/bundle.json), with the user's local edits saved on top in chrome.storage.
//
//   bundled  the map is the file's, no local edits
//   edited   local edits on top of the file as it is now
//   conflict local edits, but the file changed since they were made (or the file came later)
//   local    only a local map, no file
//
// A local copy that is the same as the file (e.g. after exporting it into maps/ and rebuilding)
// is dropped, so the file takes over.

import { resolveLayers, type MapSource } from '../../core/map-layers';
import { parseSyncMap, serializeSyncMap, syncMapKey, type SyncMap } from '../../core/syncmap';
import { listKeys, loadJson, removeKeys, saveJson } from '../../shared/storage';

export type { MapSource };

export interface BundledMap {
  /** Path under maps/. */
  file: string;
  /** Hash of the file's text. */
  hash: string;
  map: SyncMap;
}

export interface LoadedMap {
  map: SyncMap | null;
  source: MapSource;
  bundled: BundledMap | null;
}

/** Storage key of the file hash that local edits were made on. */
const baseKey = (tabId: string, videoId: string): string => `syncmapbase:${tabId}:${videoId}`;

export class MapStore {
  private bundle: Promise<Map<string, BundledMap>> | null = null;
  /** Problems reading the bundle (shown in the Sync window). */
  readonly problems: string[] = [];

  private loadBundle(): Promise<Map<string, BundledMap>> {
    this.bundle ??= (async () => {
      const out = new Map<string, BundledMap>();
      try {
        const res = await fetch(chrome.runtime.getURL('maps/bundle.json'));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { files?: { file: string; hash: string; map: unknown }[] };
        for (const f of data.files ?? []) {
          const parsed = parseSyncMap(f.map);
          if (!parsed.ok) {
            this.problems.push(`maps/${f.file}: ${parsed.reason}`);
            continue;
          }
          out.set(`${parsed.map.ugTabId}:${parsed.map.videoId}`, { file: f.file, hash: f.hash, map: parsed.map });
        }
      } catch (err) {
        this.problems.push(`The bundled maps couldn't be read (${String(err)}). Rebuild and reload the extension.`);
      }
      return out;
    })();
    return this.bundle;
  }

  async bundled(tabId: string, videoId: string): Promise<BundledMap | null> {
    return (await this.loadBundle()).get(`${tabId}:${videoId}`) ?? null;
  }

  private async local(tabId: string, videoId: string): Promise<SyncMap | null> {
    const key = syncMapKey(tabId, videoId);
    const stored = await loadJson<unknown>(key);
    if (stored === undefined) return null;
    const parsed = parseSyncMap(stored);
    if (!parsed.ok) {
      console.warn('[UG Play-Along] stored sync map unusable:', key, parsed.reason);
      return null;
    }
    if (parsed.migrated) await saveJson(key, parsed.map); // stored maps move to the new schema once
    return parsed.map;
  }

  async load(tabId: string, videoId: string): Promise<LoadedMap> {
    const [bundled, local, base] = await Promise.all([this.bundled(tabId, videoId), this.local(tabId, videoId), loadJson<string>(baseKey(tabId, videoId))]);
    const r = resolveLayers(local, bundled, base ?? null);
    if (r.dropLocal) await removeKeys(syncMapKey(tabId, videoId), baseKey(tabId, videoId));
    return { map: r.useLocal ? local : (bundled?.map ?? null), source: r.source, bundled };
  }

  /** Saves the map as the local copy; returns where it now comes from. */
  async save(map: SyncMap, prev: MapSource): Promise<MapSource> {
    const { ugTabId: tabId, videoId } = map;
    const bundled = await this.bundled(tabId, videoId);
    if (bundled && serializeSyncMap(map) === serializeSyncMap(bundled.map)) {
      await removeKeys(syncMapKey(tabId, videoId), baseKey(tabId, videoId));
      return 'bundled';
    }
    await saveJson(syncMapKey(tabId, videoId), map);
    if (!bundled) return 'local';
    // First edit on top of the file: remember which version of it.
    if (prev === 'bundled') {
      await saveJson(baseKey(tabId, videoId), bundled.hash);
      return 'edited';
    }
    return prev === 'conflict' ? 'conflict' : 'edited';
  }

  /** Drops the local copy: the bundled file (if any) is used again. */
  async revert(tabId: string, videoId: string): Promise<void> {
    await removeKeys(syncMapKey(tabId, videoId), baseKey(tabId, videoId));
  }

  /** Keeps the local copy over a changed file (it becomes "edited" on top of the file as it is now). */
  async keepMine(tabId: string, videoId: string): Promise<void> {
    const bundled = await this.bundled(tabId, videoId);
    if (bundled) await saveJson(baseKey(tabId, videoId), bundled.hash);
  }

  /** Every map there is (bundled and local, local edits winning), for Export all; plus stored maps that can't be read. */
  async listAll(): Promise<{ maps: SyncMap[]; unreadable: string[] }> {
    const unreadable: string[] = [];
    for (const key of await listKeys('syncmap:')) {
      const parsed = parseSyncMap(await loadJson<unknown>(key));
      if (!parsed.ok) unreadable.push(`${key} (${parsed.reason})`);
    }
    const ids = new Set<string>();
    for (const b of (await this.loadBundle()).values()) ids.add(`${b.map.ugTabId}\u0000${b.map.videoId}`);
    for (const key of await listKeys('syncmap:')) {
      const [tabId, videoId] = key.slice('syncmap:'.length).split(':');
      if (tabId && videoId) ids.add(`${tabId}\u0000${videoId}`);
    }
    const out: SyncMap[] = [];
    for (const id of ids) {
      const [tabId, videoId] = id.split('\u0000') as [string, string];
      const loaded = await this.load(tabId, videoId);
      if (loaded.map) out.push(loaded.map);
    }
    return { maps: out, unreadable };
  }

  /** Every map for a UG tab, local and bundled, one per video. */
  async listForTab(tabId: string): Promise<{ videoId: string; map: SyncMap; source: MapSource }[]> {
    const out = new Map<string, { videoId: string; map: SyncMap; source: MapSource }>();
    for (const b of (await this.loadBundle()).values()) {
      if (b.map.ugTabId === tabId) out.set(b.map.videoId, { videoId: b.map.videoId, map: b.map, source: 'bundled' });
    }
    for (const key of await listKeys(`syncmap:${tabId}:`)) {
      const videoId = key.slice(`syncmap:${tabId}:`.length);
      const loaded = await this.load(tabId, videoId);
      if (loaded.map) out.set(videoId, { videoId, map: loaded.map, source: loaded.source });
    }
    return [...out.values()];
  }
}
