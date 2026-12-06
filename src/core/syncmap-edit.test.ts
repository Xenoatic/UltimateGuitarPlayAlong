import { describe, expect, it } from 'vitest';
import { changeTapMode, EditHistory, fixBars, nudge, punchIn, recompute, setPinned, setSmoothing, setUnsynced, shiftAll, toggleSectionBreak, useTaps } from './syncmap-edit';
import { fingerprint, recomputeAnchors, SYNCMAP_SCHEMA, tapModeMismatch, type SyncMapV1 } from './syncmap';
import { buildTimeline } from './timeline';

// 20 bars of 2 s; the video has bar n at 10 + 2.1·n.
const timeline = buildTimeline({ barStarts: Array.from({ length: 20 }, (_, i) => i * 2), endSec: 40, tempoBpm: 120 });
const truth = (bar: number): number => 10 + 2.1 * bar;

function makeMap(): SyncMapV1 {
  const base: SyncMapV1 = {
    schema: SYNCMAP_SCHEMA,
    ugTabId: '1',
    ugTabUrl: '',
    ugFingerprint: fingerprint(timeline),
    videoId: 'abcdefghijk',
    videoDurationSec: null,
    isDefault: true,
    createdAt: '',
    updatedAt: '',
    tapMode: 'downbeat',
    firstTapBar: 0,
    recordRate: 1,
    offsets: { tapLatencyMs: 0, avOffsetMs: 0 },
    rawTaps: Array.from({ length: 20 }, (_, i) => ({ bar: i, beat: 0, vSec: truth(i) })),
    anchors: [],
    sectionBreaks: [],
    unsyncedBars: [],
    notes: '',
  };
  base.anchors = recomputeAnchors(base, timeline).anchors;
  return base;
}

const at = (m: SyncMapV1, bar: number) => m.anchors.find((a) => a.bar === bar && a.beat === 0)!;

