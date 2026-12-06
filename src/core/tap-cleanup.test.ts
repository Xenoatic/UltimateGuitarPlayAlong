import { describe, expect, it } from 'vitest';
import { cleanTaps } from './tap-cleanup';

/** Deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A song: `bars` bars of `barSec` tab seconds (optionally a tempo change), recorded with a
 * stretch that drifts slowly (a live band), starting `offsetSec` into the video.
 */
function song(opts: { bars: number; barSec?: number; changeAt?: number; barSec2?: number; drift?: number; offsetSec?: number }) {
  const { bars, barSec = 2, changeAt = Infinity, barSec2 = barSec, drift = 0.03, offsetSec = 7.3 } = opts;
  const slotT: number[] = [];
  let t = 0;
  for (let n = 0; n < bars; n++) {
    slotT.push(t);
    t += n + 1 < changeAt ? barSec : barSec2;
  }
  // True video time: integrate a stretch k(T) = 1.02 + drift·sin(T/40).
  const truth = slotT.map((T) => offsetSec + 1.02 * T - drift * 40 * (Math.cos(T / 40) - 1));
  return { slotT, truth };
}

const jitter = (values: number[], amp: number, seed: number): number[] => {
  const r = rng(seed);
  // Uniform ±amp (standard deviation amp/√3).
  return values.map((v) => v + (r() * 2 - 1) * amp);
};

const errorsMs = (anchors: { slot: number; vSec: number }[], truth: number[]): number[] =>
  anchors.map((a) => Math.abs(a.vSec - truth[a.slot]!) * 1000);

const rms = (xs: number[]): number => Math.sqrt(xs.reduce((s, x) => s + x * x, 0) / xs.length);

describe('cleanTaps', () => {
  it('smooths ±40 ms jitter to within 15 ms (RMS) and keeps every bar', () => {
    const { slotT, truth } = song({ bars: 100 });
    const taps = jitter(truth, 0.04, 1);
    const r = cleanTaps({ slotT, firstSlot: 0, taps });
    expect(r.anchors).toHaveLength(100);
    expect(r.dropped).toEqual([]);
    const err = errorsMs(r.anchors, truth);
    expect(rms(err)).toBeLessThan(15);
    expect(Math.max(...err)).toBeLessThan(35);
    // Jitter alone never looks like a missed or double tap.
    expect(r.anchors.filter((a) => a.flag === 'missed' || a.flag === 'double')).toEqual([]);
  });

  it('inserts a missed tap and flags it', () => {
    const { slotT, truth } = song({ bars: 40 });
    const taps = jitter(truth, 0.03, 2).filter((_, i) => i !== 17);
    const r = cleanTaps({ slotT, firstSlot: 0, taps });
    expect(r.anchors).toHaveLength(40);
    const a = r.anchors[17]!;
    expect(a).toMatchObject({ slot: 17, src: 'inserted', flag: 'missed', tapSec: null });
    expect(Math.abs(a.vSec - truth[17]!)).toBeLessThan(0.03);
    // The bars after it are still assigned correctly.
    expect(Math.abs(r.anchors[30]!.vSec - truth[30]!)).toBeLessThan(0.03);
  });

  it('handles two missed taps in a row', () => {
    const { slotT, truth } = song({ bars: 30 });
    const taps = jitter(truth, 0.03, 3).filter((_, i) => i !== 10 && i !== 11);
    const r = cleanTaps({ slotT, firstSlot: 0, taps });
    expect(r.anchors).toHaveLength(30);
    expect(r.anchors.filter((a) => a.flag === 'missed').map((a) => a.slot)).toEqual([10, 11]);
    expect(Math.abs(r.anchors[29]!.vSec - truth[29]!)).toBeLessThan(0.03);
  });

  it('drops a double tap (an extra tap 80 ms after a real one) and flags the bar', () => {
    const { slotT, truth } = song({ bars: 30 });
    const taps = jitter(truth, 0.03, 4);
    taps.splice(13, 0, taps[12]! + 0.08);
    const r = cleanTaps({ slotT, firstSlot: 0, taps });
    expect(r.anchors).toHaveLength(30);
    expect(r.dropped).toHaveLength(1);
    expect(r.dropped[0]).toBeCloseTo(taps[13]!, 9);
    expect(r.anchors[12]!.flag).toBe('double');
    expect(Math.abs(r.anchors[29]!.vSec - truth[29]!)).toBeLessThan(0.03);
  });

  it('keeps the right tap when the extra one comes first (an early nervous tap)', () => {
    const { slotT, truth } = song({ bars: 30 });
    const taps = jitter(truth, 0.02, 5);
    taps.splice(20, 0, taps[20]! - 0.12);
    const r = cleanTaps({ slotT, firstSlot: 0, taps });
    expect(r.dropped).toHaveLength(1);
    expect(r.dropped[0]).toBeCloseTo(taps[20]!, 9);
    expect(r.anchors[20]!.tapSec).toBeCloseTo(taps[21]!, 9);
  });

  it("doesn't flag a tempo or metre change in the tab (it works in stretch, not raw intervals)", () => {
    const { slotT, truth } = song({ bars: 40, barSec: 2, changeAt: 20, barSec2: 1.5 });
    const taps = jitter(truth, 0.02, 6);
    const r = cleanTaps({ slotT, firstSlot: 0, taps });
    expect(r.anchors.filter((a) => a.flag !== null)).toEqual([]);
  });

  it('starts at the chosen first bar and ignores taps past the end', () => {
    const { slotT, truth } = song({ bars: 20 });
    const taps = jitter(truth.slice(4), 0.02, 7);
    taps.push(taps[taps.length - 1]! + 2.04, taps[taps.length - 1]! + 4.08);
    const r = cleanTaps({ slotT, firstSlot: 4, taps });
    expect(r.anchors[0]!.slot).toBe(4);
    expect(r.anchors[r.anchors.length - 1]!.slot).toBe(19);
    expect(r.overflow).toBe(2);
  });

  it('never smooths across a section break, and keeps pinned anchors', () => {
    // The recording jumps 0.5 s at bar 10 (an edit in the video); a section break there.
    const { slotT, truth } = song({ bars: 20, drift: 0 });
    const shifted = truth.map((v, i) => (i >= 10 ? v + 0.5 : v));
    const taps = jitter(shifted, 0.01, 8);
    const pinned = new Map([[5, 99]]);
    const r = cleanTaps({ slotT, firstSlot: 0, taps, sectionBreaks: [10], pinned });
    expect(Math.abs(r.anchors[9]!.vSec - shifted[9]!)).toBeLessThan(0.02);
    expect(Math.abs(r.anchors[10]!.vSec - shifted[10]!)).toBeLessThan(0.02);
    expect(r.anchors[5]).toMatchObject({ vSec: 99, src: 'manual', pinned: true });
  });

  it('flags a single tap that is way off', () => {
    const { slotT, truth } = song({ bars: 30, drift: 0 });
    const taps = jitter(truth, 0.01, 9);
    taps[15]! += 0.15;
    const r = cleanTaps({ slotT, firstSlot: 0, taps });
    expect(r.anchors[15]!.flag).not.toBeNull();
    expect(Math.abs(r.anchors[15]!.vSec - truth[15]!)).toBeLessThan(0.06);
  });
});
