import { describe, expect, it } from 'vitest';
import { addBar, breakProblems, resolveBreak, shiftFrom, changeTapMode, deleteBars, shiftBeatsFrom, barTempo, firstMapBar, moveBars, setTempo, EditHistory, startOver, fixBars, nudge, addTake, recompute, setPinned, setSmoothing, setUnsynced, shiftAll, toggleSectionBreak, useTaps } from './syncmap-edit';
import { fingerprint, increasingSubset, recomputeAnchors, SYNCMAP_SCHEMA, tapModeMismatch, type SyncMap } from './syncmap';
import { SyncCurve } from './sync-engine';
import { buildTimeline } from './timeline';

// 20 bars of 2 s; the video has bar n at 10 + 2.1·n.
const timeline = buildTimeline({ barStarts: Array.from({ length: 20 }, (_, i) => i * 2), endSec: 40, tempoBpm: 120 });
const truth = (bar: number): number => 10 + 2.1 * bar;

function makeMap(): SyncMap {
  const base: SyncMap = {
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
    offsets: { tapLatencyMs: 0, avOffsetMs: 0 },
    song: { speed: 'off', lyricsMs: 0, startSec: 0 },
    smoothing: 'strong',
    takes: [{ bar: 0, beat: 0, taps: Array.from({ length: 20 }, (_, i) => truth(i)) }],
    anchors: [],
    sectionBreaks: [],
    unsyncedBars: [],
    notes: '',
  };
  base.anchors = recomputeAnchors(base, timeline).anchors;
  return base;
}

