import { describe, expect, it } from 'vitest';
import { TabClock } from './tab-clock';

/** Seeded PRNG so the jitter is repeatable. */
function rng(seed: number): () => number {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

/**
 * A fake UG engine: its position advances at `rate`, but readings only change at irregular
 * render steps of 0–65 ms (as measured in INVESTIGATION.md Q6). Polled every `pollMs`.
 */
function play(clock: TabClock, opts: { fromWall: number; fromSec: number; rate: number; durMs: number; pollMs?: number; seed?: number }) {
  const rand = rng(opts.seed ?? 1);
  const poll = opts.pollMs ?? 33;
  let nextStep = opts.fromWall;
  let shown = opts.fromSec;
  const results: ('ok' | 'jump')[] = [];
  for (let t = opts.fromWall; t <= opts.fromWall + opts.durMs; t += poll) {
    while (nextStep <= t) {
      shown = opts.fromSec + (opts.rate * (nextStep - opts.fromWall)) / 1000;
      nextStep += 65 * rand();
    }
    results.push(clock.push(t, shown));
  }
  return results;
}

const T0 = 1_800_000_000_000; // realistic wall-clock ms, to catch precision problems

describe('TabClock', () => {
  it('has no reading before the first sample', () => {
    expect(new TabClock().read(T0)).toBeNull();
  });

  it('tracks steady playback at 0.7× through UG-like stepped readings', () => {
    const c = new TabClock();
    c.setSpeed(0.7, T0);
    c.push(T0, 10);
    c.setPlaying(true, T0);
    const results = play(c, { fromWall: T0, fromSec: 10, rate: 0.7, durMs: 3000 });
    expect(results).not.toContain('jump');
    const now = T0 + 3000;
    const r = c.read(now)!;
    expect(r.quality).toBe('fit');
    expect(r.rate).toBeCloseTo(0.7, 2);
    // Stepped readings lag the true position by about half a step; stay well inside 30 ms.
    expect(Math.abs(r.tauSec - (10 + 0.7 * 3))).toBeLessThan(0.03);
    expect(r.residualMs!).toBeLessThan(20);
  });

  it('extrapolates at the nominal speed until it has enough data to fit', () => {
    const c = new TabClock();
    c.setSpeed(0.5, T0);
    c.push(T0, 4);
    c.setPlaying(true, T0);
    expect(c.read(T0 + 100)).toMatchObject({ quality: 'nominal', rate: 0.5 });
    expect(c.at(T0 + 100)).toBeCloseTo(4.05, 6);
  });

  it('freezes while paused and reports a move while paused as a jump', () => {
    const c = new TabClock();
    c.push(T0, 3);
    c.setPlaying(true, T0);
    play(c, { fromWall: T0, fromSec: 3, rate: 1, durMs: 1000 });
    c.setPlaying(false, T0 + 1000);
    const frozen = c.at(T0 + 1000)!;
    expect(c.at(T0 + 5000)).toBe(frozen);
    const epoch = c.epoch;
    expect(c.push(T0 + 6000, 42)).toBe('jump'); // user clicked a bar while paused
    expect(c.at(T0 + 6000)).toBe(42);
    expect(c.epoch).toBeGreaterThan(epoch);
  });

  it('detects an unreported jump while playing and follows it at once', () => {
    const c = new TabClock();
    c.push(T0, 0);
    c.setPlaying(true, T0);
    play(c, { fromWall: T0, fromSec: 0, rate: 1, durMs: 2000 });
    const epoch = c.epoch;
    expect(c.push(T0 + 2033, 60)).toBe('jump');
    expect(c.epoch).toBe(epoch + 1);
    expect(c.at(T0 + 2033)).toBe(60);
  });

  it('measures the real rate when the engine runs slower than its nominal speed', () => {
    const c = new TabClock();
    c.setSpeed(0.7, T0);
    c.push(T0, 32.87);
    c.setPlaying(true, T0);
    // The glitch seen in probe v2: nominal 0.70×, actual 0.13×. The early readings fall
    // behind the nominal prediction; after at most one re-anchor the fit takes over.
    play(c, { fromWall: T0, fromSec: 32.87, rate: 0.13, durMs: 4000 });
    const r = c.read(T0 + 4000)!;
    expect(r.rate).toBeCloseTo(0.13, 2);
    expect(Math.abs(r.tauSec - (32.87 + 0.13 * 4))).toBeLessThan(0.03);
  });

  it('starts a new segment on a speed change', () => {
    const c = new TabClock();
    c.push(T0, 0);
    c.setPlaying(true, T0);
    play(c, { fromWall: T0, fromSec: 0, rate: 1, durMs: 2000 });
    const tau = c.at(T0 + 2000)!;
    c.setSpeed(0.7, T0 + 2000);
    play(c, { fromWall: T0 + 2000, fromSec: tau, rate: 0.7, durMs: 2000, seed: 7 });
    expect(c.read(T0 + 4000)!.rate).toBeCloseTo(0.7, 2);
  });
});
