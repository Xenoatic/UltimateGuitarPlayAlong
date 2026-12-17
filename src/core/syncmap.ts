// The sync map (PRODUCT.md §11): anchors that tie performed bars (or beats) to video times, for
// one (UG tab, YouTube video) pair. Pure: storage happens elsewhere.
//
// Every take of taps is kept (FR-T4): the first recording and each punch-in alike. So the cleanup
// can be re-run with pins, breaks or new parameters. `bar` is a performed bar index; `beat` is 0
// in downbeat mode.
//
// Schema history: /1 kept the first recording as rawTaps + firstTapBar (+ punches, briefly);
// /2 (2026-12-06, Phase 5c) keeps a list of takes. parseSyncMap migrates /1 maps.

import { cleanTaps, type AnchorFlag, type AnchorSrc, type CleanupParams, type CleanupResult } from './tap-cleanup';
import type { Timeline } from './timeline';

export const SYNCMAP_SCHEMA = 'ugpa.syncmap/2';
const SYNCMAP_SCHEMA_V1 = 'ugpa.syncmap/1';

export type TapMode = 'downbeat' | 'beat';

export interface Anchor {
  bar: number;
  beat: number;
  vSec: number;
  src: AnchorSrc;
  pinned: boolean;
  flag: AnchorFlag;
  /** The tap assigned to this anchor (latency applied), or null if none. Absent in maps saved before 2026-12-06. */
  tapSec?: number | null;
}

/** How much the cleanup smooths: the fit spans ±3 bars, ±1 bar, or none (anchors on the taps). */
export type Smoothing = 'strong' | 'light' | 'off';
export const SMOOTHING_HALF_WIDTH: Record<Smoothing, number> = { strong: 3, light: 1, off: 0 };

/**
 * One take of taps: a recording from (bar, beat) on. Taps are raw video times (before the
 * tap-latency correction), in order. Later takes replace the slots they cover.
 */
export interface Take {
  bar: number;
  beat: number;
  taps: number[];
  /** The video rate while tapping (informational). */
  rate?: number;
}

/**
 * Per-song settings (ROADMAP F1, F2, F5, F10), set once in the Audio window and kept with the map.
 * Added 2026-12-07 without a schema bump: maps without them read as the defaults.
 */
export interface SongSettings {
  /**
   * How UG's speed is adjusted for the recording's tempo: 'off'; 'auto' (from the map: the
   * recording's tempo against UG's); or a percentage (104 = UG plays 4% faster than it shows).
   */
  speed: 'off' | 'auto' | number;
  /** Lyrics shown this much earlier (ms; negative = later). */
  lyricsMs: number;
  /** Free run (no usable bars): the video time when the tab is at 0 s. */
  startSec: number;
}

export const DEFAULT_SONG: SongSettings = { speed: 'off', lyricsMs: 0, startSec: 0 };

export interface SyncMap {
  schema: typeof SYNCMAP_SCHEMA;
  ugTabId: string;
  ugTabUrl: string;
  /** "Artist – Song", for people reading the map file. */
  label?: string;
  /** The tab's structure when the map was made: a different one means UG's tab changed (FR-S2). */
  ugFingerprint: { performedBars: number; timelineHash: string };
  videoId: string;
  videoDurationSec: number | null;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
  tapMode: TapMode;
  /**
   * avOffsetMs was the per-song delay (F5). Since 2026-12-17 the delay belongs to the audio setup
   * only; parseSyncMap folds an old value into the anchors and taps, so it is always 0 now.
   */
  offsets: { tapLatencyMs: number; avOffsetMs: number };
  song: SongSettings;
  smoothing: Smoothing;
  /** Takes in the order made: the first recording, then punch-ins. */
  takes: Take[];
  anchors: Anchor[];
  /** Performed bars where a new section starts (smoothing never crosses one). */
  sectionBreaks: number[];
  unsyncedBars: number[];
  /** Bars Auto-map heard no beats in (a break), shown as problems to check. Optional: absent = none. */
  quietBars?: number[];
  notes: string;
}

