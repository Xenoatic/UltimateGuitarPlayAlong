// Editing a sync map (FR-E3, FR-E4, FR-T5). Pure: every operation returns a new map and never
// changes its input, so the editor can keep snapshots for undo and redo.
//
// Hand-made changes pin the anchors they touch, so re-running the cleanup keeps them.

import { cleanTaps, type CleanupParams } from './tap-cleanup';
import { recomputeAnchors, slotsFor, SMOOTHING_HALF_WIDTH, type Anchor, type Smoothing, type SyncMapV1, type TapMode } from './syncmap';
import type { Timeline } from './timeline';

export interface AnchorKey {
  bar: number;
  beat: number;
}

const same = (a: AnchorKey, b: AnchorKey): boolean => a.bar === b.bar && a.beat === b.beat;
const has = (keys: readonly AnchorKey[], a: AnchorKey): boolean => keys.some((k) => same(k, a));

const clone = (map: SyncMapV1): SyncMapV1 => structuredClone(map);

/** Moves the given anchors by deltaSec and pins them. */
export function nudge(map: SyncMapV1, keys: readonly AnchorKey[], deltaSec: number): SyncMapV1 {
  const m = clone(map);
  for (const a of m.anchors) {
    if (!has(keys, a)) continue;
    a.vSec += deltaSec;
    a.pinned = true;
    a.src = 'manual';
    a.flag = null;
  }
  m.anchors.sort((x, y) => x.vSec - y.vSec);
  return m;
}

/**
 * Moves the whole map by deltaSec: every anchor and every raw tap, so a re-run of the cleanup
 * agrees (e.g. after tapping consistently on the wrong beat).
 */
export function shiftAll(map: SyncMapV1, deltaSec: number): SyncMapV1 {
  const m = clone(map);
  for (const a of m.anchors) a.vSec += deltaSec;
  for (const t of m.rawTaps) t.vSec += deltaSec;
  return m;
}

/** Pins or unpins anchors. Unpinned anchors go back to the fit when the cleanup re-runs. */
export function setPinned(map: SyncMapV1, keys: readonly AnchorKey[], pinned: boolean): SyncMapV1 {
  const m = clone(map);
  for (const a of m.anchors) if (has(keys, a)) a.pinned = pinned;
  return m;
}

/** Adds or removes a section break before `bar`. Re-run the cleanup afterwards. */
export function toggleSectionBreak(map: SyncMapV1, bar: number): SyncMapV1 {
  const m = clone(map);
  m.sectionBreaks = m.sectionBreaks.includes(bar) ? m.sectionBreaks.filter((b) => b !== bar) : [...m.sectionBreaks, bar].sort((a, b) => a - b);
  return m;
}

/** Marks bars as unsynced (the video won't be steered there), or clears the mark. */
export function setUnsynced(map: SyncMapV1, bars: readonly number[], unsynced: boolean): SyncMapV1 {
  const m = clone(map);
  const set = new Set(m.unsyncedBars);
  for (const b of bars) {
    if (unsynced) set.add(b);
    else set.delete(b);
  }
  m.unsyncedBars = [...set].sort((a, b) => a - b);
  return m;
}

/** Re-runs the cleanup on the raw taps, keeping pins and section breaks. */
export function recompute(map: SyncMapV1, timeline: Timeline, params?: Partial<CleanupParams>): SyncMapV1 {
  const m = clone(map);
  m.anchors = recomputeAnchors(m, timeline, params).anchors;
  return m;
}

export interface PunchResult {
  map: SyncMapV1;
  /** Anchors replaced or added. */
  replaced: number;
  dropped: number;
}

/**
 * Punch-in (FR-T5): taps re-recorded from `fromBar` replace the anchors they cover. The new
 * anchors are cleaned like a recording and pinned, so a later re-run keeps them. Taps are raw
 * video times; the map's tap latency is applied.
 */
export function punchIn(map: SyncMapV1, timeline: Timeline, fromBar: number, taps: readonly number[], params?: Partial<CleanupParams>): PunchResult {
  const slots = slotsFor(timeline, map.tapMode);
  const firstSlot = slots.findIndex((s) => s.bar === fromBar && s.beat === 0);
  const latency = map.offsets.tapLatencyMs / 1000;
  if (firstSlot < 0 || taps.length < 2) return { map, replaced: 0, dropped: 0 };
  const r = cleanTaps({ slotT: slots.map((s) => s.tSec), firstSlot, taps: taps.map((t) => t - latency), params: { fitHalfWidth: SMOOTHING_HALF_WIDTH[map.smoothing ?? 'strong'], ...params } });
  const fresh: Anchor[] = r.anchors.map((a) => ({
    bar: slots[a.slot]!.bar,
    beat: slots[a.slot]!.beat,
    vSec: a.vSec,
    src: a.src,
    pinned: true,
    flag: a.flag,
    tapSec: a.tapSec,
  }));
  const m = clone(map);
  const covered = (a: AnchorKey): boolean => fresh.some((f) => same(f, a));
  m.anchors = [...m.anchors.filter((a) => !covered(a)), ...fresh].sort((x, y) => x.vSec - y.vSec);
  return { map: m, replaced: fresh.length, dropped: r.dropped.length };
}

