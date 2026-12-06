import { describe, expect, it } from 'vitest';
import { beatsInRange, buildTimeline, locate } from './timeline';

// 4/4 at 115 bpm, as in the probe v2 bar scan: bars 2.08696 s apart.
const BAR = (4 * 60) / 115;
const bars = (n: number, from = 0) => Array.from({ length: n }, (_, i) => from + i * BAR);

describe('buildTimeline', () => {
  it('estimates beats from the tempo when there is no beat scan', () => {
    const t = buildTimeline({ barStarts: bars(8), endSec: 8 * BAR, tempoBpm: 115 });
    expect(t.bars).toHaveLength(8);
    expect(t.problems).toEqual([]);
    expect(t.bars[3]!.beats).toHaveLength(4);
    expect(t.bars[3]!.beatsEstimated).toBe(true);
    expect(t.bars[3]!.beats[1]).toBeCloseTo(3 * BAR + 60 / 115, 9);
  });

  it('uses scanned beats, including a 3/4 bar', () => {
    const beat = 60 / 115;
    // Bars: 4/4, 3/4, 4/4.
    const barStarts = [0, 4 * beat, 7 * beat];
    const beatStarts = Array.from({ length: 11 }, (_, i) => i * beat);
    const t = buildTimeline({ barStarts, beatStarts, endSec: 11 * beat, tempoBpm: 115 });
    expect(t.bars.map((b) => b.beats.length)).toEqual([4, 3, 4]);
    expect(t.bars.every((b) => !b.beatsEstimated)).toBe(true);
    expect(t.problems).toEqual([]);
  });

  it('splits a collapsed multi-bar rest', () => {
    // Bars 0–3, then an 8-bar rest drawn as one bar (the scan stops at its start), then bars 12–15.
    const barStarts = [...bars(5), ...bars(4, 12 * BAR)];
    const t = buildTimeline({ barStarts, endSec: 16 * BAR, tempoBpm: 115 });
    expect(t.bars).toHaveLength(16);
    expect(t.bars[4]!.split).toBe(true);
    expect(t.bars[11]!.startSec).toBeCloseTo(11 * BAR, 9);
    expect(t.problems[0]).toMatch(/8-bar rest/);
  });

  it('reports a scan that goes backwards and an unknown end', () => {
    const t = buildTimeline({ barStarts: [0, BAR, 2 * BAR, BAR, 3 * BAR], tempoBpm: 115 });
    expect(t.bars).toHaveLength(4);
    expect(t.problems.join(' ')).toMatch(/went backwards at step 3/);
    expect(t.problems.join(' ')).toMatch(/length is unknown/);
    expect(t.endSec).toBeCloseTo(4 * BAR, 9);
  });

  it('only knows downbeats without a tempo or beat scan', () => {
    const t = buildTimeline({ barStarts: bars(2), endSec: 2 * BAR });
    expect(t.bars[0]!.beats).toEqual([0]);
    expect(t.problems.join(' ')).toMatch(/only downbeats/);
  });
});

describe('locate and beatsInRange', () => {
  const t = buildTimeline({ barStarts: bars(4, 1), endSec: 1 + 4 * BAR, tempoBpm: 115 });

  it('finds bar, beat and fraction', () => {
    const p = locate(t, 1 + 2 * BAR + 2.5 * (60 / 115))!;
    expect(p).toMatchObject({ bar: 2, beat: 2, beatsInBar: 4, outside: null });
    expect(p.barFrac).toBeCloseTo(2.5 / 4, 9);
    expect(locate(t, 1 + BAR)).toMatchObject({ bar: 1, beat: 0 }); // exactly on a bar line
  });

  it('flags positions before the first bar and after the end', () => {
    expect(locate(t, 0.5)).toMatchObject({ bar: 0, outside: 'before' });
    expect(locate(t, 1 + 4 * BAR + 0.1)).toMatchObject({ bar: 3, outside: 'after' });
  });

  it('lists the beats in a window, across a bar line', () => {
    const from = 1 + BAR - 0.6; // just before beat 4 of bar 0
    const beats = beatsInRange(t, from, from + 1.2);
    expect(beats.map((b) => [b.bar, b.beat])).toEqual([[0, 3], [1, 0], [1, 1]]);
  });
});