export const syncMapKey = (ugTabId: string, videoId: string): string => `syncmap:${ugTabId}:${videoId}`;

/** A slot: one thing tapped. */
export interface Slot {
  bar: number;
  beat: number;
  tSec: number;
}

/** The slots of a timeline for a tap mode, in performed order. */
export function slotsFor(timeline: Timeline, mode: TapMode): Slot[] {
  const out: Slot[] = [];
  for (const b of timeline.bars) {
    if (mode === 'downbeat') out.push({ bar: b.index, beat: 0, tSec: b.startSec });
    else b.beats.forEach((tSec, beat) => out.push({ bar: b.index, beat, tSec }));
  }
  return out;
}

/** FNV-1a over the bar starts in ms: changes when UG's tab structure changes. */
export function timelineHash(timeline: Timeline): string {
  let h = 0x811c9dc5;
  const feed = (n: number): void => {
    const s = `${n},`;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  };
  for (const b of timeline.bars) feed(Math.round(b.startSec * 1000));
  feed(Math.round(timeline.endSec * 1000));
  return `fnv1a:${h.toString(16).padStart(8, '0')}`;
}

export function fingerprint(timeline: Timeline): SyncMap['ugFingerprint'] {
  return { performedBars: timeline.bars.length, timelineHash: timelineHash(timeline) };
}

/** Does the map still fit the tab as UG has it now? */
export function fingerprintMatches(map: SyncMap, timeline: Timeline): boolean {
  const now = fingerprint(timeline);
  return now.performedBars === map.ugFingerprint.performedBars && now.timelineHash === map.ugFingerprint.timelineHash;
}

export interface Recompute {
  anchors: Anchor[];
  /** Raw taps dropped as double taps. */
  dropped: number;
  /** Taps after the end of the song, ignored. */
  overflow: number;
}

/**
 * Marks the longest run of values that keeps strictly increasing (in order, gaps allowed). Used to
 * find anchors that go backwards in video time: the map must never make the video run backwards.
 */
export function increasingSubset(values: readonly number[]): boolean[] {
  // Patience sorting: tails[k] = index of the smallest last value of an increasing run of length k+1.
  const tails: number[] = [];
  const prev: number[] = new Array<number>(values.length).fill(-1);
  values.forEach((v, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[tails[mid]!]! < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1]!;
    tails[lo] = i;
  });
  const keep: boolean[] = new Array<boolean>(values.length).fill(false);
  for (let i = tails.length ? tails[tails.length - 1]! : -1; i >= 0; i = prev[i]!) keep[i] = true;
  return keep;
}

/**
 * Runs the cleanup on the map's takes against the timeline, in the order made (each replaces the
 * slots it covers), then puts pinned anchors on top. Pins outside the tapped range are kept.
 * Anchors that go backwards in video time get the 'order' flag (playback ignores them).
 */
