// The sync map (PRODUCT.md §11): anchors that tie performed bars (or beats) to video times, for
// one (UG tab, YouTube video) pair. Pure: storage happens elsewhere.
//
// Raw taps are always kept (FR-T4), so the cleanup can be re-run with pins, breaks or new
// parameters. `bar` is a performed bar index; `beat` is 0 in downbeat mode.

import { cleanTaps, type AnchorFlag, type AnchorSrc, type CleanupParams } from './tap-cleanup';
import type { Timeline } from './timeline';

export const SYNCMAP_SCHEMA = 'ugpa.syncmap/1';

export type TapMode = 'downbeat' | 'beat';

export interface RawTap {
  bar: number;
  beat: number;
  /** Video time of the tap, before the tap-latency correction. */
  vSec: number;
}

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

export interface SyncMapV1 {
  schema: typeof SYNCMAP_SCHEMA;
  ugTabId: string;
  ugTabUrl: string;
  /** The tab's structure when the map was made: a different one means UG's tab changed (FR-S2). */
  ugFingerprint: { performedBars: number; timelineHash: string };
  videoId: string;
  videoDurationSec: number | null;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
  tapMode: TapMode;
  firstTapBar: number;
  /** The video rate while recording (informational). */
  recordRate: number;
  offsets: { tapLatencyMs: number; avOffsetMs: number };
  /** Raw taps in the order made, with the slot each was first assigned to. */
  rawTaps: RawTap[];
  anchors: Anchor[];
  /** Performed bars where a new section starts (smoothing never crosses one). */
  sectionBreaks: number[];
  unsyncedBars: number[];
  notes: string;
  /** Absent means 'strong' (maps saved before the setting existed). */
  smoothing?: Smoothing;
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

export function fingerprint(timeline: Timeline): SyncMapV1['ugFingerprint'] {
  return { performedBars: timeline.bars.length, timelineHash: timelineHash(timeline) };
}

/** Does the map still fit the tab as UG has it now? */
export function fingerprintMatches(map: SyncMapV1, timeline: Timeline): boolean {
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
 * Runs the cleanup on the map's raw taps against the timeline, keeping pinned anchors and section
 * breaks. Raw taps are in tap order; the cleanup re-assigns them to slots from firstTapBar.
 */
export function recomputeAnchors(map: Pick<SyncMapV1, 'rawTaps' | 'anchors' | 'sectionBreaks' | 'tapMode' | 'firstTapBar' | 'offsets' | 'smoothing'>, timeline: Timeline, params?: Partial<CleanupParams>): Recompute {
  const slots = slotsFor(timeline, map.tapMode);
  const slotOf = (bar: number, beat: number): number => slots.findIndex((s) => s.bar === bar && s.beat === beat);
  const firstSlot = slotOf(map.firstTapBar, 0);
  const latency = map.offsets.tapLatencyMs / 1000;
  const pinned = new Map<number, number>();
  for (const a of map.anchors) {
    const i = slotOf(a.bar, a.beat);
    if (a.pinned && i >= 0) pinned.set(i, a.vSec);
  }
  const breakSlots = map.sectionBreaks.map((bar) => slotOf(bar, 0)).filter((i) => i >= 0);
  const r = cleanTaps({
    slotT: slots.map((s) => s.tSec),
    firstSlot: Math.max(0, firstSlot),
    taps: map.rawTaps.map((t) => t.vSec - latency),
    sectionBreaks: breakSlots,
    pinned,
    params: { fitHalfWidth: SMOOTHING_HALF_WIDTH[map.smoothing ?? 'strong'], ...params },
  });
  return {
    anchors: r.anchors.map((a) => ({ bar: slots[a.slot]!.bar, beat: slots[a.slot]!.beat, vSec: a.vSec, src: a.src, pinned: a.pinned, flag: a.flag, tapSec: a.tapSec })),
    dropped: r.dropped.length,
    overflow: r.overflow,
  };
}

/** Checks a stored or imported object; returns the map or a reason it can't be used. */
export function parseSyncMap(value: unknown): { ok: true; map: SyncMapV1 } | { ok: false; reason: string } {
  if (typeof value !== 'object' || value === null) return { ok: false, reason: 'not an object' };
  const m = value as Partial<SyncMapV1>;
  if (m.schema !== SYNCMAP_SCHEMA) return { ok: false, reason: `unknown schema ${String(m.schema)}` };
  if (typeof m.ugTabId !== 'string' || typeof m.videoId !== 'string') return { ok: false, reason: 'missing tab or video id' };
  if (!Array.isArray(m.rawTaps) || !Array.isArray(m.anchors)) return { ok: false, reason: 'missing taps or anchors' };
  const finite = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x);
  if (!m.anchors.every((a) => finite(a.bar) && finite(a.beat) && finite(a.vSec))) return { ok: false, reason: 'bad anchor' };
  if (!m.rawTaps.every((t) => finite(t.vSec))) return { ok: false, reason: 'bad raw tap' };
  return { ok: true, map: m as SyncMapV1 };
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
export function tapModeMismatch(map: Pick<SyncMapV1, 'anchors' | 'tapMode'>, timeline: Timeline): TapModeMismatch | null {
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