describe('sync map edits', () => {
  it('nudges and pins an anchor without touching the input', () => {
    const m = makeMap();
    const n = nudge(m, [{ bar: 5, beat: 0 }], 0.05);
    expect(at(n, 5).vSec).toBeCloseTo(truth(5) + 0.05, 9);
    expect(at(n, 5)).toMatchObject({ pinned: true, src: 'manual' });
    expect(at(m, 5).vSec).toBeCloseTo(truth(5), 9);
    // A re-run keeps the pinned anchor.
    expect(at(recompute(n, timeline), 5).vSec).toBeCloseTo(truth(5) + 0.05, 9);
  });

  it('unpinning lets a re-run put the anchor back on the fit', () => {
    const n = setPinned(nudge(makeMap(), [{ bar: 5, beat: 0 }], 0.05), [{ bar: 5, beat: 0 }], false);
    expect(at(recompute(n, timeline), 5).vSec).toBeCloseTo(truth(5), 6);
  });

  it('shifts everything, raw taps included, so a re-run agrees', () => {
    const s = shiftAll(makeMap(), -0.25);
    expect(at(s, 0).vSec).toBeCloseTo(truth(0) - 0.25, 9);
    expect(at(recompute(s, timeline), 12).vSec).toBeCloseTo(truth(12) - 0.25, 6);
  });

  it('toggles section breaks and unsynced bars', () => {
    const b = toggleSectionBreak(toggleSectionBreak(makeMap(), 8), 3);
    expect(b.sectionBreaks).toEqual([3, 8]);
    expect(toggleSectionBreak(b, 8).sectionBreaks).toEqual([3]);
    const u = setUnsynced(makeMap(), [4, 2, 4], true);
    expect(u.unsyncedBars).toEqual([2, 4]);
    expect(setUnsynced(u, [2], false).unsyncedBars).toEqual([4]);
  });

  it('punches in a range: replaces those anchors, pinned, and keeps the rest', () => {
    const m = makeMap();
    // Bars 6–9 re-tapped 30 ms later than the original.
    const taps = [6, 7, 8, 9].map((b) => truth(b) + 0.03);
    const r = punchIn(m, timeline, 6, taps);
    expect(r.replaced).toBe(4);
    expect(at(r.map, 7)).toMatchObject({ pinned: true });
    expect(at(r.map, 7).vSec).toBeCloseTo(truth(7) + 0.03, 6);
    expect(at(r.map, 10).vSec).toBeCloseTo(truth(10), 6);
    expect(r.map.anchors).toHaveLength(20);
    // Survives a re-run of the cleanup.
    expect(at(recompute(r.map, timeline), 7).vSec).toBeCloseTo(truth(7) + 0.03, 6);
  });

  it('fixes selected bars from the good bars around them', () => {
    // Bars 6–8 badly tapped (+0.3 s, −0.2 s, +0.4 s); bar 15 too.
    let m = makeMap();
    m = nudge(m, [{ bar: 6, beat: 0 }], 0.3);
    m = nudge(m, [{ bar: 7, beat: 0 }], -0.2);
    m = nudge(m, [{ bar: 8, beat: 0 }], 0.4);
    m = nudge(m, [{ bar: 15, beat: 0 }], 0.25);
    const r = fixBars(m, timeline, [6, 7, 8, 15]);
    expect(r.fixed).toBe(4);
    for (const b of [6, 7, 8, 15]) {
      expect(at(r.map, b).vSec).toBeCloseTo(truth(b), 6);
      expect(at(r.map, b)).toMatchObject({ src: 'inserted', pinned: true, flag: null });
    }
    expect(at(r.map, 9).vSec).toBeCloseTo(truth(9), 9);
    // Pinned, so a re-run of the cleanup keeps the fix.
    expect(at(recompute(r.map, timeline), 7).vSec).toBeCloseTo(truth(7), 6);
  });

  it('fixes bars at the ends by extrapolating', () => {
    let m = makeMap();
    m = nudge(m, [{ bar: 0, beat: 0 }, { bar: 19, beat: 0 }], 0.3);
    const r = fixBars(m, timeline, [0, 19]);
    expect(at(r.map, 0).vSec).toBeCloseTo(truth(0), 6);
    expect(at(r.map, 19).vSec).toBeCloseTo(truth(19), 6);
  });

  it('puts selected anchors back on their own taps (pinned)', () => {
    // Bar 9 tapped 80 ms late: smoothing pulls its anchor towards the neighbours.
    const m0 = makeMap();
    m0.rawTaps[9]!.vSec += 0.08;
    const m = recompute(m0, timeline);
    expect(Math.abs(at(m, 9).vSec - (truth(9) + 0.08))).toBeGreaterThan(0.03);
    const r = useTaps(m, [{ bar: 9, beat: 0 }]);
    expect(r.moved).toBe(1);
    expect(at(r.map, 9)).toMatchObject({ pinned: true, src: 'manual', flag: null });
    expect(at(r.map, 9).vSec).toBeCloseTo(truth(9) + 0.08, 9);
    expect(at(recompute(r.map, timeline), 9).vSec).toBeCloseTo(truth(9) + 0.08, 9);
  });

  it('skips anchors with no tap (old maps or filled-in bars)', () => {
    const m = makeMap();
    delete m.anchors.find((a) => a.bar === 3)!.tapSec;
    expect(useTaps(m, [{ bar: 3, beat: 0 }])).toMatchObject({ moved: 0, noTap: 1 });
  });

  it('smoothing off puts every anchor on its tap; light smooths less than strong', () => {
    const m0 = makeMap();
    m0.rawTaps[9]!.vSec += 0.08;
    const off = setSmoothing(m0, timeline, 'off');
    expect(off.smoothing).toBe('off');
    expect(at(off, 9).vSec).toBeCloseTo(truth(9) + 0.08, 9);
    expect(at(off, 9).src).toBe('fit');
    const pull = (s: 'light' | 'strong'): number => Math.abs(at(setSmoothing(m0, timeline, s), 9).vSec - (truth(9) + 0.08));
    expect(pull('light')).toBeLessThan(pull('strong'));
    expect(pull('light')).toBeGreaterThan(0.005);
  });

  it('undoes and redoes', () => {
    const h = new EditHistory();
    const m0 = makeMap();
    h.record(m0);
    const m1 = nudge(m0, [{ bar: 1, beat: 0 }], 0.01);
    h.record(m1);
    const m2 = nudge(m1, [{ bar: 2, beat: 0 }], 0.01);
    const u1 = h.undo(m2)!;
    expect(at(u1, 2).vSec).toBeCloseTo(truth(2), 9);
    const u0 = h.undo(u1)!;
    expect(at(u0, 1).vSec).toBeCloseTo(truth(1), 9);
    expect(h.canUndo).toBe(false);
    const r1 = h.redo(u0)!;
    expect(at(r1, 1).vSec).toBeCloseTo(truth(1) + 0.01, 9);
    // A new edit clears the redo stack.
    h.record(r1);
    expect(h.canRedo).toBe(false);
  });
});

describe('tap mode mix-ups', () => {
  // Every beat tapped (4 per bar, 0.525 s apart) but saved as downbeats.
  function everyBeatAsDownbeats(): SyncMapV1 {
    const m = makeMap();
    m.rawTaps = Array.from({ length: 76 }, (_, i) => ({ bar: i, beat: 0, vSec: 10 + 0.525 * i }));
    m.anchors = recomputeAnchors(m, timeline).anchors;
    return m;
  }

  it('spots taps on every beat saved as downbeats, and not a correct map', () => {
    expect(tapModeMismatch(everyBeatAsDownbeats(), timeline)).toMatchObject({ likely: 'beat' });
    expect(tapModeMismatch(makeMap(), timeline)).toBeNull();
  });

  it('re-reads them as beats: bars land where the taps say', () => {
    const fixed = changeTapMode(everyBeatAsDownbeats(), timeline, 'beat');
    expect(fixed.tapMode).toBe('beat');
    expect(at(fixed, 5).vSec).toBeCloseTo(truth(5), 6);
    expect(fixed.anchors.find((a) => a.bar === 5 && a.beat === 2)!.vSec).toBeCloseTo(truth(5) + 1.05, 6);
    expect(tapModeMismatch(fixed, timeline)).toBeNull();
  });

  it('spots downbeats saved as every beat', () => {
    const m = makeMap();
    m.tapMode = 'beat';
    m.anchors = recomputeAnchors(m, timeline).anchors;
    expect(tapModeMismatch(m, timeline)).toMatchObject({ likely: 'downbeat' });
  });
});
