import { describe, expect, it } from 'vitest';
import { autoMap, compareDownbeats, envelopeFromBlocks, estimatePeriod, trackBeats, type AudioBlock, type TabBeat } from './auto-map';
import type { Anchor } from './syncmap';

const SR = 12000;

/** Deterministic noise in −1…1 from a sample position. */
function noise(i: number): number {
  let x = (i * 2654435761) >>> 0;
  x ^= x >>> 13;
  x = Math.imul(x, 0x5bd1e995) >>> 0;
  x ^= x >>> 15;
  return (x / 0xffffffff) * 2 - 1;
}

interface Hit {
  sec: number;
  kind: 'kick' | 'snare' | 'hat';
}

/** A drum pattern in song time: kick on beat 1, snare on 2 and 4, hats on 3 (4/4). */
function pattern(startSec: number, bars: number, beatSec: number, leadBeats = 0): Hit[] {
  const hits: Hit[] = [];
  for (let i = leadBeats; i > 0; i--) hits.push({ sec: startSec - i * beatSec, kind: 'hat' });
  for (let b = 0; b < bars; b++) {
    for (let k = 0; k < 4; k++) {
      const sec = startSec + (b * 4 + k) * beatSec;
      hits.push({ sec, kind: k === 0 ? 'kick' : k === 2 ? 'hat' : 'snare' });
    }
  }
  return hits;
}

/** A chord held from `from` to `to` (song seconds). */
interface Chord {
  from: number;
  to: number;
  hz: number[];
}
let chords: Chord[] = [];

/** The song's sound at song time v (evaluating it at sped-up times = playing it fast without pitch correction). */
function songAt(hits: readonly Hit[], v: number, i: number): number {
  let s = 0.002 * noise(i + 7); // a little hiss
  for (const c of chords) if (v >= c.from && v < c.to) for (const hz of c.hz) s += 0.06 * Math.sin(2 * Math.PI * hz * v);
  // Hits are sorted: only those just before v matter.
  for (let h = hits.length - 1; h >= 0; h--) {
    const d = v - hits[h]!.sec;
    if (d < 0) continue;
    if (d > 0.15) break;
    const kind = hits[h]!.kind;
    if (kind === 'kick') s += 0.8 * Math.sin(2 * Math.PI * 60 * d) * Math.exp(-d / 0.04);
    else if (kind === 'snare') s += 0.4 * noise(i) * Math.exp(-d / 0.03);
    else s += 0.25 * noise(i + 3) * Math.exp(-d / 0.01);
  }
  return s;
}

/** Captured blocks of 1024 samples at `rate`, as the YouTube frame sends them (video time with a little jitter). */
function capture(hits: readonly Hit[], fromSec: number, toSec: number, rate: number): AudioBlock[] {
  const blocks: AudioBlock[] = [];
  const ctx0 = 12.5;
  const N = 1024;
  const total = Math.floor(((toSec - fromSec) / rate) * SR);
  for (let start = 0, bi = 0; start + N <= total; start += N, bi++) {
    const samples = new Float32Array(N);
    for (let j = 0; j < N; j++) {
      const v = fromSec + ((start + j) / SR) * rate;
      samples[j] = songAt(hits, v, Math.round(v * 48000));
    }
    const ctxSec = ctx0 + start / SR;
    const jitter = ((bi * 37) % 7) * 0.0005 - 0.0015;
    blocks.push({ vSec: fromSec + (start / SR) * rate + jitter, ctxSec, rate, paused: false, sampleRate: SR, samples });
  }
  return blocks;
}

const tab4x4 = (bars: number): TabBeat[] => Array.from({ length: bars * 4 }, (_, i) => ({ bar: Math.floor(i / 4), beat: i % 4, tSec: i * 0.5 }));

