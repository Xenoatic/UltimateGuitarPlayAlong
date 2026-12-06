import { describe, expect, it } from 'vitest';
import { SampleBuffer, measureRate, videoTimeAt, type VideoClockSample } from './samples';

const sample = (wallMs: number, vSec: number, rate = 1, paused = false): VideoClockSample => ({ wallMs, vSec, rate, paused });

/** Deterministic pseudo-random numbers in [-1, 1). */
function noise(seed: number): () => number {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return (x / 2147483648) * 2 - 1;
  };
}

describe('videoTimeAt', () => {
  const samples = [sample(1000, 10), sample(1050, 10.05), sample(1100, 10.1, 1.5)];

  it('returns null without samples', () => {
    expect(videoTimeAt([], 1000)).toBeNull();
  });

  it('is exact at a sample', () => {
    expect(videoTimeAt(samples, 1050)).toBeCloseTo(10.05, 9);
  });

  it('extrapolates from the latest earlier sample with its rate', () => {
    expect(videoTimeAt(samples, 1075)).toBeCloseTo(10.075, 9);
    expect(videoTimeAt(samples, 1300)).toBeCloseTo(10.1 + 1.5 * 0.2, 9);
  });

  it('extrapolates backwards from the first sample', () => {
    expect(videoTimeAt(samples, 900)).toBeCloseTo(9.9, 9);
  });

  it('holds still while paused', () => {
    expect(videoTimeAt([sample(1000, 10, 1, true)], 5000)).toBe(10);
  });
});

describe('measureRate', () => {
  it('needs enough data', () => {
    expect(measureRate([sample(0, 0), sample(50, 0.05)])).toBeNull();
    expect(measureRate([sample(0, 0), sample(50, 0.05), sample(100, 0.1)])).toBeNull();
  });

  it('recovers a fine rate through 3 ms of timing jitter', () => {
    const rnd = noise(42);
    const samples: VideoClockSample[] = [];
    for (let i = 0; i <= 600; i++) {
      const wallMs = 1_700_000_000_000 + i * 50; // 30 s at 20 Hz, epoch-sized timestamps
      samples.push(sample(wallMs + rnd() * 3, 12 + 1.037 * i * 0.05, 1.037));
    }
    const m = measureRate(samples);
    expect(m).not.toBeNull();
    expect(m!.rate).toBeCloseTo(1.037, 3);
    expect(m!.spanSec).toBeCloseTo(30, 0);
  });
});

describe('SampleBuffer', () => {
  it('expires old samples and drops out-of-order ones', () => {
    const buf = new SampleBuffer(1000);
    buf.push(sample(0, 0));
    buf.push(sample(500, 0.5));
    buf.push(sample(400, 0.4)); // out of order
    buf.push(sample(1600, 1.6)); // expires the samples at 0 and 500
    expect(buf.samples.map((s) => s.wallMs)).toEqual([1600]);
    expect(buf.videoTimeAt(1700)).toBeCloseTo(1.7, 9);
    buf.clear();
    expect(buf.videoTimeAt(1700)).toBeNull();
  });
});