/**
 * "Fix selection": rebuilds the anchors of the given bars from the good anchors around them,
 * spaced by the tab's own timing (the same idea as filling in a missed tap). Each run of
 * consecutive selected bars is interpolated between the nearest unselected anchor before and
 * after it; at the ends of the map it extrapolates with the stretch of the nearest few bars.
 * Rebuilt anchors are pinned (a re-run of the cleanup keeps them) and marked 'inserted'.
 */
export function fixBars(map: SyncMapV1, timeline: Timeline, bars: readonly number[]): { map: SyncMapV1; fixed: number } {
  const slots = slotsFor(timeline, map.tapMode);
  const tOf = new Map(slots.map((s) => [`${s.bar}:${s.beat}`, s.tSec]));
  const T = (a: AnchorKey): number | undefined => tOf.get(`${a.bar}:${a.beat}`);
  const selected = new Set(bars);
  const m = clone(map);
  const sorted = [...m.anchors].filter((a) => T(a) !== undefined).sort((a, b) => T(a)! - T(b)!);
  const good = sorted.filter((a) => !selected.has(a.bar));
  if (good.length < 2) return { map, fixed: 0 };
  let fixed = 0;
  for (const a of sorted) {
    if (!selected.has(a.bar)) continue;
    const t = T(a)!;
    let before: Anchor | undefined;
    let after: Anchor | undefined;
    for (const g of good) {
      if (T(g)! < t) before = g;
      else if (!after) after = g;
    }
    let v: number;
    if (before && after) {
      v = before.vSec + ((t - T(before)!) * (after.vSec - before.vSec)) / (T(after)! - T(before)!);
    } else {
      // At an end: extrapolate with the stretch over the nearest 4 good anchors.
      const near = before ? good.filter((g) => T(g)! < t).slice(-4) : good.filter((g) => T(g)! > t).slice(0, 4);
      const p = near[0]!;
      const q = near[near.length - 1]!;
      const k = near.length >= 2 ? (q.vSec - p.vSec) / (T(q)! - T(p)!) : 1;
      const ref = before ?? after!;
      v = ref.vSec + (t - T(ref)!) * k;
    }
    a.vSec = v;
    a.src = 'inserted';
    a.pinned = true;
    a.flag = null;
    fixed++;
  }
  m.anchors.sort((x, y) => x.vSec - y.vSec);
  return { map: m, fixed };
}

/**
 * "Use my taps": puts the given anchors exactly on their own taps and pins them. Anchors without
 * a tap (filled in) are left alone. Maps saved before anchors kept their tap need a recompute first.
 */
export function useTaps(map: SyncMapV1, keys: readonly AnchorKey[]): { map: SyncMapV1; moved: number; noTap: number } {
  const m = clone(map);
  let moved = 0;
  let noTap = 0;
  for (const a of m.anchors) {
    if (!has(keys, a)) continue;
    if (typeof a.tapSec !== 'number') {
      noTap++;
      continue;
    }
    a.vSec = a.tapSec;
    a.src = 'manual';
    a.pinned = true;
    a.flag = null;
    moved++;
  }
  m.anchors.sort((x, y) => x.vSec - y.vSec);
  return { map: m, moved, noTap };
}

/** Changes the smoothing and re-runs the cleanup (pins stay). */
export function setSmoothing(map: SyncMapV1, timeline: Timeline, smoothing: Smoothing): SyncMapV1 {
  const m = clone(map);
  m.smoothing = smoothing;
  m.anchors = recomputeAnchors(m, timeline).anchors;
  return m;
}

/**
 * Re-reads the raw taps in the other mode (e.g. taps made on every beat while "Downbeats" was
 * chosen). Starts from beat 1 of the first tapped bar. Pins and punch-ins are dropped: they were
 * placed for the old reading.
 */
export function changeTapMode(map: SyncMapV1, timeline: Timeline, mode: TapMode): SyncMapV1 {
  const m = clone(map);
  m.tapMode = mode;
  m.anchors = [];
  m.anchors = recomputeAnchors(m, timeline).anchors;
  return m;
}

/** Snapshots for undo and redo (FR-E4). */
export class EditHistory {
  private past: SyncMapV1[] = [];
  private future: SyncMapV1[] = [];

  constructor(private readonly limit = 100) {}

  /** Call with the map as it was before an edit. */
  record(before: SyncMapV1): void {
    this.past.push(clone(before));
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  undo(current: SyncMapV1): SyncMapV1 | null {
    const prev = this.past.pop();
    if (!prev) return null;
    this.future.push(clone(current));
    return prev;
  }

  redo(current: SyncMapV1): SyncMapV1 | null {
    const next = this.future.pop();
    if (!next) return null;
    this.past.push(clone(current));
    return next;
  }

  clear(): void {
    this.past = [];
    this.future = [];
  }
}
