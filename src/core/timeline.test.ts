import { describe, expect, it } from 'vitest';
import { beatsInRange, buildTimeline, commonLengths, inferBeatSec, locate } from './timeline';

// 4/4 at 115 bpm, as in the probe v2 bar scan: bars 2.08696 s apart.
const BAR = (4 * 60) / 115;
const bars = (n: number, from = 0) => Array.from({ length: n }, (_, i) => from + i * BAR);

describe('buildTimeline', () => {
  it('derives beats from the tempo', () => {
    const t = buildTimeline({ barStarts: bars(8), endSec: 8 * BAR, tempoBpm: 115 });
    expect(t.bars).toHaveLength(8);
    expect(t.problems).toEqual([]);
    expect(t.beatSource).toBe('tempo');
    expect(t.bars[3]!.beats).toHaveLength(4);
    expect(t.bars[3]!.beats[1]).toBeCloseTo(3 * BAR + 60 / 115, 9);
  });

  it('infers the beat from bar lengths when the tempo is unknown', () => {
    const t = buildTimeline({ barStarts: bars(8), endSec: 8 * BAR });
    expect(t.beatSource).toBe('bar lengths');
    expect(t.beatSec).toBeCloseTo(60 / 115, 9);
    expect(t.bars.every((b) => b.beats.length === 4)).toBe(true);
  });

  it('handles the Father Christmas layout: a skipped rest block, then 6/4 and 4/4 at 150 bpm', () => {
    // Bars 1–7 a multi-bar rest and bar 8 empty, both skipped by the scan; the scan's first
    // point is the song start (read after rewind). Then four 6/4 bars and four 4/4 bars.
    const q = 60 / 150;
    const barStarts = [0];
    let s = 8 * 4 * q;
    for (let i = 0; i < 4; i++) { barStarts.push(s); s += 6 * q; }
    for (let i = 0; i < 4; i++) { barStarts.push(s); s += 4 * q; }
    const t = buildTimeline({ barStarts, endSec: s });
    expect(t.bars).toHaveLength(16);
    expect(t.bars.slice(0, 8).every((b) => b.split && Math.abs(b.durSec - 1.6) < 1e-9)).toBe(true);
    expect(t.bars[8]!.startSec).toBeCloseTo(12.8, 9); // bar 9 in UG's numbering
    expect(t.beatSec).toBeCloseTo(0.4, 9);
    expect(t.bars.map((b) => b.beats.length)).toEqual([4, 4, 4, 4, 4, 4, 4, 4, 6, 6, 6, 6, 4, 4, 4, 4]);
    expect(t.problems.join(' ')).toMatch(/held 8 bars the scan skipped/);
  });

  it('splits a skipped rest using the neighbouring bar length', () => {
    const barStarts = [...bars(5), ...bars(4, 12 * BAR)];
    const t = buildTimeline({ barStarts, endSec: 16 * BAR, tempoBpm: 115 });
    expect(t.bars).toHaveLength(16);
    expect(t.bars[4]!.split).toBe(true);
    expect(t.bars[11]!.startSec).toBeCloseTo(11 * BAR, 9);
    expect(t.problems[0]).toMatch(/held 8 bars/);
  });

  it('uses only the downbeat of a bar that is not a whole number of beats', () => {
    const barStarts = [0, BAR, 2 * BAR, 2 * BAR + 1.3, 3 * BAR + 1.3];
    const t = buildTimeline({ barStarts, endSec: 4 * BAR + 1.3, tempoBpm: 115 });
    expect(t.bars[2]!.beats).toEqual([2 * BAR]);
    expect(t.bars[2]!.beatsUneven).toBe(true);
    expect(t.problems.join(' ')).toMatch(/1 bar\(s\) aren't a whole number of beats/);
  });

  it('reports a scan that goes backwards and an unknown end', () => {
    const t = buildTimeline({ barStarts: [0, BAR, 2 * BAR, BAR, 3 * BAR], tempoBpm: 115 });
    expect(t.bars).toHaveLength(4);
    expect(t.problems.join(' ')).toMatch(/went backwards at step 3/);
    expect(t.problems.join(' ')).toMatch(/length is unknown/);
    expect(t.endSec).toBeCloseTo(4 * BAR, 9);
  });
});

describe('commonLengths and inferBeatSec', () => {
  it('groups lengths, most common first', () => {
    expect(commonLengths([1.6, 2.4, 1.601, 1.599, 2.4]).map((x) => +x.toFixed(2))).toEqual([1.6, 2.4]);
  });

  it('prefers the beat nearest 120 bpm among those that fit', () => {
    expect(inferBeatSec([1.6, 1.6, 2.4, 1.6])).toBeCloseTo(0.4, 9); // not 0.8 (75 bpm) or 0.2
    expect(inferBeatSec([3, 3, 3])).toBeCloseTo(0.5, 9); // 6/8-ish 3 s bars → 120 bpm
    expect(inferBeatSec([])).toBeNull();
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