const at = (m: SyncMap, bar: number) => m.anchors.find((a) => a.bar === bar && a.beat === 0)!;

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

  it('shifts a bar and everything after it, taps included, so a re-run agrees', () => {
    const s = shiftFrom(makeMap(), 8, 0.05);
    expect(at(s, 7).vSec).toBeCloseTo(truth(7), 9);
    expect(at(s, 8).vSec).toBeCloseTo(truth(8) + 0.05, 9);
    expect(at(s, 15).vSec).toBeCloseTo(truth(15) + 0.05, 9);
    const r = recompute(s, timeline);
    expect(at(r, 4).vSec).toBeCloseTo(truth(4), 3);
    expect(at(r, 14).vSec).toBeCloseTo(truth(14) + 0.05, 3);
    expect(shiftFrom(makeMap(), 99, 0.05).anchors).toEqual(makeMap().anchors);
  });

  it('marks a break as checked, so it is no longer a problem', () => {
    const m = { ...makeMap(), quietBars: [3, 4, 9] };
    expect([...breakProblems(m).keys()]).toEqual([5, 10]);
    const r = resolveBreak(m, 5);
    expect(r.quietBars).toEqual([9]);
    expect([...breakProblems(r).keys()]).toEqual([10]);
    expect(resolveBreak(r, 10).quietBars).toBeUndefined();
    expect(resolveBreak(r, 7)).toBe(r);
  });

  it('toggles section breaks and unsynced bars', () => {
    const b = toggleSectionBreak(toggleSectionBreak(makeMap(), 8), 3);
    expect(b.sectionBreaks).toEqual([3, 8]);
    expect(toggleSectionBreak(b, 8).sectionBreaks).toEqual([3]);
    const u = setUnsynced(makeMap(), [4, 2, 4], true);
    expect(u.unsyncedBars).toEqual([2, 4]);
    expect(setUnsynced(u, [2], false).unsyncedBars).toEqual([4]);
  });

  it('punches in a range: replaces those anchors, keeps the taps, and keeps the rest', () => {
    const m = makeMap();
    // Bars 6–9 re-tapped 30 ms later than the original.
    const taps = [6, 7, 8, 9].map((b) => truth(b) + 0.03);
    const r = addTake(m, timeline, 6, taps);
    expect(r.replaced).toBe(4);
    expect(r.map.takes.slice(1)).toEqual([{ bar: 6, beat: 0, taps }]);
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
    m0.takes[0]!.taps[9]! += 0.08;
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
    m0.takes[0]!.taps[9]! += 0.08;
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
  function everyBeatAsDownbeats(): SyncMap {
    const m = makeMap();
    m.takes = [{ bar: 0, beat: 0, taps: Array.from({ length: 76 }, (_, i) => 10 + 0.525 * i) }];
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

describe('takes (recordings and punch-ins) are kept as taps', () => {
  // Only bars 0–7 recorded; the rest punched in later.
  const shortMap = (): SyncMap => {
    const m = makeMap();
    m.takes = [{ bar: 0, beat: 0, taps: m.takes[0]!.taps.slice(0, 8) }];
    m.anchors = recomputeAnchors(m, timeline).anchors;
    return m;
  };
  const rest = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19].map(truth);

  it('a punch-in past the end of the recording survives smoothing changes and re-runs', () => {
    const r = addTake(shortMap(), timeline, 8, rest);
    expect(r.map.anchors).toHaveLength(20);
    for (const s of ['off', 'light', 'strong'] as const) {
      const m = setSmoothing(r.map, timeline, s);
      expect(m.anchors).toHaveLength(20);
      expect(at(m, 15).vSec).toBeCloseTo(truth(15), 6);
    }
    expect(recompute(toggleSectionBreak(r.map, 12), timeline).anchors).toHaveLength(20);
  });

  it('a later punch-in over an earlier one wins', () => {
    const a = addTake(shortMap(), timeline, 8, rest).map;
    const b = addTake(a, timeline, 10, [10, 11, 12, 13].map((n) => truth(n) + 0.05)).map;
    const m = setSmoothing(b, timeline, 'off');
    expect(at(m, 11).vSec).toBeCloseTo(truth(11) + 0.05, 6);
    expect(at(m, 15).vSec).toBeCloseTo(truth(15), 6);
  });

  it('skips taps made along with the lead-in, so the punch-in is not shifted a bar early', () => {
    // Two lead-in taps on bars 6 and 7, then bars 8–19.
    const r = addTake(shortMap(), timeline, 8, [truth(6), truth(7), ...rest]);
    expect(r.leadIn).toBe(2);
    expect(r.startBar).toBe(8);
    expect(at(r.map, 8).vSec).toBeCloseTo(truth(8), 6);
    expect(r.map.anchors.every((a) => a.flag !== 'order')).toBe(true);
  });

  it('puts a late first tap on the bar it was made on', () => {
    const r = addTake(shortMap(), timeline, 8, rest.slice(1));
    expect(r.startBar).toBe(9);
    expect(at(r.map, 9).vSec).toBeCloseTo(truth(9), 6);
  });

  it('keeps old-style pinned punch-in anchors outside the recording on a re-run', () => {
    const m = shortMap();
    m.anchors.push({ bar: 12, beat: 0, vSec: truth(12), src: 'fit', pinned: true, flag: null });
    expect(at(setSmoothing(m, timeline, 'light'), 12).vSec).toBeCloseTo(truth(12), 9);
  });

  it('a shift-all moves punch-in taps too', () => {
    const s = shiftAll(addTake(shortMap(), timeline, 8, rest).map, -0.25);
    expect(at(recompute(s, timeline), 15).vSec).toBeCloseTo(truth(15) - 0.25, 6);
  });
});

describe('anchors that go backwards', () => {
  it('finds the longest increasing run', () => {
    expect(increasingSubset([1, 2, 10, 3, 4, 5])).toEqual([true, true, false, true, true, true]);
    expect(increasingSubset([])).toEqual([]);
  });

  it('are flagged by the cleanup and skipped by playback', () => {
    const m = makeMap();
    const bad = setPinned(nudge(m, [{ bar: 9, beat: 0 }], -5), [{ bar: 9, beat: 0 }], true);
    const r = recompute(bad, timeline);
    expect(at(r, 9).flag).toBe('order');
    const curve = SyncCurve.fromMap(r, timeline)!;
    // Bar 9 starts at tab 18 s: the curve still runs straight through it.
    expect(curve.at(18).vSec).toBeCloseTo(truth(9), 6);
    for (let t = 0; t < 38; t += 0.25) expect(curve.at(t + 0.25).vSec).toBeGreaterThan(curve.at(t).vSec);
  });
});

describe('start over and first takes', () => {
  it('a first take on an empty map builds it; start over empties it', () => {
    const empty = startOver(makeMap());
    expect(empty.takes).toEqual([]);
    expect(empty.anchors).toEqual([]);
    const r = addTake(empty, timeline, 3, [3, 4, 5, 6, 7].map(truth));
    expect(r.startBar).toBe(3);
    expect(r.map.anchors.map((a) => a.bar)).toEqual([3, 4, 5, 6, 7]);
  });
});

describe('deleting bars', () => {
  const has = (m: SyncMap, bar: number): boolean => m.anchors.some((a) => a.bar === bar);

  it('takes bars out of the middle; the bars around keep their times, and a re-run keeps them out', () => {
    const r = deleteBars(makeMap(), timeline, [5, 6]);
    expect(r.deleted).toBe(2);
    expect(has(r.map, 5) || has(r.map, 6)).toBe(false);
    expect(at(r.map, 4).vSec).toBeCloseTo(truth(4), 6);
    expect(at(r.map, 7).vSec).toBeCloseTo(truth(7), 6);
    expect(r.map.takes.map((t) => [t.bar, t.taps.length])).toEqual([[0, 5], [7, 13]]);
    const again = setSmoothing(r.map, timeline, 'light');
    expect(has(again, 5) || has(again, 6)).toBe(false);
    // Playback goes straight from bar 4 to bar 7.
    const curve = SyncCurve.fromMap(again, timeline)!;
    expect(curve.at(12).vSec).toBeCloseTo(truth(6), 6);
  });

  it('removes a stray first tap: the map starts at the next bar', () => {
    const r = deleteBars(makeMap(), timeline, [0]);
    expect(has(r.map, 0)).toBe(false);
    expect(r.map.takes[0]!.bar).toBe(1);
    expect(at(r.map, 1).vSec).toBeCloseTo(truth(1), 6);
  });

  it('removes the bars from every take, punch-ins included', () => {
    const punched = addTake(makeMap(), timeline, 8, Array.from({ length: 5 }, (_, i) => truth(8 + i) + 0.01)).map;
    const r = deleteBars(punched, timeline, [9]);
    expect(has(r.map, 9)).toBe(false);
    expect(has(recompute(r.map, timeline), 9)).toBe(false);
    expect(at(r.map, 10).vSec).toBeCloseTo(truth(10) + 0.01, 6);
  });

  it('keeps a tap left on its own as a pinned anchor', () => {
    const r = deleteBars(makeMap(), timeline, [1]);
    expect(at(r.map, 0)).toMatchObject({ pinned: true });
    expect(at(r.map, 0).vSec).toBeCloseTo(truth(0), 6);
    expect(has(r.map, 1)).toBe(false);
  });
});

describe('moving the map to other bars', () => {
  it('renumbers the bars and keeps the video times (recorded from bar 1, the song starts at bar 6)', () => {
    const start = { ...makeMap(), takes: [{ bar: 0, beat: 0, taps: Array.from({ length: 8 }, (_, i) => truth(i)) }] };
    start.anchors = recomputeAnchors(start, timeline).anchors;
    const r = moveBars(start, timeline, 5);
    expect(r.dropped).toBe(0);
    expect(firstMapBar(r.map)).toBe(5);
    expect(r.map.anchors.some((a) => a.bar < 5)).toBe(false);
    expect(at(r.map, 5).vSec).toBeCloseTo(truth(0), 6);
    expect(at(r.map, 12).vSec).toBeCloseTo(truth(7), 6);
  });

  it('moves pins, breaks and unsynced bars too, and drops what falls off the tab', () => {
    let m = toggleSectionBreak(makeMap(), 4);
    m = setUnsynced(m, [6], true);
    m = nudge(m, [{ bar: 2, beat: 0 }], 0.05);
    const back = moveBars(m, timeline, -1);
    expect(back.map.sectionBreaks).toEqual([3]);
    expect(back.map.unsyncedBars).toEqual([5]);
    expect(back.map.anchors.find((a) => a.bar === 1)).toMatchObject({ pinned: true });
    const off = moveBars(m, timeline, -3);
    expect(off.dropped).toBe(3); // bars 1–3 fall off the start
    expect(firstMapBar(off.map)).toBe(0);
    expect(at(off.map, 0).vSec).toBeCloseTo(truth(3), 6);
  });
});

describe('setting a tempo by hand', () => {
  // makeMap: 2 s bars (4 beats at 120 bpm in the tab), the video plays them 2.1 s long (≈114.3 bpm).
  it("reads a bar's tempo in the video", () => {
    expect(barTempo(makeMap(), timeline, 3)).toBeCloseTo(240 / 2.1, 6);
  });

  it('lays selected bars out at the tempo, keeping the first one in place, and pins them', () => {
    const r = setTempo(makeMap(), timeline, 4, 5, 155);
    expect(r.direction).toBe('forward');
    expect(at(r.map, 4).vSec).toBeCloseTo(truth(4), 6);
    expect(at(r.map, 5).vSec).toBeCloseTo(truth(4) + (4 * 60) / 155, 6);
    expect(at(r.map, 5)).toMatchObject({ pinned: true, src: 'manual' });
    // A re-run of the cleanup keeps it.
    expect(at(recompute(r.map, timeline), 5).vSec).toBeCloseTo(truth(4) + (4 * 60) / 155, 6);
  });

  it('adds a bar before the first and after the last, at the tempo next to it', () => {
    const mid = deleteBars(makeMap(), timeline, [0, 1, 2, 17, 18, 19]).map; // bars 3–16
    const s = addBar(mid, timeline, 'start')!;
    expect(s.bar).toBe(2);
    expect(at(s.map, 2).vSec).toBeCloseTo(truth(2), 6);
    expect(at(s.map, 3).vSec).toBeCloseTo(truth(3), 6);
    const e = addBar(s.map, timeline, 'end')!;
    expect(e.bar).toBe(17);
    expect(at(e.map, 17).vSec).toBeCloseTo(truth(17), 6);
    expect(at(e.map, 16).vSec).toBeCloseTo(truth(16), 6);
    expect(addBar(makeMap(), timeline, 'start')).toBeNull(); // already at bar 1
  });

  it('runs an intro before the map backwards from where the map starts', () => {
    const late = deleteBars(makeMap(), timeline, [0, 1, 2]).map; // the map starts at bar 3
    const r = setTempo(late, timeline, 0, 2, 155);
    expect(r.direction).toBe('backward');
    expect(at(r.map, 3).vSec).toBeCloseTo(truth(3), 6);
    expect(at(r.map, 0).vSec).toBeCloseTo(truth(3) - (3 * 4 * 60) / 155, 6);
    expect(barTempo(r.map, timeline, 1)).toBeCloseTo(155, 6);
  });

  it('places every beat in every-beat maps', () => {
    const beatMap: SyncMap = { ...makeMap(), tapMode: 'beat', takes: [], anchors: [] };
    beatMap.anchors = [0, 1, 2].map((bar) => ({ bar, beat: 0, vSec: truth(bar), src: 'manual' as const, pinned: true, flag: null }));
    const r = setTempo(beatMap, timeline, 1, 1, 120);
    const beats = r.map.anchors.filter((a) => a.bar === 1).map((a) => a.vSec);
    expect(beats).toHaveLength(4);
    expect(beats[1]! - beats[0]!).toBeCloseTo(0.5, 6);
  });

  it('moves the bar lines from a bar on by one beat, later or earlier', () => {
    const beatMap: SyncMap = { ...makeMap(), tapMode: 'beat', smoothing: 'off' };
    beatMap.takes = [{ bar: 0, beat: 0, taps: Array.from({ length: 80 }, (_, i) => 10 + 0.525 * i) }];
    beatMap.anchors = recomputeAnchors(beatMap, timeline).anchors;
    const later = shiftBeatsFrom(beatMap, timeline, 10, 1);
    expect(later.changed).toBe(1);
    expect(at(later.map, 5).vSec).toBeCloseTo(truth(5), 3);
    expect(at(later.map, 10).vSec).toBeCloseTo(truth(10) + 0.525, 3);
    expect(at(later.map, 15).vSec).toBeCloseTo(truth(15) + 0.525, 3);
    const earlier = shiftBeatsFrom(beatMap, timeline, 10, -1);
    expect(at(earlier.map, 5).vSec).toBeCloseTo(truth(5), 3);
    expect(at(earlier.map, 10).vSec).toBeCloseTo(truth(10) - 0.525, 3);
    expect(at(earlier.map, 15).vSec).toBeCloseTo(truth(15) - 0.525, 3);
    // Back and forth gives the same bar lines again.
    const back = shiftBeatsFrom(later.map, timeline, 10, -1);
    expect(at(back.map, 15).vSec).toBeCloseTo(truth(15), 3);
  });
});