export function recomputeAnchors(
  map: Pick<SyncMap, 'takes' | 'anchors' | 'sectionBreaks' | 'tapMode' | 'offsets' | 'smoothing'>,
  timeline: Timeline,
  params?: Partial<CleanupParams>,
): Recompute {
  const slots = slotsFor(timeline, map.tapMode);
  const slotOf = (bar: number, beat: number): number => slots.findIndex((s) => s.bar === bar && s.beat === beat);
  const latency = map.offsets.tapLatencyMs / 1000;
  const breakSlots = map.sectionBreaks.map((bar) => slotOf(bar, 0)).filter((i) => i >= 0);
  const run = (firstSlot: number, taps: readonly number[]): CleanupResult =>
    cleanTaps({
      slotT: slots.map((s) => s.tSec),
      firstSlot,
      taps: taps.map((t) => t - latency),
      sectionBreaks: breakSlots,
      params: { fitHalfWidth: SMOOTHING_HALF_WIDTH[map.smoothing ?? 'strong'], ...params },
    });

  const bySlot = new Map<number, Anchor>();
  let dropped = 0;
  let overflow = 0;
  for (const take of map.takes) {
    // A take whose first slot doesn't exist in this mode starts on its bar's downbeat.
    const s = slotOf(take.bar, take.beat) >= 0 ? slotOf(take.bar, take.beat) : slotOf(take.bar, 0);
    if (s < 0) continue;
    const r = run(s, take.taps);
    for (const a of r.anchors) bySlot.set(a.slot, { bar: slots[a.slot]!.bar, beat: slots[a.slot]!.beat, vSec: a.vSec, src: a.src, pinned: false, flag: a.flag, tapSec: a.tapSec });
    dropped += r.dropped.length;
    overflow += r.overflow;
  }
  for (const a of map.anchors) {
    const i = slotOf(a.bar, a.beat);
    if (!a.pinned || i < 0 || !Number.isFinite(a.vSec)) continue;
    const tapSec = bySlot.get(i)?.tapSec ?? a.tapSec ?? null;
    bySlot.set(i, { bar: a.bar, beat: a.beat, vSec: a.vSec, src: a.src, pinned: true, flag: null, tapSec });
  }

  const anchors = [...bySlot.keys()].sort((x, y) => x - y).map((i) => bySlot.get(i)!);
  const keep = increasingSubset(anchors.map((a) => a.vSec));
  anchors.forEach((a, i) => {
    if (!keep[i]) a.flag = 'order';
  });
  return { anchors, dropped, overflow };
}

/** A /1 map as stored (only the fields that changed in /2). */
interface SyncMapFields {
  firstTapBar?: number;
  recordRate?: number;
  rawTaps?: { vSec: number }[];
  punches?: { bar: number; beat: number; taps: number[] }[];
}

/** /1 → /2: the first recording and its punch-ins become takes. Anchors are kept as they were. */
export function migrateV1(v1: Record<string, unknown>): SyncMap {
  const { firstTapBar, recordRate, rawTaps, punches, ...rest } = v1 as SyncMapFields & Record<string, unknown>;
  const takes: Take[] = [];
  if (rawTaps?.length) takes.push({ bar: firstTapBar ?? 0, beat: 0, taps: rawTaps.map((t) => t.vSec), ...(recordRate && recordRate !== 1 ? { rate: recordRate } : {}) });
  for (const p of punches ?? []) takes.push({ bar: p.bar, beat: p.beat, taps: [...p.taps] });
  return { ...(rest as unknown as SyncMap), schema: SYNCMAP_SCHEMA, smoothing: (rest.smoothing as Smoothing | undefined) ?? 'strong', takes };
}

/** Checks a stored or imported object (migrating older schemas); returns the map or a reason it can't be used. */
export function parseSyncMap(value: unknown): { ok: true; map: SyncMap; migrated: boolean } | { ok: false; reason: string } {
  if (typeof value !== 'object' || value === null) return { ok: false, reason: 'not an object' };
  const raw = value as Record<string, unknown>;
  let migrated = false;
  let m: Partial<SyncMap>;
  if (raw.schema === SYNCMAP_SCHEMA_V1) {
    const v1 = raw as SyncMapFields;
    if (!Array.isArray(v1.rawTaps)) return { ok: false, reason: 'missing taps' };
    if (!v1.rawTaps.every((t) => typeof t?.vSec === 'number' && Number.isFinite(t.vSec))) return { ok: false, reason: 'bad raw tap' };
    m = migrateV1(raw);
    migrated = true;
  } else if (raw.schema === SYNCMAP_SCHEMA) {
    m = raw as Partial<SyncMap>;
  } else {
    return { ok: false, reason: `unknown schema ${String(raw.schema)}` };
  }
  if (typeof m.ugTabId !== 'string' || typeof m.videoId !== 'string') return { ok: false, reason: 'missing tab or video id' };
  if (!Array.isArray(m.takes) || !Array.isArray(m.anchors)) return { ok: false, reason: 'missing takes or anchors' };
  const finite = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x);
  if (!m.anchors.every((a) => finite(a.bar) && finite(a.beat) && finite(a.vSec))) return { ok: false, reason: 'bad anchor' };
  if (!m.takes.every((t) => finite(t.bar) && finite(t.beat) && Array.isArray(t.taps) && t.taps.every(finite))) return { ok: false, reason: 'bad take' };
  const map = { smoothing: 'strong', sectionBreaks: [], unsyncedBars: [], notes: '', ...m } as SyncMap;
  map.song = normalizeSong(m.song);
  if (map.quietBars !== undefined && !(Array.isArray(map.quietBars) && map.quietBars.every((b) => Number.isInteger(b)))) delete map.quietBars;
  map.offsets = { tapLatencyMs: finite(m.offsets?.tapLatencyMs) ? m.offsets!.tapLatencyMs : 0, avOffsetMs: 0 };
  const delayMs = finite(m.offsets?.avOffsetMs) ? m.offsets!.avOffsetMs : 0;
  if (delayMs !== 0) {
    // The old song delay played the video delayMs later in its own time: the same as every bar
    // being that much later in the video. The lyrics and the no-map start moved with it.
    const d = delayMs / 1000;
    map.anchors = map.anchors.map((a) => ({ ...a, vSec: a.vSec + d }));
    map.takes = map.takes.map((t) => ({ ...t, taps: t.taps.map((x) => x + d) }));
    map.song = { ...map.song, lyricsMs: map.song.lyricsMs + delayMs, startSec: map.song.startSec + d };
    migrated = true;
  }
  return { ok: true, map, migrated };
}

