// Editing a sync map (FR-E3, FR-E4, FR-T5). Pure: every operation returns a new map and never
// changes its input, so the editor can keep snapshots for undo and redo.
//
// Hand-made changes pin the anchors they touch, so re-running the cleanup keeps them.

import { cleanTaps, type CleanupParams } from './tap-cleanup';
import { recomputeAnchors, slotsFor, SMOOTHING_HALF_WIDTH, type Anchor, type Smoothing, type SyncMap, type Take, type TapMode } from './syncmap';
import type { Timeline } from './timeline';
import { SyncCurve } from './sync-engine';

export interface AnchorKey {
  bar: number;
  beat: number;
}

const same = (a: AnchorKey, b: AnchorKey): boolean => a.bar === b.bar && a.beat === b.beat;
const has = (keys: readonly AnchorKey[], a: AnchorKey): boolean => keys.some((k) => same(k, a));

const clone = (map: SyncMap): SyncMap => structuredClone(map);

/** Moves the given anchors by deltaSec and pins them. */
export function nudge(map: SyncMap, keys: readonly AnchorKey[], deltaSec: number): SyncMap {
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
 * Moves the whole map by deltaSec: every anchor and every tap, so a re-run of the cleanup
 * agrees (e.g. after tapping consistently on the wrong beat).
 */
export function shiftAll(map: SyncMap, deltaSec: number): SyncMap {
  const m = clone(map);
  for (const a of m.anchors) a.vSec += deltaSec;
  for (const take of m.takes) take.taps = take.taps.map((t) => t + deltaSec);
  return m;
}

/**
 * Moves bar `bar` and everything after it by deltaSec (for a map that is right up to a point and a
 * little off from there): those anchors, and the taps from halfway between the bar before and
 * `bar` on, so a re-run of the cleanup agrees. The bars before stay put.
 */
export function shiftFrom(map: SyncMap, bar: number, deltaSec: number): SyncMap {
  const m = clone(map);
  const first = m.anchors.filter((a) => a.bar >= bar).reduce<number | null>((t, a) => (t === null || a.vSec < t ? a.vSec : t), null);
  if (first === null) return map;
  const before = m.anchors.filter((a) => a.bar < bar && a.vSec < first).reduce((t, a) => Math.max(t, a.vSec), -Infinity);
  const from = Number.isFinite(before) ? (before + first) / 2 : -Infinity;
  for (const a of m.anchors) if (a.bar >= bar) a.vSec += deltaSec;
  for (const take of m.takes) take.taps = take.taps.map((t) => (t >= from ? t + deltaSec : t));
  m.anchors.sort((x, y) => x.vSec - y.vSec);
  return m;
}

/** Pins or unpins anchors. Unpinned anchors go back to the fit when the cleanup re-runs. */
export function setPinned(map: SyncMap, keys: readonly AnchorKey[], pinned: boolean): SyncMap {
  const m = clone(map);
  for (const a of m.anchors) if (has(keys, a)) a.pinned = pinned;
  return m;
}

/** Adds or removes a section break before `bar`. Re-run the cleanup afterwards. */
export function toggleSectionBreak(map: SyncMap, bar: number): SyncMap {
  const m = clone(map);
  m.sectionBreaks = m.sectionBreaks.includes(bar) ? m.sectionBreaks.filter((b) => b !== bar) : [...m.sectionBreaks, bar].sort((a, b) => a - b);
  return m;
}

/** Marks bars as unsynced (the video won't be steered there), or clears the mark. */
export function setUnsynced(map: SyncMap, bars: readonly number[], unsynced: boolean): SyncMap {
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
export function recompute(map: SyncMap, timeline: Timeline, params?: Partial<CleanupParams>): SyncMap {
  const m = clone(map);
  m.anchors = recomputeAnchors(m, timeline, params).anchors;
  return m;
}

export interface TakeResult {
  map: SyncMap;
  /** Anchors replaced or added. */
  replaced: number;
  dropped: number;
  /** Taps before the take's bar (tapping along with the lead-in), not used. */
  leadIn: number;
  /** The bar the first used tap landed on (0-based); differs from fromBar if it was tapped late. */
  startBar: number;
}

/** How far back (slots) the map may end for a take to be lined up with it. */
const ALIGN_REACH_SLOTS = 8;

/**
 * Where the map says each slot is in the video, extrapolated from the anchors just before
 * `fromSlot`; null when the map has nothing close enough before it.
 */
function predictBefore(map: SyncMap, slots: readonly { bar: number; beat: number; tSec: number }[], fromSlot: number): ((slot: number) => number) | null {
  const slotOf = new Map(slots.map((s, i) => [`${s.bar}:${s.beat}`, i]));
  const before = map.anchors
    .map((a) => ({ i: slotOf.get(`${a.bar}:${a.beat}`) ?? -1, v: a.vSec, flag: a.flag }))
    .filter((p) => p.i >= 0 && p.i < fromSlot && p.flag !== 'order')
    .sort((a, b) => a.i - b.i)
    .slice(-ALIGN_REACH_SLOTS);
  const last = before[before.length - 1];
  if (!last || before.length < 2 || fromSlot - last.i > ALIGN_REACH_SLOTS) return null;
  const first = before[0]!;
  const k = (last.v - first.v) / (slots[last.i]!.tSec - slots[first.i]!.tSec);
  if (!(k > 0)) return null;
  return (slot) => last.v + k * (slots[slot]!.tSec - slots[last.i]!.tSec);
}

/**
 * Adds a take (a first recording or a punch-in, FR-T5): taps recorded from `fromBar` replace the
 * anchors they cover. The taps are kept in the map, so every later re-run of the cleanup
 * (smoothing, breaks, latency) includes them; pins in the stretch they cover are cleared.
 * Taps are raw video times.
 *
 * When the map has anchors just before the bar, the taps are lined up with it: taps made during
 * the lead-in (before the bar) are dropped, and the first tap goes to the slot the map expects it
 * at, so a take can't be shifted by a bar.
 */
export function addTake(map: SyncMap, timeline: Timeline, fromBar: number, taps: readonly number[], rate?: number, params?: Partial<CleanupParams>): TakeResult {
  const slots = slotsFor(timeline, map.tapMode);
  const fromSlot = slots.findIndex((s) => s.bar === fromBar && s.beat === 0);
  const latency = map.offsets.tapLatencyMs / 1000;
  const none: TakeResult = { map, replaced: 0, dropped: 0, leadIn: 0, startBar: fromBar };
  if (fromSlot < 0 || taps.length < 2) return none;
  const sorted = [...taps].filter(Number.isFinite).sort((a, b) => a - b);

  let startSlot = fromSlot;
  let used = sorted;
  const predict = predictBefore(map, slots, fromSlot);
  if (predict) {
    // The slot each tap is nearest to, by the map's prediction.
    const nearest = (t: number): number => {
      let best = Math.max(0, fromSlot - ALIGN_REACH_SLOTS);
      for (let s = best + 1; s < slots.length; s++) {
        if (Math.abs(predict(s) - t) < Math.abs(predict(best) - t)) best = s;
        else if (predict(s) > t) break;
      }
      return best;
    };
    const firstUsed = sorted.findIndex((t) => nearest(t - latency) >= fromSlot);
    if (firstUsed < 0) return { ...none, leadIn: sorted.length };
    used = sorted.slice(firstUsed);
    startSlot = nearest(used[0]! - latency);
  }
  if (used.length < 2) return { ...none, leadIn: sorted.length - used.length };

  // Which slots this take covers: pins there are cleared (the re-tap wins).
  const covered = cleanTaps({ slotT: slots.map((s) => s.tSec), firstSlot: startSlot, taps: used.map((t) => t - latency), params: { fitHalfWidth: SMOOTHING_HALF_WIDTH[map.smoothing], ...params } });
  const coveredKeys = new Set(covered.anchors.map((a) => `${slots[a.slot]!.bar}:${slots[a.slot]!.beat}`));
  const m = clone(map);
  m.takes = [...m.takes, { bar: slots[startSlot]!.bar, beat: slots[startSlot]!.beat, taps: used, ...(rate !== undefined && rate !== 1 ? { rate } : {}) }];
  m.anchors = m.anchors.map((a) => (coveredKeys.has(`${a.bar}:${a.beat}`) ? { ...a, pinned: false } : a));
  m.anchors = recomputeAnchors(m, timeline, params).anchors;
  return { map: m, replaced: coveredKeys.size, dropped: covered.dropped.length, leadIn: sorted.length - used.length, startBar: slots[startSlot]!.bar };
}

/**
 * "Delete": takes bars out of the map. Their taps are removed from every take, and a take is split
 * around them so the taps after keep their bars. Pins there are dropped and the cleanup re-runs.
 * The deleted bars then play like any gap: between the synced bars around them, or extrapolated
 * past the ends (e.g. a stray tap in the silence before the song). A tap left on its own by a
 * split stays as a pinned anchor.
 */
export function deleteBars(map: SyncMap, timeline: Timeline, bars: readonly number[], params?: Partial<CleanupParams>): { map: SyncMap; deleted: number } {
  const del = new Set(bars);
  const slots = slotsFor(timeline, map.tapMode);
  const slotOf = (bar: number, beat: number): number => slots.findIndex((s) => s.bar === bar && s.beat === beat);
  const latency = map.offsets.tapLatencyMs / 1000;
  const breakSlots = map.sectionBreaks.map((bar) => slotOf(bar, 0)).filter((i) => i >= 0);
  const takes: Take[] = [];
  const lone: Anchor[] = [];
  for (const take of map.takes) {
    const s = slotOf(take.bar, take.beat) >= 0 ? slotOf(take.bar, take.beat) : slotOf(take.bar, 0);
    if (s < 0) {
      takes.push(take);
      continue;
    }
    // Which slot each tap went to, as the cleanup assigns them.
    const r = cleanTaps({
      slotT: slots.map((x) => x.tSec),
      firstSlot: s,
      taps: take.taps.map((t) => t - latency),
      sectionBreaks: breakSlots,
      params: { fitHalfWidth: SMOOTHING_HALF_WIDTH[map.smoothing], ...params },
    });
    const slotByTap = new Map<number, number>();
    for (const a of r.anchors) if (a.tapSec !== null) slotByTap.set(a.tapSec, a.slot);
    let seg: number[] = [];
    let start: AnchorKey | null = { bar: take.bar, beat: take.beat };
    const flush = (): void => {
      if (start && seg.length >= 2) takes.push({ bar: start.bar, beat: start.beat, taps: seg, ...(take.rate !== undefined ? { rate: take.rate } : {}) });
      else if (start && seg.length === 1) lone.push({ bar: start.bar, beat: start.beat, vSec: seg[0]! - latency, src: 'manual', pinned: true, flag: null, tapSec: seg[0]! - latency });
      seg = [];
      start = null;
    };
    for (const t of take.taps) {
      const slot = slotByTap.get(t - latency);
      if (slot !== undefined && del.has(slots[slot]!.bar)) {
        flush();
        continue;
      }
      if (!start) {
        if (slot === undefined) continue; // a dropped double tap right after a deleted bar
        start = { bar: slots[slot]!.bar, beat: slots[slot]!.beat };
      }
      seg.push(t);
    }
    flush();
  }
  const before = map.anchors.filter((a) => del.has(a.bar)).length;
  const m = clone(map);
  m.takes = takes;
  m.anchors = [...m.anchors.filter((a) => !del.has(a.bar)), ...lone];
  m.anchors = recomputeAnchors(m, timeline, params).anchors;
  const after = m.anchors.filter((a) => del.has(a.bar)).length;
  return { map: m, deleted: before - after };
}

/**
 * The bars to check besides the cleanup's flags: the first bar after each break Auto-map found
 * (quietBars), with what to check there.
 */
export function breakProblems(map: SyncMap): Map<number, string> {
  const out = new Map<number, string>();
  const q = [...new Set(map.quietBars ?? [])].sort((a, b) => a - b);
  for (let i = 0; i < q.length; i++) {
    let j = i;
    while (j + 1 < q.length && q[j + 1] === q[j]! + 1) j++;
    const span = i === j ? `bar ${q[i]! + 1}` : `bars ${q[i]! + 1}–${q[j]! + 1}`;
    out.set(q[j]! + 1, `after a break (no beats heard in ${span}): check that beat 1 is right here`);
    i = j;
  }
  return out;
}

/**
 * Marks the break before `bar` as checked (beat 1 is right there): drops the quiet bars just before
 * it, so it no longer shows as a problem. The section break stays (smoothing still doesn't cross it).
 */
export function resolveBreak(map: SyncMap, bar: number): SyncMap {
  const q = new Set(map.quietBars ?? []);
  if (!q.has(bar - 1)) return map;
  for (let b = bar - 1; q.has(b); b--) q.delete(b);
  const next: SyncMap = { ...map, quietBars: [...q].sort((a, b) => a - b) };
  if (!q.size) delete next.quietBars;
  return next;
}

/**
 * Moves the bar lines from `bar` on by one tap slot in the video (one beat in every-beat maps, one
 * bar in beat-1-only maps): `dir` +1 = later, −1 = earlier. For a map that slipped a beat (e.g.
 * Auto-map after a break). The taps stay where they are in the video; from `bar` on, each slot
 * takes the next (or previous) tap. A take running through `bar` is split there; takes after it
 * move with it. Returns how many takes changed.
 */
export function shiftBeatsFrom(map: SyncMap, timeline: Timeline, bar: number, dir: 1 | -1): { map: SyncMap; changed: number } {
  const slots = slotsFor(timeline, map.tapMode);
  const slotOf = (b: number, beat: number): number => slots.findIndex((x) => x.bar === b && x.beat === beat);
  const target = slotOf(bar, 0);
  if (target < 0) return { map, changed: 0 };
  const at = (slot: number): { bar: number; beat: number } | null => (slots[slot] ? { bar: slots[slot]!.bar, beat: slots[slot]!.beat } : null);
  const takes: Take[] = [];
  let changed = 0;
  for (const take of map.takes) {
    const s0 = slotOf(take.bar, take.beat);
    const rate = take.rate !== undefined ? { rate: take.rate } : {};
    if (s0 < 0 || s0 + take.taps.length <= target) {
      takes.push(take); // ends before the bar
      continue;
    }
    changed++;
    if (s0 >= target) {
      // Starts at or after the bar: the whole take moves one slot.
      const start = at(s0 - dir);
      if (start) takes.push({ ...take, ...start });
      continue;
    }
    // Runs through the bar: split it. Later: the tap on the bar is dropped, so the bar gets the
    // next one. Earlier: the bar gets the tap before it (the slot before the bar is left to the curve).
    const i = target - s0;
    const before = take.taps.slice(0, Math.min(i, i + dir));
    const after = take.taps.slice(i + dir);
    if (before.length >= 2) takes.push({ bar: take.bar, beat: take.beat, taps: before, ...rate });
    if (after.length >= 2) takes.push({ bar, beat: 0, taps: after, ...rate });
  }
  if (!changed) return { map, changed: 0 };
  const m = clone(map);
  m.takes = takes;
  // Pinned lines from the bar on are dropped: they belonged to the old beat.
  m.anchors = m.anchors.filter((x) => x.bar < bar);
  m.anchors = recomputeAnchors(m, timeline).anchors;
  return { map: m, changed };
}

/** A bar's tempo in the video, in its own beats per minute (null if the map doesn't cover it). */
export function barTempo(map: SyncMap, timeline: Timeline, bar: number): number | null {
  const b = timeline.bars[bar];
  const a = map.anchors.find((x) => x.bar === bar && x.beat === 0 && x.flag !== 'order');
  const next = map.anchors.find((x) => x.bar === bar + 1 && x.beat === 0 && x.flag !== 'order');
  if (!b || !a || !next || next.vSec <= a.vSec || b.beats.length < 1) return null;
  return (60 * b.beats.length) / (next.vSec - a.vSec);
}

export interface TempoResult {
  map: SyncMap;
  /** Anchors set. */
  set: number;
  /** 'forward': the first selected bar kept its place; 'backward': the bar after the selection did (an intro before the map). */
  direction: 'forward' | 'backward' | null;
}

/**
 * "Set tempo": lays the bars from..to (0-based, inclusive) out at `bpm` (beats per minute in the
 * bars' own beats). The anchors are pinned, so a re-run of the cleanup keeps them.
 *
 * The selection is placed against the map: when the map has bars before it, the first selected
 * bar keeps its place and the bars run forward from there. Otherwise (an intro before the map) the
 * bar after the selection keeps its place and the selection runs backward from it.
 */
export function setTempo(map: SyncMap, timeline: Timeline, from: number, to: number, bpm: number): TempoResult {
  const none: TempoResult = { map, set: 0, direction: null };
  const bars = timeline.bars.slice(Math.max(0, from), Math.min(timeline.bars.length, to + 1));
  if (!bars.length || !(bpm > 0)) return none;
  const curve = SyncCurve.fromMap(map, timeline);
  const usable = map.anchors.filter((a) => a.flag !== 'order');
  const first = bars[0]!;
  const last = bars[bars.length - 1]!;
  // Video seconds per tab second in each bar: one of its beats takes 60/bpm seconds.
  const k = (b: (typeof bars)[number]): number => 60 / bpm / (b.durSec / Math.max(1, b.beats.length));
  const length = bars.reduce((sum, b) => sum + k(b) * b.durSec, 0);

  const hasBefore = usable.some((a) => a.bar < first.index);
  const ownStart = usable.find((a) => a.bar === first.index && a.beat === 0);
  let vStart: number | null = null;
  let direction: TempoResult['direction'] = null;
  if (hasBefore || !curve) {
    vStart = ownStart?.vSec ?? curve?.at(first.startSec).vSec ?? null;
    direction = 'forward';
  } else {
    const endT = last.startSec + last.durSec;
    const after = usable.find((a) => a.bar === last.index + 1 && a.beat === 0);
    vStart = (after?.vSec ?? curve.at(endT).vSec) - length;
    direction = 'backward';
  }
  if (vStart === null) return none;

  const placed = new Map<string, number>();
  let v = vStart;
  for (const b of bars) {
    const kb = k(b);
    const beats = map.tapMode === 'beat' ? b.beats : [b.startSec];
    beats.forEach((t, beat) => placed.set(`${b.index}:${beat}`, v + kb * (t - b.startSec)));
    v += kb * b.durSec;
  }
  const m = clone(map);
  const keep = m.anchors.filter((a) => !placed.has(`${a.bar}:${a.beat}`));
  const add: Anchor[] = [...placed].map(([key, vSec]) => {
    const [bar, beat] = key.split(':').map(Number) as [number, number];
    return { bar, beat, vSec, src: 'manual', pinned: true, flag: null, tapSec: null };
  });
  m.anchors = [...keep, ...add];
  m.anchors = recomputeAnchors(m, timeline).anchors;
  return { map: m, set: add.length, direction };
}

/**
 * Adds one bar to the map, before its first bar or after its last, at the tempo of the bar next
 * to it (pinned, like Set tempo). Null when the tab has no bar there or the tempo is unknown.
 */
export function addBar(map: SyncMap, timeline: Timeline, side: 'start' | 'end'): { map: SyncMap; bar: number; bpm: number } | null {
  const bars = map.anchors.filter((a) => a.beat === 0 && a.flag !== 'order').map((a) => a.bar);
  if (bars.length < 2) return null;
  const first = Math.min(...bars);
  const last = Math.max(...bars);
  const bar = side === 'start' ? first - 1 : last + 1;
  if (bar < 0 || bar >= timeline.bars.length) return null;
  const bpm = barTempo(map, timeline, side === 'start' ? first : last - 1);
  if (bpm === null) return null;
  const r = setTempo(map, timeline, bar, bar, bpm);
  return r.set ? { map: r.map, bar, bpm } : null;
}

/** The first bar the map syncs (0-based), or null if it has none. */
export function firstMapBar(map: SyncMap): number | null {
  const bars = [...map.takes.map((t) => t.bar), ...map.anchors.filter((a) => a.pinned).map((a) => a.bar)];
  return bars.length ? Math.min(...bars) : null;
}

/**
 * "Move map": the taps stay where they are in the video, but every bar number moves by `delta`
 * (e.g. recorded from bar 1 when the song really starts at bar 6: delta = 5). Takes, pins,
 * section breaks and unsynced bars all move; bars moved before bar 1 are cut (`dropped` counts
 * what was cut). Taps moved past the tab's end are ignored by the cleanup. The cleanup
 * then re-runs against the tab's bars at their new place.
 */
export function moveBars(map: SyncMap, timeline: Timeline, delta: number, params?: Partial<CleanupParams>): { map: SyncMap; dropped: number } {
  const n = timeline.bars.length;
  const ok = (bar: number): boolean => bar >= 0 && bar < n;
  // Moving earlier: the bars that would land before bar 1 are cut first (their taps only).
  const cut = delta < 0 ? deleteBars(map, timeline, Array.from({ length: -delta }, (_, i) => i), params) : { map, deleted: 0 };
  const m = clone(cut.map);
  const takes = m.takes.map((t) => ({ ...t, bar: t.bar + delta }));
  const pins = m.anchors.filter((a) => a.pinned).map((a) => ({ ...a, bar: a.bar + delta }));
  const dropped = cut.deleted + takes.filter((t) => !ok(t.bar)).length + pins.filter((a) => !ok(a.bar)).length;
  m.takes = takes.filter((t) => ok(t.bar));
  m.anchors = pins.filter((a) => ok(a.bar));
  m.sectionBreaks = m.sectionBreaks.map((b) => b + delta).filter(ok);
  m.unsyncedBars = m.unsyncedBars.map((b) => b + delta).filter(ok);
  if (m.quietBars) m.quietBars = m.quietBars.map((b) => b + delta).filter(ok);
  m.anchors = recomputeAnchors(m, timeline, params).anchors;
  return { map: m, dropped };
}

/** Clears every take and anchor (and breaks and unsynced bars): the map starts over. Undoable like any edit. */
export function startOver(map: SyncMap): SyncMap {
  const m = clone(map);
  m.takes = [];
  m.anchors = [];
  m.sectionBreaks = [];
  m.unsyncedBars = [];
  delete m.quietBars;
  return m;
}

/**
 * "Fix selection": rebuilds the anchors of the given bars from the good anchors around them,
 * spaced by the tab's own timing (the same idea as filling in a missed tap). Each run of
 * consecutive selected bars is interpolated between the nearest unselected anchor before and
 * after it; at the ends of the map it extrapolates with the stretch of the nearest few bars.
 * Rebuilt anchors are pinned (a re-run of the cleanup keeps them) and marked 'inserted'.
 */
export function fixBars(map: SyncMap, timeline: Timeline, bars: readonly number[]): { map: SyncMap; fixed: number } {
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
export function useTaps(map: SyncMap, keys: readonly AnchorKey[]): { map: SyncMap; moved: number; noTap: number } {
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
export function setSmoothing(map: SyncMap, timeline: Timeline, smoothing: Smoothing): SyncMap {
  const m = clone(map);
  m.smoothing = smoothing;
  m.anchors = recomputeAnchors(m, timeline).anchors;
  return m;
}

/**
 * Re-reads the taps in the other mode (e.g. taps made on every beat while "Downbeats" was
 * chosen). Each take starts from beat 1 of its bar. Pins are dropped: they were placed for the
 * old reading.
 */
export function changeTapMode(map: SyncMap, timeline: Timeline, mode: TapMode): SyncMap {
  const m = clone(map);
  m.tapMode = mode;
  m.takes = m.takes.map((t) => ({ ...t, beat: 0 }));
  m.anchors = [];
  m.anchors = recomputeAnchors(m, timeline).anchors;
  return m;
}

/** Snapshots for undo and redo (FR-E4). */
export class EditHistory {
  private past: SyncMap[] = [];
  private future: SyncMap[] = [];

  constructor(private readonly limit = 100) {}

  /** Call with the map as it was before an edit. */
  record(before: SyncMap): void {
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

  undo(current: SyncMap): SyncMap | null {
    const prev = this.past.pop();
    if (!prev) return null;
    this.future.push(clone(current));
    return prev;
  }

  redo(current: SyncMap): SyncMap | null {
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
