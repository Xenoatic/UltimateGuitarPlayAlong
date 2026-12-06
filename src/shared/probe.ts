// UG probe (Phase 0 → 2): records what UG's player does, so the UG adapter can be
// designed from evidence. Shared by the panel (isolated world) and the recorder
// (MAIN world). The arm flag lives in the page's localStorage because the MAIN-world
// script can read that synchronously at document_start, before UG's scripts run.

// v2: hooks UG's player engine ("xtz") directly; markers replaced by notes; bar-scan test.
export const PROBE_VERSION = 2;
export const PROBE_FLAG_KEY = 'ugpa.probe.armedAt';
/** An armed probe expires on its own after this long. */
export const PROBE_MAX_ARMED_MS = 2 * 60 * 60 * 1000;

/** When the probe was armed, or null if it isn't (or the flag expired). */
export function probeArmedAt(storage: Pick<Storage, 'getItem'>, nowMs = Date.now()): number | null {
  let raw: string | null;
  try {
    raw = storage.getItem(PROBE_FLAG_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;
  const armedAt = Number(raw);
  const age = nowMs - armedAt;
  return Number.isFinite(armedAt) && age >= 0 && age < PROBE_MAX_ARMED_MS ? armedAt : null;
}

export interface ProbeCounts {
  requests: number;
  bodies: number;
  bodyBytes: number;
  audioEvents: number;
  mediaEvents: number;
  audioContexts: number;
  mediaElements: number;
  domChanges: number;
  interactions: number;
  markers: number;
  navigations: number;
  pageErrors: number;
  /** JS → engine calls (api._wasmCallSafe). */
  xtzCalls: number;
  /** Engine → JS callbacks (Module.on…). */
  xtzCallbacks: number;
}

/** Live view of UG's player engine, shown in the panel so the user sees the probe working. */
export interface XtzLive {
  state: 'waiting' | 'found' | 'failed';
  /** Why it isn't found (yet). */
  reason: string;
  playing: boolean | null;
  /** Last position the engine reported. */
  sec: number | null;
  measure: number | null;
  /** Last value UG passed to SetPlaybackSpeed. */
  speed: number | null;
  /** Bar-scan test progress, '' if never run. */
  scan: string;
}

export const emptyCounts = (): ProbeCounts => ({
  requests: 0,
  bodies: 0,
  bodyBytes: 0,
  audioEvents: 0,
  mediaEvents: 0,
  audioContexts: 0,
  mediaElements: 0,
  domChanges: 0,
  interactions: 0,
  markers: 0,
  navigations: 0,
  pageErrors: 0,
  xtzCalls: 0,
  xtzCallbacks: 0,
});

/** Panel → recorder. `scanBars` is the only command that moves UG's player. */
export type ProbeCommand =
  | { ugpaProbe: 'cmd'; kind: 'mark'; label: string }
  | { ugpaProbe: 'cmd'; kind: 'save' }
  | { ugpaProbe: 'cmd'; kind: 'scanBars' };

/** Recorder → panel. */
export type ProbeReply =
  | { ugpaProbe: 'reply'; kind: 'status'; sinceMs: number; counts: ProbeCounts; xtz: XtzLive }
  | { ugpaProbe: 'reply'; kind: 'report'; fileName: string; json: string }
  | { ugpaProbe: 'reply'; kind: 'error'; detail: string };

export const isProbeCommand = (d: unknown): d is ProbeCommand =>
  typeof d === 'object' && d !== null && (d as { ugpaProbe?: unknown }).ugpaProbe === 'cmd';

export const isProbeReply = (d: unknown): d is ProbeReply =>
  typeof d === 'object' && d !== null && (d as { ugpaProbe?: unknown }).ugpaProbe === 'reply';
