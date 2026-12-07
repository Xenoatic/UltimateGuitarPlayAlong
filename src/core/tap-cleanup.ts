// Tap cleanup (PRODUCT.md §6.2). Pure and deterministic.
//
// Works on "slots": the things tapped, in order (performed bars in downbeat mode, or beats in
// beat mode). Each slot has a tab time T (seconds at 100%). Taps are video times. The output is
// one anchor per slot from the first tapped slot to the last.
//
// 1. Assign taps to consecutive slots, using the stretch k = Δtap / ΔT against the local median:
//    an interval of about 2× (or more) means missed taps (interpolated anchors are inserted),
//    about 0.5× or less means a double tap (the tap further from the expected time is dropped).
// 2. Flag intervals whose stretch is more than 25% off the local median.
// 3. Smooth: per slot, a tricube-weighted linear fit of tap time against T over ±3 slots, never
//    across a section break. Pinned anchors keep their time.
// 4. Flag anchors whose tap is more than 60 ms from the fit.

export interface CleanupParams {
  /** Below this interval ratio (vs expected) the next tap is treated as a double tap. */
  doubleBelow: number;
  /** At or above this ratio, the gap holds missed taps. */
  missedFrom: number;
  /** Interval stretch deviation that gets a 'check' flag. */
  checkDeviation: number;
  /** Slots on each side used by the smoothing fit. */
  fitHalfWidth: number;
  /** Tap-to-fit distance that gets a 'residual' flag, in seconds. */
  residualFlagSec: number;
  /** Slots on each side for the local median stretch. */
  medianHalfWidth: number;
}

export const DEFAULT_CLEANUP: CleanupParams = {
  doubleBelow: 0.6,
  missedFrom: 1.6,
  checkDeviation: 0.25,
  fitHalfWidth: 3,
  residualFlagSec: 0.06,
  medianHalfWidth: 4,
};

export type AnchorSrc = 'fit' | 'manual' | 'interpolated' | 'inserted';
/** 'order': the anchor goes backwards in video time against its neighbours (playback skips it). */
export type AnchorFlag = 'missed' | 'double' | 'check' | 'residual' | 'order' | null;

export interface CleanAnchor {
  /** Index into the slot list. */
  slot: number;
  vSec: number;
  /** The tap assigned to this slot (after latency correction), or null if inserted. */
  tapSec: number | null;
  src: AnchorSrc;
  flag: AnchorFlag;
  pinned: boolean;
}

export interface CleanupInput {
  /** Tab time of every slot, ascending. */
  slotT: readonly number[];
  /** Slot of the first tap. */
  firstSlot: number;
  /** Tap video times, in the order tapped. */
  taps: readonly number[];
  /** Slots where a new section starts: smoothing never crosses them. */
  sectionBreaks?: readonly number[];
  /** Anchors that keep their time (slot → vSec). */
  pinned?: ReadonlyMap<number, number>;
  params?: Partial<CleanupParams>;
}

export interface CleanupResult {
  anchors: CleanAnchor[];
  /** Taps that were dropped as double taps (video times). */
  dropped: number[];
  /** Taps after the last slot, ignored. */
  overflow: number;
  /** Median stretch over the song (video seconds per tab second). */
  medianStretch: number;
}

const median = (values: number[]): number => {
  if (values.length === 0) return NaN;
  const v = [...values].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
};

interface Assigned {
  slot: number;
  tap: number;
}

