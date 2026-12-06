// The sync map being worked on, shared by the Sync window and the editor: loads the map for the
// current (UG tab, video), saves every change, and keeps the undo/redo history (FR-E4).

import type { UgAdapter } from '../../adapters/adapter';
import { EditHistory } from '../../core/syncmap-edit';
import { parseSyncMap, syncMapKey, type SyncMapV1 } from '../../core/syncmap';
import { loadJson, saveJson } from '../../shared/storage';
import type { VideoWindow } from './video-window';

export class SyncSession {
  map: SyncMapV1 | null = null;
  readonly history = new EditHistory();
  private readonly listeners = new Set<() => void>();
  private loadedFor = '';

  constructor(
    private readonly adapter: UgAdapter,
    private readonly videoWindow: VideoWindow,
  ) {
    adapter.onChange((c) => {
      if (c === 'tab') void this.load();
    });
    videoWindow.onVideo(() => void this.load());
  }

  get ids(): { tabId: string; videoId: string } | null {
    const tabId = this.adapter.tabId;
    const videoId = this.videoWindow.videoId;
    return tabId && videoId ? { tabId, videoId } : null;
  }

  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  /** Loads the saved map for the current tab and video (history starts over). */
  async load(): Promise<void> {
    const ids = this.ids;
    const key = ids ? syncMapKey(ids.tabId, ids.videoId) : '';
    if (key === this.loadedFor && this.map) return;
    this.loadedFor = key;
    this.history.clear();
    if (!ids) {
      this.map = null;
      this.emit();
      return;
    }
    const stored = await loadJson<unknown>(key);
    const parsed = stored === undefined ? null : parseSyncMap(stored);
    if (parsed && !parsed.ok) console.warn('[UG Play-Along] stored sync map unusable:', parsed.reason);
    if (key !== this.loadedFor) return; // the video changed while loading
    this.map = parsed?.ok ? parsed.map : null;
    this.emit();
  }

  /** Replaces the map with an edited one (undoable) and saves it. */
  async set(next: SyncMapV1, undoable = true): Promise<void> {
    if (undoable && this.map) this.history.record(this.map);
    this.map = next;
    await this.save();
  }

  /** Applies an edit to the current map. */
  async edit(fn: (map: SyncMapV1) => SyncMapV1): Promise<void> {
    if (this.map) await this.set(fn(this.map));
  }

  async undo(): Promise<void> {
    const prev = this.map && this.history.undo(this.map);
    if (prev) {
      this.map = prev;
      await this.save();
    }
  }

  async redo(): Promise<void> {
    const next = this.map && this.history.redo(this.map);
    if (next) {
      this.map = next;
      await this.save();
    }
  }

  private async save(): Promise<void> {
    if (this.map) {
      this.map.updatedAt = new Date().toISOString();
      this.loadedFor = syncMapKey(this.map.ugTabId, this.map.videoId);
      await saveJson(this.loadedFor, this.map);
    }
    this.emit();
  }
}