/** Song settings with every field valid (unknown or broken values become the defaults). */
export function normalizeSong(value: unknown): SongSettings {
  const s = (typeof value === 'object' && value !== null ? value : {}) as Partial<Record<keyof SongSettings, unknown>>;
  const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  const speed = s.speed === 'auto' || s.speed === 'off' ? s.speed : finite(s.speed) && s.speed >= 25 && s.speed <= 400 ? s.speed : DEFAULT_SONG.speed;
  return { speed, lyricsMs: finite(s.lyricsMs) ? s.lyricsMs : 0, startSec: finite(s.startSec) ? s.startSec : 0 };
}

/**
 * The recording's typical stretch: median video seconds per tab second between neighbouring
 * usable anchors (1 = the band plays at UG's written tempo; 0.96 = 4% faster). Null if too short.
 */
export function mapStretch(map: Pick<SyncMap, 'anchors' | 'tapMode'>, timeline: Timeline): number | null {
  const tOf = new Map(slotsFor(timeline, map.tapMode).map((s) => [`${s.bar}:${s.beat}`, s.tSec]));
  const pts = map.anchors
    .filter((a) => a.flag !== 'order')
    .map((a) => ({ t: tOf.get(`${a.bar}:${a.beat}`), v: a.vSec }))
    .filter((p): p is { t: number; v: number } => p.t !== undefined)
    .sort((a, b) => a.t - b.t);
  const ks: number[] = [];
  for (let i = 1; i < pts.length; i++) {
    const dt = pts[i]!.t - pts[i - 1]!.t;
    if (dt > 0) ks.push((pts[i]!.v - pts[i - 1]!.v) / dt);
  }
  if (ks.length < 4) return null;
  ks.sort((a, b) => a - b);
  return ks[ks.length >> 1]!;
}

/** Song speed limits: UG's speed is never pushed outside these factors. */
const SPEED_FACTOR_MIN = 0.5;
const SPEED_FACTOR_MAX = 1.5;

/**
 * The factor UG's speed is multiplied by for this song (F2): 1 when off, the set percentage, or
 * (auto) the inverse of the map's stretch, rounded to 0.1%. Null timeline or short map: 1.
 */
export function songSpeedFactor(map: Pick<SyncMap, 'anchors' | 'tapMode' | 'song'> | null, timeline: Timeline | null): number {
  const sp = map?.song.speed ?? 'off';
  let f = 1;
  if (typeof sp === 'number') f = sp / 100;
  else if (sp === 'auto' && map && timeline) {
    const k = mapStretch(map, timeline);
    if (k && k > 0) f = 1 / k;
  }
  return Math.round(Math.min(SPEED_FACTOR_MAX, Math.max(SPEED_FACTOR_MIN, f)) * 1000) / 1000;
}