/** Step 1: taps → slots, repairing missed and double taps. */
function assign(input: CleanupInput, p: CleanupParams): { assigned: Assigned[]; dropped: number[]; overflow: number; k0: number } {
  const { slotT, firstSlot } = input;
  const taps = [...input.taps].filter(Number.isFinite).sort((a, b) => a - b);
  const assigned: Assigned[] = [];
  const dropped: number[] = [];
  if (taps.length === 0 || firstSlot < 0 || firstSlot >= slotT.length) return { assigned, dropped, overflow: taps.length, k0: NaN };

  // A first guess of the stretch: median tap interval over median slot length near the start.
  const dTs = slotT.slice(firstSlot, firstSlot + Math.max(2, taps.length)).map((t, i, a) => (i ? t - a[i - 1]! : NaN)).filter((x) => x > 0);
  const dTaps = taps.map((t, i) => (i ? t - taps[i - 1]! : NaN)).filter((x) => x > 0);
  const k0 = median(dTaps) / median(dTs);
  const recent: number[] = [];
  const kNow = (): number => (recent.length >= 3 ? median(recent.slice(-8)) : Number.isFinite(k0) ? k0 : 1);
  const span = (from: number, to: number): number => slotT[to]! - slotT[from]!;

  let slot = firstSlot;
  assigned.push({ slot, tap: taps[0]! });
  let i = 1;
  let overflow = 0;
  while (i < taps.length) {
    const prev = assigned[assigned.length - 1]!;
    if (slot + 1 >= slotT.length) {
      overflow = taps.length - i;
      break;
    }
    const k = kNow();
    const d = taps[i]! - prev.tap;
    const expected = k * span(slot, slot + 1);
    const r = d / expected;
    if (r < p.doubleBelow) {
      // Double tap: two taps for one slot. Keep the one nearer where that slot was expected
      // (from the slot before it, or else back from the next tap); drop the other.
      let want: number | null = null;
      const before = assigned[assigned.length - 2];
      if (before) want = before.tap + k * span(before.slot, slot);
      else if (taps[i + 1] !== undefined) want = taps[i + 1]! - k * span(slot, slot + 1);
      if (want !== null && Math.abs(taps[i]! - want) < Math.abs(prev.tap - want)) {
        dropped.push(prev.tap);
        prev.tap = taps[i]!;
      } else {
        dropped.push(taps[i]!);
      }
      i++;
      continue;
    }
    let steps = 1;
    if (r >= p.missedFrom) {
      // How many slots does the gap span? The count whose expected length fits best.
      let best = 1;
      let bestErr = Infinity;
      for (let m = 1; slot + m < slotT.length && m <= 64; m++) {
        const err = Math.abs(Math.log(d / (k * span(slot, slot + m))));
        if (err < bestErr) {
          bestErr = err;
          best = m;
        }
        if (k * span(slot, slot + m) > d * 1.5) break;
      }
      steps = best;
    }
    slot += steps;
    if (steps === 1 && Math.abs(r - 1) <= p.checkDeviation) recent.push(d / span(slot - 1, slot));
    assigned.push({ slot, tap: taps[i]! });
    i++;
  }
  return { assigned, dropped, overflow, k0 };
}

/** Tricube-weighted linear fit of v against T, evaluated at t. Null with fewer than 2 points. */
function localFit(points: { T: number; v: number; w: number }[], t: number): number | null {
  let sw = 0;
  let sT = 0;
  let sv = 0;
  for (const q of points) {
    sw += q.w;
    sT += q.w * q.T;
    sv += q.w * q.v;
  }
  if (points.length < 2 || sw <= 0) return null;
  const mT = sT / sw;
  const mv = sv / sw;
  let sTT = 0;
  let sTv = 0;
  for (const q of points) {
    sTT += q.w * (q.T - mT) ** 2;
    sTv += q.w * (q.T - mT) * (q.v - mv);
  }
  const slope = sTT > 0 ? sTv / sTT : 0;
  return mv + slope * (t - mT);
}

