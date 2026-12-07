// The interface the rest of the extension uses to follow a tab player (PRODUCT.md §7.3).
// Only src/adapters/ug/ knows how UG works; everything else talks to this.

import type { LyricLine } from '../core/lyrics';
import type { TabClockQuality } from '../core/tab-clock';
import type { Timeline, TimelinePlace } from '../core/timeline';

export interface TabInfo {
  id: string | null;
  url: string;
  title: string | null;
  artist: string | null;
  /** The site's own synced video for this tab, if any. */
  siteVideoId: string | null;
}

export interface TabPosition {
  wallMs: number;
  /** Tab time τ: seconds at 100% speed. */
  tauSec: number;
  playing: boolean;
  /** The player's speed setting (1 = 100%). */
  speed: number;
  /** Measured tab seconds per wall second (0 while paused). Unreliable while `segmentAgeMs` is small. */
  rate: number;
  /** How long UG has played (or sat) without a jump, play/pause or speed change, in wall ms. */
  segmentAgeMs: number;
  quality: TabClockQuality;
  residualMs: number | null;
  /** Changes at every jump, play/pause and speed change. */
  epoch: number;
  /** Bar and beat, once a timeline exists. */
  place: TimelinePlace | null;
}

export type LayerState = 'ok' | 'waiting' | 'warn' | 'failed';

/** One part of the adapter (bridge, engine, clock, …) and how it is doing. Shown in diagnostics. */
export interface AdapterLayer {
  name: string;
  state: LayerState;
  detail: string;
}

/** Only bars: the engine's beat step moves note by note, so beats come from the bar lengths. */
export type ScanKind = 'bar';

export interface ScanState {
  kind: ScanKind;
  state: 'running' | 'done' | 'failed';
  steps: number;
  detail: string;
}

export type ControlAction = 'play' | 'pause' | 'seek' | 'speed' | 'volume';

export interface ControlResult {
  action: ControlAction;
  ok: boolean;
  detail: string;
}

export type AdapterChange = 'status' | 'tab' | 'timeline' | 'jump' | 'scan' | 'control' | 'lyrics';

/** The tab's own lyrics, timed in tab time (FR-L2 source 1). */
export interface TabLyrics {
  /** waiting: not seen yet; none: the tab has no lyrics; ok: lines below. */
  state: 'waiting' | 'none' | 'ok';
  lines: LyricLine[];
}

export interface UgAdapter {
  /** From the page URL, available at once. */
  readonly tabId: string | null;
  layers(): AdapterLayer[];
  tabInfo(): TabInfo;
  timeline(): Timeline | null;
  lyrics(): TabLyrics;
  position(wallMs?: number): TabPosition | null;
  /** The player's volume as last reported (for restoring after a mute). */
  volume(): number | null;
  scan(kind: ScanKind): void;
  /**
   * Song speed (F2): the player runs at UG's own speed setting × this factor (1 = as UG shows).
   * Re-applied whenever UG's speed control is used.
   */
  setSpeedFactor(factor: number): void;
  /** UG's own speed setting (null until seen) and the factor on top of it. */
  speedInfo(): { ui: number | null; factor: number };
  scanState(): ScanState | null;
  control(action: ControlAction, value?: number): Promise<ControlResult>;
  onChange(listener: (change: AdapterChange) => void): () => void;
  /** Everything useful for a bug report, as plain JSON. */
  diagnostics(): unknown;
}