/** A map with no takes yet (for a first take, or to hold song settings for a video with no taps). */
export function blankSyncMap(o: {
  ugTabId: string;
  ugTabUrl: string;
  videoId: string;
  videoDurationSec: number | null;
  timeline: Timeline | null;
  tapMode: TapMode;
  tapLatencyMs: number;
  now: string;
}): SyncMap {
  return {
    schema: SYNCMAP_SCHEMA,
    ugTabId: o.ugTabId,
    ugTabUrl: o.ugTabUrl,
    ugFingerprint: o.timeline ? fingerprint(o.timeline) : { performedBars: 0, timelineHash: '' },
    videoId: o.videoId,
    videoDurationSec: o.videoDurationSec,
    isDefault: true,
    createdAt: o.now,
    updatedAt: o.now,
    tapMode: o.tapMode,
    offsets: { tapLatencyMs: o.tapLatencyMs, avOffsetMs: 0 },
    song: { ...DEFAULT_SONG },
    smoothing: 'strong',
    takes: [],
    anchors: [],
    sectionBreaks: [],
    unsyncedBars: [],
    notes: '',
  };
}

/** Schema of a file holding several maps (Export all; ROADMAP F11). */
export const MAPLIBRARY_SCHEMA = 'ugpa.maplibrary/1';

/**
 * Reads a file that holds one map or many: a single map, a list of maps, a library
 * ({schema: ugpa.maplibrary/1, maps: [...]}) or the build's bundle ({files: [{map}]}).
 */
export function parseMapFile(value: unknown): { maps: SyncMap[]; problems: string[] } {
  const maps: SyncMap[] = [];
  const problems: string[] = [];
  const take = (v: unknown, where: string): void => {
    const r = parseSyncMap(v);
    if (r.ok) maps.push(r.map);
    else problems.push(`${where}: ${r.reason}`);
  };
  const o = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  if (Array.isArray(value)) value.forEach((v, i) => take(v, `map ${i + 1}`));
  else if (o && Array.isArray(o.maps)) o.maps.forEach((v, i) => take(v, `map ${i + 1}`));
  else if (o && Array.isArray(o.files)) o.files.forEach((f, i) => take((f as { map?: unknown })?.map, String((f as { file?: unknown })?.file ?? `map ${i + 1}`)));
  else take(value, 'the file');
  return { maps, problems };
}

/** Several maps as one file (Export all). */
export function serializeMapLibrary(maps: readonly SyncMap[]): string {
  const body = maps.map((m) => serializeSyncMap(m).trimEnd().replace(/\n/g, '\n  '));
  return `{\n  "schema": ${JSON.stringify(MAPLIBRARY_SCHEMA)},\n  "maps": [\n  ${body.join(',\n  ')}\n  ]\n}\n`;
}

/** Rounds to 0.1 ms (keeps map files short; far below anything audible). */
const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;

/**
 * The map as a file: stable key order, times rounded to 0.1 ms, one anchor and one take per line,
 * so a git diff shows what changed. Two maps with the same content give the same text.
 */
