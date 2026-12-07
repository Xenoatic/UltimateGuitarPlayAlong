// Messages between the UG bridge (MAIN world, src/adapters/ug/main/bridge.ts) and the UG
// adapter (isolated world, src/adapters/ug/adapter.ts). The isolated side sends one tagged
// window message carrying a MessageChannel port; everything else goes over that port, so UG's
// own `message` listeners never see the 30-per-second clock traffic.
// Engine facts behind these messages: docs/INVESTIGATION.md Q2–Q10.

import type { ControlAction, ScanKind } from '../adapter';

export type { ControlAction, ScanKind };

export const BRIDGE_VERSION = 1;

export interface BridgeConnect {
  ugpaBridge: 'connect';
  v: number;
}

export const isBridgeConnect = (d: unknown): d is BridgeConnect =>
  typeof d === 'object' && d !== null && (d as { ugpaBridge?: unknown }).ugpaBridge === 'connect';

// Scans: 'bar' steps with movePlaybackPositionToNextMeasure (from the song start, read after rewind).
// No beat scan: movePlaybackPositionToNextBit moves note by note, not beat by beat (Phase 2 test).

export interface ScanPoint {
  sec: number;
  /** The engine's drawing index for the bar: depends on the selected part (Q2). Diagnostics only. */
  measureIndex: number | null;
}

export interface EngineInfo {
  state: 'waiting' | 'found' | 'failed';
  reason: string;
  /** api.version, e.g. the engine build. */
  version: string | null;
  /** Engine methods or callbacks we rely on that are missing. */
  missing: string[];
}

export interface TabMeta {
  id: string | null;
  title: string | null;
  artist: string | null;
  type: string | null;
  /** UG's own synced video for this tab, if it has one (Q16). */
  ugVideo: { youTubeVideoId: string; videoPointsUrl: string } | null;
}

/** What the engine announced in onScoreLoaded. Units are as the engine sends them. */
export interface ScoreInfo {
  keys: string[];
  durationRaw: number | null;
  startTempoBpm: number | null;
  /** UG's own bar count (onScoreLoaded `nmeasures`; seen 2026-12-06, meaning to be confirmed). */
  nmeasures: number | null;
  /** onScoreLoaded `haveAnacrusis`: the score starts with a pickup bar. */
  haveAnacrusis: boolean | null;
  marks: { name: string; time: number }[];
  parts: string[];
  /** The raw JSON, truncated for very long scores. For diagnostics. */
  json: string;
}

/** Bridge → adapter. Every timestamp is wall-clock ms taken in the MAIN world. */
export type BridgeEvent =
  | { t: 'hello'; v: number }
  | { t: 'engine'; info: EngineInfo }
  | { t: 'tab'; meta: TabMeta }
  /** The `lyrics` markup from UG's tab data (/v1/tab/pro/meta, Q3), or null if it has none. */
  | { t: 'lyrics'; tabId: string | null; markup: string | null }
  | { t: 'score'; wallMs: number; score: ScoreInfo }
  /** An engine position reading: from our clock poll, or a per-note position event. */
  | { t: 'sample'; wallMs: number; sec: number; src: 'poll' | 'note' }
  /** Engine play status: 0 = playing, 1 = paused, 2 = stopped/ready (Q6). */
  | { t: 'status'; wallMs: number; status: number }
  /** The play head was moved (bar click, loop jump, or a seek through the api). */
  | { t: 'jump'; wallMs: number; sec: number; cause: 'playhead' | 'seek' }
  /** The engine's speed changed: by UG's own control, or by our api call (own: true, the song speed F2). */
  | { t: 'speed'; wallMs: number; speed: number; own: boolean }
  | { t: 'loop'; wallMs: number; enabled: boolean }
  | { t: 'volume'; volume: number; muted: boolean }
  | { t: 'scan'; kind: ScanKind; state: 'running' | 'done' | 'failed'; steps: number; detail: string; points?: ScanPoint[] }
  | { t: 'control'; id: number; action: ControlAction; ok: boolean; detail: string };

/** Adapter → bridge. */
export type BridgeCommand =
  | { t: 'scan'; kind: ScanKind }
  | { t: 'control'; id: number; action: ControlAction; value?: number }
  /** Send the current engine, tab, score, speed, loop and status again. */
  | { t: 'resend' };
