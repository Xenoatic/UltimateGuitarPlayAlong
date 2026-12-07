// One-click save of map files into the repo's maps/ folder (File System Access API). You pick
// the folder once; Chrome then lets the page write .json files there (it may ask again in a new
// session, or remember with "Allow on every visit"). A map that already has a file in the folder
// (same UG tab and video, whatever its name) is overwritten in place, so each map stays one file.
//
// The folder handle is kept in this page's IndexedDB (chrome.storage can't hold handles). Note:
// that is UG's origin, and Chrome grants the write permission to that origin.

import { parseSyncMap, serializeSyncMap, syncMapFileName, type SyncMap } from '../../core/syncmap';
import type { MapStore } from './map-store';

type Permission = 'granted' | 'denied' | 'prompt';
type Mode = 'read' | 'readwrite';
interface PermissionHandle {
  queryPermission(o: { mode: Mode }): Promise<Permission>;
  requestPermission(o: { mode: Mode }): Promise<Permission>;
}
type Picker = (o: { id?: string; mode?: Mode }) => Promise<FileSystemDirectoryHandle>;

const DB = 'ugpa-map-folder';
const STORE = 'handles';
const KEY = 'maps';

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = fn(d.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** What to save: the current map (overwriting its file), maps with no file yet, or every map overwriting. */
export type SaveChoice = 'this' | 'new' | 'all';

const label = (m: SyncMap): string => m.label || `tab ${m.ugTabId}`;

/** Runs a save and describes it for the note under the buttons (call from a click). */
export async function saveMaps(folder: MapFolder, store: MapStore, choice: SaveChoice, current: SyncMap | null): Promise<string> {
  try {
    const { maps, unreadable } = choice === 'this' ? { maps: current ? [current] : [], unreadable: [] as string[] } : await store.listAll();
    if (!maps.length) return 'No map to save.';
    const r = await folder.save(maps, choice !== 'new');
    const written = maps.filter((m) => !r.skipped.includes(m));
    const bad = unreadable.length ? ` ⚠ ${unreadable.length} stored map(s) couldn't be read and were left out: ${unreadable.join('; ')}. Tell Claude.` : '';
    return (
      `Saved in ${r.folder}/: ${written.length ? written.map(label).join(', ') : 'nothing new'}.` +
      (r.skipped.length ? ` Already there, left as they are: ${r.skipped.map(label).join(', ')}.` : '') +
      bad
    );
  } catch (err) {
    return err instanceof DOMException && err.name === 'AbortError' ? 'Not saved (no folder picked).' : `Not saved: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export class MapFolder {
  private handle: FileSystemDirectoryHandle | null = null;

  get supported(): boolean {
    return typeof (window as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker === 'function';
  }

  /** The chosen folder's name, if one was chosen before. */
  async folderName(): Promise<string | null> {
    return (await this.stored())?.name ?? null;
  }

  private async stored(): Promise<FileSystemDirectoryHandle | null> {
    if (this.handle) return this.handle;
    try {
      this.handle = (await idb<FileSystemDirectoryHandle | undefined>('readonly', (s) => s.get(KEY))) ?? null;
    } catch {
      this.handle = null;
    }
    return this.handle;
  }

  /** Asks for the folder (call from a click). */
  async choose(mode: Mode = 'readwrite'): Promise<FileSystemDirectoryHandle> {
    const pick = (window as unknown as { showDirectoryPicker: Picker }).showDirectoryPicker;
    const h = await pick({ id: 'ugpa-maps', mode });
    this.handle = h;
    await idb('readwrite', (s) => s.put(h, KEY));
    return h;
  }

  /** The folder with write permission, asking for the folder or the permission if needed (call from a click). */
  private async ready(mode: Mode = 'readwrite'): Promise<FileSystemDirectoryHandle> {
    const h = (await this.stored()) ?? (await this.choose(mode));
    const p = h as unknown as PermissionHandle;
    if ((await p.queryPermission({ mode })) !== 'granted' && (await p.requestPermission({ mode })) !== 'granted') {
      throw new Error(`No permission to ${mode === 'read' ? 'read' : 'write to'} the folder "${h.name}".`);
    }
    return h;
  }

  /** Every .json file in the folder and its subfolders (asks for the folder the first time; read only). */
  async readAll(): Promise<{ folder: string; files: File[] }> {
    const dir = await this.ready('read');
    const files: File[] = [];
    const walk = async (d: FileSystemDirectoryHandle, depth: number): Promise<void> => {
      for await (const [name, entry] of d as unknown as AsyncIterable<[string, FileSystemHandle]>) {
        if (entry.kind === 'directory' && depth < 4) await walk(entry as FileSystemDirectoryHandle, depth + 1);
        else if (entry.kind === 'file' && name.toLowerCase().endsWith('.json')) files.push(await (entry as FileSystemFileHandle).getFile());
      }
    };
    await walk(dir, 0);
    return { folder: dir.name, files };
  }

  /**
   * Writes the maps. `overwrite` false skips maps that already have a file in the folder.
   * Returns the folder name, the files written and the maps skipped.
   */
  async save(maps: readonly SyncMap[], overwrite: boolean): Promise<{ folder: string; files: string[]; skipped: SyncMap[] }> {
    const dir = await this.ready();
    // Existing files by (tab, video), so a map keeps its file even if its name would now differ.
    const existing = new Map<string, string>();
    for await (const [name, entry] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      if (entry.kind !== 'file' || !name.toLowerCase().endsWith('.json')) continue;
      try {
        const parsed = parseSyncMap(JSON.parse(await (await (entry as FileSystemFileHandle).getFile()).text()));
        if (parsed.ok) existing.set(`${parsed.map.ugTabId}:${parsed.map.videoId}`, name);
      } catch {
        /* not a map file */
      }
    }
    const files: string[] = [];
    const skipped: SyncMap[] = [];
    for (const m of maps) {
      const had = existing.get(`${m.ugTabId}:${m.videoId}`);
      if (had && !overwrite) {
        skipped.push(m);
        continue;
      }
      const name = had ?? syncMapFileName(m);
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await w.write(serializeSyncMap(m));
      await w.close();
      files.push(name);
    }
    return { folder: dir.name, files, skipped };
  }
}