export function cleanTaps(input: CleanupInput): CleanupResult {
  const p: CleanupParams = { ...DEFAULT_CLEANUP, ...input.params };
  const { slotT } = input;
  const pinned = input.pinned ?? new Map<number, number>();
  const breaks = [...(input.sectionBreaks ?? [])].sort((a, b) => a - b);
  const section = (slot: number): number => breaks.filter((b) => b <= slot).length;

  const { assigned, dropped, overflow } = assign(input, p);
  if (assigned.length === 0) return { anchors: [], dropped, overflow, medianStretch: NaN };

  const tapAt = new Map<number, number>(assigned.map((a) => [a.slot, a.tap]));
  const first = assigned[0]!.slot;
  const last = assigned[assigned.length - 1]!.slot;

  // Stretch per tapped interval (between consecutive assigned taps, per tab second).
  const stretches: { from: number; to: number; k: number }[] = [];
  for (let n = 1; n < assigned.length; n++) {
    const a = assigned[n - 1]!;
    const b = assigned[n]!;
    stretches.push({ from: a.slot, to: b.slot, k: (b.tap - a.tap) / (slotT[b.slot]! - slotT[a.slot]!) });
  }
  const medianStretch = median(stretches.map((s) => s.k));

  // Step 3: smoothing.
  // The tapped range of each section, so windows near its ends can slide inwards.
  const sectionRange = new Map<number, { lo: number; hi: number }>();
  for (const a of assigned) {
    const s = section(a.slot);
    const r = sectionRange.get(s);
    sectionRange.set(s, r ? { lo: Math.min(r.lo, a.slot), hi: Math.max(r.hi, a.slot) } : { lo: a.slot, hi: a.slot });
  }
  const fitAt = (slot: number): number | null => {
    const w = p.fitHalfWidth;
    const range = sectionRange.get(section(slot));
    if (!range) return null;
    // A window of 2w+1 slots, slid inwards at the section's ends (an edge fit from one side
    // is much noisier). The weights still centre on the slot itself.
    let lo = slot - w;
    let hi = slot + w;
    if (lo < range.lo) { hi += range.lo - lo; lo = range.lo; }
    if (hi > range.hi) { lo -= hi - range.hi; hi = range.hi; }
    lo = Math.max(lo, range.lo);
    const h = Math.max(slot - lo, hi - slot) + 1;
    const pts: { T: number; v: number; w: number }[] = [];
    for (let j = lo; j <= hi; j++) {
      const v = tapAt.get(j);
      if (v === undefined) continue;
      const u = Math.abs(j - slot) / h;
      pts.push({ T: slotT[j]!, v, w: (1 - u ** 3) ** 3 });
    }
    return localFit(pts, slotT[slot]!);
  };

  const anchors: CleanAnchor[] = [];
  for (let slot = first; slot <= last; slot++) {
    const tap = tapAt.get(slot) ?? null;
    const pin = pinned.get(slot);
    if (pin !== undefined) {
      anchors.push({ slot, vSec: pin, tapSec: tap, src: 'manual', flag: null, pinned: true });
      continue;
    }
    const fit = fitAt(slot);
    let vSec: number;
    let src: AnchorSrc;
    if (tap === null) {
      // Inserted: interpolate between the nearest anchors' taps (in T), or use the fit.
      const before = [...assigned].reverse().find((a) => a.slot < slot)!;
      const after = assigned.find((a) => a.slot > slot)!;
      const f = (slotT[slot]! - slotT[before.slot]!) / (slotT[after.slot]! - slotT[before.slot]!);
      vSec = fit ?? before.tap + f * (after.tap - before.tap);
      src = 'inserted';
    } else {
      // With smoothing off (half-width 0) the anchor is the tap itself.
      vSec = fit ?? tap;
      src = fit === null && p.fitHalfWidth > 0 ? 'interpolated' : 'fit';
    }
    anchors.push({ slot, vSec, tapSec: tap, src, flag: tap === null ? 'missed' : null, pinned: false });
  }

  // Flags: double taps next to their slot, stretch outliers, residuals.
  const bySlot = new Map(anchors.map((a) => [a.slot, a]));
  const setFlag = (slot: number, flag: AnchorFlag): void => {
    const a = bySlot.get(slot);
    if (a && a.flag === null && !a.pinned) a.flag = flag;
  };
  for (const d of dropped) {
    // The anchor whose tap is nearest the dropped tap.
    let best: CleanAnchor | null = null;
    for (const a of anchors) if (a.tapSec !== null && (!best || Math.abs(a.tapSec - d) < Math.abs(best.tapSec! - d))) best = a;
    if (best) setFlag(best.slot, 'double');
  }
  stretches.forEach((s, i) => {
    if (s.to - s.from !== 1) return;
    const around: number[] = [];
    for (let j = Math.max(0, i - p.medianHalfWidth); j <= Math.min(stretches.length - 1, i + p.medianHalfWidth); j++) {
      if (j !== i && stretches[j]!.to - stretches[j]!.from === 1) around.push(stretches[j]!.k);
    }
    const local = median(around);
    if (Number.isFinite(local) && Math.abs(s.k / local - 1) > p.checkDeviation) setFlag(s.to, 'check');
  });
  for (const a of anchors) {
    if (a.tapSec !== null && !a.pinned && Math.abs(a.tapSec - a.vSec) > p.residualFlagSec) setFlag(a.slot, 'residual');
  }
  return { anchors, dropped, overflow, medianStretch };
}