export function serializeSyncMap(map: SyncMap): string {
  const anchor = (a: Anchor): string =>
    JSON.stringify({ bar: a.bar, beat: a.beat, vSec: r4(a.vSec), src: a.src, pinned: a.pinned, flag: a.flag, tapSec: a.tapSec === undefined || a.tapSec === null ? null : r4(a.tapSec) });
  const take = (t: Take): string => JSON.stringify({ bar: t.bar, beat: t.beat, ...(t.rate !== undefined ? { rate: t.rate } : {}), taps: t.taps.map(r4) });
  const list = (items: string[]): string => (items.length ? `[\n    ${items.join(',\n    ')}\n  ]` : '[]');
  const fields: [string, string][] = [
    ['schema', JSON.stringify(map.schema)],
    ['label', JSON.stringify(map.label ?? '')],
    ['ugTabId', JSON.stringify(map.ugTabId)],
    ['ugTabUrl', JSON.stringify(map.ugTabUrl)],
    ['videoId', JSON.stringify(map.videoId)],
    ['videoDurationSec', JSON.stringify(map.videoDurationSec === null ? null : r4(map.videoDurationSec))],
    ['isDefault', JSON.stringify(map.isDefault)],
    ['createdAt', JSON.stringify(map.createdAt)],
    ['updatedAt', JSON.stringify(map.updatedAt)],
    ['ugFingerprint', JSON.stringify({ performedBars: map.ugFingerprint.performedBars, timelineHash: map.ugFingerprint.timelineHash })],
    ['tapMode', JSON.stringify(map.tapMode)],
    ['offsets', JSON.stringify({ tapLatencyMs: map.offsets.tapLatencyMs, avOffsetMs: map.offsets.avOffsetMs })],
    ['song', JSON.stringify({ speed: map.song.speed, lyricsMs: map.song.lyricsMs, startSec: r4(map.song.startSec) })],
    ['smoothing', JSON.stringify(map.smoothing)],
    ['sectionBreaks', JSON.stringify(map.sectionBreaks)],
    ['unsyncedBars', JSON.stringify(map.unsyncedBars)],
    ...(map.quietBars?.length ? [['quietBars', JSON.stringify(map.quietBars)] as [string, string]] : []),
    ['notes', JSON.stringify(map.notes)],
    ['takes', list(map.takes.map(take))],
    ['anchors', list(map.anchors.map(anchor))],
  ];
  return `{\n${fields.map(([k, v]) => `  ${JSON.stringify(k)}: ${v}`).join(',\n')}\n}\n`;
}

/** A file name for the map: "artist-song-<tabId>-<videoId>.json" (lowercase, dashes). */
export function syncMapFileName(map: Pick<SyncMap, 'label' | 'ugTabId' | 'videoId'>): string {
  const slug = (map.label ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${slug ? `${slug}-` : ''}${map.ugTabId}-${map.videoId}.json`;
}

export interface TapModeMismatch {
  /** The mode the taps look like they were made in. */
  likely: TapMode;
  /** Median video seconds per tab second between neighbouring anchors (≈ 1 when right). */
  stretch: number;
}

/**
 * Were the taps made in the other mode? Tapping every beat in "Downbeats" mode makes each beat
 * count as a bar, so the map claims the video runs at about 1/(beats per bar) of the tab's speed;
 * the reverse gives about (beats per bar)×. Null when the map looks right (or is too short to tell).
 */
export function tapModeMismatch(map: Pick<SyncMap, 'anchors' | 'tapMode'>, timeline: Timeline): TapModeMismatch | null {
  const tOf = new Map(slotsFor(timeline, map.tapMode).map((s) => [`${s.bar}:${s.beat}`, s.tSec]));
  const pts = map.anchors
    .map((a) => ({ t: tOf.get(`${a.bar}:${a.beat}`), v: a.vSec }))
    .filter((p): p is { t: number; v: number } => p.t !== undefined)
    .sort((a, b) => a.t - b.t);
  const ks: number[] = [];
  for (let i = 1; i < pts.length; i++) {
    const dt = pts[i]!.t - pts[i - 1]!.t;
    if (dt > 0) ks.push((pts[i]!.v - pts[i - 1]!.v) / dt);
  }
  if (ks.length < 8) return null;
  ks.sort((a, b) => a - b);
  const stretch = ks[ks.length >> 1]!;
  const beatCounts = timeline.bars.map((b) => b.beats.length).sort((a, b) => a - b);
  const beatsPerBar = beatCounts[beatCounts.length >> 1] ?? 0;
  if (beatsPerBar < 2) return null;
  if (map.tapMode === 'downbeat' && stretch < 0.6 && Math.abs(stretch * beatsPerBar - 1) < 0.25) return { likely: 'beat', stretch };
  if (map.tapMode === 'beat' && stretch > 1.6 && Math.abs(stretch / beatsPerBar - 1) < 0.25) return { likely: 'downbeat', stretch };
  return null;
}