describe('auto-map', () => {
  it('finds the beat period and the beats of a steady pattern', () => {
    const hits = pattern(2, 20, 0.5);
    const env = envelopeFromBlocks(capture(hits, 0, 44, 1), 44);
    const period = estimatePeriod(env.flux, env.stepSec, 0.52);
    expect(period).toBeCloseTo(0.5, 2);
    const beats = trackBeats(env.flux, env.stepSec, period).filter((t) => t > 2.2 && t < 41);
    const errs = beats.map((t) => Math.abs(((t - 2 + 0.25) % 0.5) - 0.25));
    expect(Math.max(...errs)).toBeLessThan(0.02);
  });

  it('puts bar 1 where the music starts, after a quiet intro', () => {
    const hits = pattern(3.1, 30, 0.5);
    const env = envelopeFromBlocks(capture(hits, 0, 66, 2), 66);
    const r = autoMap(env, tab4x4(30), 0.5)!;
    expect(r).not.toBeNull();
    expect(r.times[0]).toBeCloseTo(3.1, 1);
    expect(Math.abs(r.times[0]! - 3.1)).toBeLessThan(0.02);
    expect(Math.abs(r.times[4]! - 5.1)).toBeLessThan(0.02); // bar 2
    expect(r.times.length).toBeGreaterThan(110);
  });

  it('finds beat 1 from the accents when the music starts on another beat', () => {
    // Two beats of hats before the first kick: bar 1 is the kick, not the first sound.
    const hits = pattern(4, 30, 0.6, 2);
    const env = envelopeFromBlocks(capture(hits, 0, 80, 2), 80);
    const r = autoMap(env, tab4x4(30), 0.55)!;
    expect(Math.abs(r.times[0]! - 4)).toBeLessThan(0.025);
    expect(r.downbeatContrast).toBeGreaterThan(0.5);
  });

  it('follows a band that speeds up, and a 3/4 bar in a 4/4 song', () => {
    // 24 bars of 4/4 with bar 12 in 3/4; the beat shrinks from 0.52 s to 0.48 s over the song.
    const counts = Array.from({ length: 24 }, (_, b) => (b === 12 ? 3 : 4));
    const total = counts.reduce((a, b) => a + b, 0);
    const hits: Hit[] = [];
    const tab: TabBeat[] = [];
    const truth: number[] = [];
    let t = 2.5;
    let i = 0;
    counts.forEach((n, bar) => {
      for (let k = 0; k < n; k++, i++) {
        hits.push({ sec: t, kind: k === 0 ? 'kick' : k % 2 ? 'snare' : 'hat' });
        tab.push({ bar, beat: k, tSec: tab.length * 0.5 });
        truth.push(t);
        t += 0.52 - (0.04 * i) / total;
      }
    });
    const env = envelopeFromBlocks(capture(hits, 0, t + 3, 2), t + 3);
    const r = autoMap(env, tab, 0.5)!;
    expect(r.times.length).toBe(total);
    const errs = r.times.map((x, j) => Math.abs(x - truth[j]!));
    expect(Math.max(...errs)).toBeLessThan(0.02);
  });

  it('keeps video times right across a seek in the capture', () => {
    const hits = pattern(1, 30, 0.5);
    const a = capture(hits, 0, 20, 2);
    const b = capture(hits, 30, 60, 2).map((x) => ({ ...x, ctxSec: x.ctxSec + 30 }));
    const env = envelopeFromBlocks([...a, ...b], 62);
    const beats = trackBeats(env.flux, env.stepSec, 0.5).filter((t) => (t > 1.2 && t < 19) || (t > 31 && t < 59));
    const errs = beats.map((t) => Math.abs(((t - 1 + 0.25) % 0.5) - 0.25));
    expect(Math.max(...errs)).toBeLessThan(0.02);
  });

  it('compares bar starts, finding a whole-bar shift', () => {
    const anchor = (bar: number, vSec: number): Anchor => ({ bar, beat: 0, vSec, src: 'fit', pinned: false, flag: null });
    const mine = Array.from({ length: 20 }, (_, b) => anchor(b, 5 + 2 * b));
    const auto = Array.from({ length: 20 }, (_, b) => anchor(b, 5 + 2 * (b + 2) + 0.03 + (b % 2 ? 0.005 : -0.005)));
    const c = compareDownbeats(auto, mine)!;
    expect(c.barShift).toBe(2);
    expect(c.medianMs).toBe(30);
    expect(c.spreadMs).toBe(5);
    expect(c.within30).toBe(1);
  });

  // C, F, G, A minor: one per bar.
  const CHORDS = [[261.6, 329.6, 392], [349.2, 440, 523.3], [392, 493.9, 587.3], [440, 523.3, 659.3]];

  it('finds beat 1 from chord changes when the drums are the same on every beat', () => {
    const beat = 0.5;
    const start = 3; // two beats of music before bar 1 (same drums, the last bar's chord)
    const hits: Hit[] = [];
    const tab: TabBeat[] = [];
    for (let i = -2; i < 30 * 4; i++) hits.push({ sec: start + i * beat, kind: 'snare' });
    for (let i = 0; i < 30 * 4; i++) tab.push({ bar: Math.floor(i / 4), beat: i % 4, tSec: i * 0.5 });
    chords = [{ from: start - 2 * beat, to: start, hz: CHORDS[3]! }];
    for (let b = 0; b < 30; b++) chords.push({ from: start + b * 4 * beat, to: start + (b + 1) * 4 * beat, hz: CHORDS[b % 4]! });
    try {
      const env = envelopeFromBlocks(capture(hits, 0, start + 62, 2), start + 62);
      const r = autoMap(env, tab, 0.5)!;
      expect(Math.abs(r.times[0]! - start)).toBeLessThan(0.025);
      expect(Math.abs(r.times[40]! - (start + 40 * beat))).toBeLessThan(0.025);
    } finally {
      chords = [];
    }
  });

  it('finds beat 1 again after a break the band holds a beat longer than written', () => {
    const beat = 0.5;
    const start = 2;
    // Bars 0–11 play, bars 12–13 are a break (silence), bars 14–29 play; the break lasts one
    // beat longer than the tab says.
    const late = (b: number): number => (b >= 14 ? beat : 0);
    const bar1 = (b: number): number => start + b * 4 * beat + late(b);
    const hits: Hit[] = [];
    const tab: TabBeat[] = [];
    chords = [];
    for (let b = 0; b < 30; b++) {
      for (let k = 0; k < 4; k++) tab.push({ bar: b, beat: k, tSec: (b * 4 + k) * 0.5 });
      if (b === 12 || b === 13) continue;
      for (let k = 0; k < 4; k++) hits.push({ sec: bar1(b) + k * beat, kind: k === 0 ? 'kick' : 'snare' });
      chords.push({ from: bar1(b), to: bar1(b) + 4 * beat, hz: CHORDS[b % 4]! });
    }
    try {
      const end = bar1(30) + 2;
      const env = envelopeFromBlocks(capture(hits, 0, end, 2), end);
      const r = autoMap(env, tab, 0.5)!;
      const at = (b: number, k = 0): number => r.times[b * 4 + k]!;
      expect(Math.abs(at(5) - bar1(5))).toBeLessThan(0.025);
      expect(Math.abs(at(14) - bar1(14))).toBeLessThan(0.03);
      expect(Math.abs(at(20) - bar1(20))).toBeLessThan(0.025);
      expect(r.quietBars).toEqual([12, 13]);
      expect(r.breaks).toEqual([14]);
    } finally {
      chords = [];
    }
  });
});
