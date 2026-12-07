// The sync map being worked on, shared by the Sync window, the recorder and playback: loads the
// map for the current (UG tab, video) from the map store (bundled file and/or local edits), saves
// every change, and keeps the undo/redo history (FR-E4).

import type { UgAdapter } from '../../adapters/adapter';
import { EditHistory } from '../../core/syncmap-edit';
import { blankSyncMap, syncMapKey, type SyncMap } from '../../core/syncmap';
import type { BundledMap, MapSource, MapStore } from './map-store';
import type { VideoWindow } from './video-window';

export class SyncSession {
  map: SyncMap | null = null;
  /** Where the map comes from (bundled file, local edits, …). */
  source: MapSource = 'none';
  /** The bundled file for this tab and video, if there is one. */
  bundled: BundledMap | null = null;
  readonly history = new EditHistory();
  private readonly listeners = new Set<() => void>();
  private loadedFor = '';

  constructor(
    private readonly adapter: UgAdapter,
    private readonly videoWindow: VideoWindow,
    readonly store: MapStore,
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

  /** True when the map has something synced (a map with every take cleared counts as none). */
  get hasMap(): boolean {
    return !!this.map && this.map.anchors.length > 0;
  }

  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  /** Loads the map for the current tab and video (history starts over). */
  async load(force = false): Promise<void> {
    const ids = this.ids;
    const key = ids ? syncMapKey(ids.tabId, ids.videoId) : '';
    if (!force && key === this.loadedFor && this.map) return;
    this.loadedFor = key;
    this.history.clear();
    if (!ids) {
      this.map = null;
      this.source = 'none';
      this.bundled = null;
      this.emit();
      return;
    }
    const loaded = await this.store.load(ids.tabId, ids.videoId);
    if (key !== this.loadedFor) return; // the video changed while loading
    this.map = loaded.map;
    this.source = loaded.source;
    this.bundled = loaded.bundled;
    this.emit();
  }

  /** Replaces the map with an edited one (undoable) and saves it. */
  async set(next: SyncMap, undoable = true): Promise<void> {
    if (undoable && this.map) this.history.record(this.map);
    this.map = next;
    await this.save();
  }

  /** Applies an edit to the current map. */
  async edit(fn: (map: SyncMap) => SyncMap): Promise<void> {
    if (this.map) await this.set(fn(this.map));
  }

  /**
   * Changes the song settings or the song delay (Audio window). A video with no map yet gets one
   * that holds only the settings (e.g. a click-track video played free, F10).
   */
  async editSong(fn: (map: SyncMap) => SyncMap): Promise<void> {
    const ids = this.ids;
    if (!ids) return;
    const base =
      this.map ??
      blankSyncMap({ ugTabId: ids.tabId, ugTabUrl: location.href, videoId: ids.videoId, videoDurationSec: null, timeline: this.adapter.timeline(), tapMode: 'beat', tapLatencyMs: 0, now: new Date().toISOString() });
    await this.set(fn(base), this.map !== null);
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

  /** Drops local edits; the bundled file is used again (undoable while the page is open). */
  async revertToBundled(): Promise<void> {
    const ids = this.ids;
    if (!ids || !this.bundled) return;
    if (this.map) this.history.record(this.map);
    await this.store.revert(ids.tabId, ids.videoId);
    this.map = this.bundled.map;
    this.source = 'bundled';
    this.emit();
  }

  /** Keeps the local edits over a bundled file that changed. */
  async keepMine(): Promise<void> {
    const ids = this.ids;
    if (!ids) return;
    await this.store.keepMine(ids.tabId, ids.videoId);
    this.source = 'edited';
    this.emit();
  }

  private async save(): Promise<void> {
    const m = this.map;
    if (m) {
      m.updatedAt = new Date().toISOString();
      if (!m.label) {
        const info = this.adapter.tabInfo();
        const label = [info.artist, info.title].filter(Boolean).join(' – ');
        if (label) m.label = label;
      }
      this.loadedFor = syncMapKey(m.ugTabId, m.videoId);
      this.source = await this.store.save(m, this.source);
    }
    this.emit();
  }
}
