// Estimates tab time τ (seconds at 100% speed) from timestamped engine readings
// (PRODUCT.md §6.4; INVESTIGATION.md Q6). UG's engine reports its position in steps of
// 0–65 ms, so while playing τ comes from a straight line fitted over the recent readings of
// the current *segment*. A segment ends at play/pause, a reported jump (seek, loop), a speed
// change, or a reading that disagrees with the prediction by more than `jumpSec`.
// The rate is always measured, never taken from the nominal speed alone: UG's engine has
// been seen running at 0.13× while set to 0.70× (Q6).

export interface TabClockOptions {
  /** Readings older than this (within a segment) are dropped from the fit. */
  windowMs: number;
  /** Below this much data in a segment, extrapolate at the nominal speed instead of fitting. */
  minFitSpanMs: number;
  minFitSamples: number;
  /** A reading this far (tab seconds) from the prediction starts a new segment. */
  jumpSec: number;
}

export const DEFAULT_TAB_CLOCK: TabClockOptions = { windowMs: 1500, minFitSpanMs: 300, minFitSamples: 5, jumpSec: 0.25 };

export type TabClockQuality = 'fit' | 'nominal' | 'paused';

export interface TabClockReading {
  tauSec: number;
  /** Measured tab seconds per wall second (0 while paused). */
  rate: number;
  playing: boolean;
  quality: TabClockQuality;
  /** RMS distance of the readings from the fitted line, in ms of tab time (null without a fit). */
  residualMs: number | null;
  /** Increments at every discontinuity, so schedulers can drop work planned before it. */
  epoch: number;
  /** How long the current segment has run (wall ms). A young segment's measured rate is unreliable. */
  segmentAgeMs: number;
}

interface Reading {
  wallMs: number;
  sec: number;
}

interface Fit {
  /** Wall ms the line is centred on. */
  t0: number;
  /** τ at t0. */
  a: number;
  /** Slope, tab seconds per wall second. */
  b: number;
  rmsSec: number;
}

export class TabClock {
  private readonly opts: TabClockOptions;
  private seg: Reading[] = [];
  /** Wall time the current segment started (null before any reading). */
  private segStartMs: number | null = null;
  private fit: Fit | null = null;
  private playing = false;
  private nominal = 1;
  private epochCount = 0;

  constructor(opts: Partial<TabClockOptions> = {}) {
    this.opts = { ...DEFAULT_TAB_CLOCK, ...opts };
  }

  get epoch(): number {
    return this.epochCount;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  get speed(): number {
    return this.nominal;
  }

  /** Play state changed (engine status). Starts a new segment from the current estimate. */
  setPlaying(playing: boolean, wallMs: number): void {
    if (playing === this.playing) return;
    const tau = this.at(wallMs);
    this.playing = playing;
    this.restart(tau === null ? [] : [{ wallMs, sec: tau }]);
  }

  /** The nominal speed changed (UG called SetPlaybackSpeed). Starts a new segment. */
  setSpeed(speed: number, wallMs: number): void {
    if (!(speed > 0) || speed === this.nominal) return;
    const tau = this.at(wallMs);
    this.nominal = speed;
    this.restart(tau === null ? [] : [{ wallMs, sec: tau }]);
  }

  /** The engine reported a jump (bar click, loop, seek) to `sec`. */
  jump(sec: number, wallMs: number): void {
    this.restart([{ wallMs, sec }]);
  }

  /** Adds an engine reading. Returns 'jump' if it started a new segment. */
  push(wallMs: number, sec: number): 'ok' | 'jump' {
    const last = this.seg[this.seg.length - 1];
    if (last && wallMs < last.wallMs) return 'ok'; // out of order: ignore
    if (this.segStartMs === null) this.segStartMs = wallMs;
    if (!this.playing) {
      const moved = last !== undefined && Math.abs(sec - last.sec) > 0.001;
      if (moved) this.epochCount++;
      if (moved) this.segStartMs = wallMs;
      this.seg = [{ wallMs, sec }];
      this.fit = null;
      return moved ? 'jump' : 'ok';
    }
    const predicted = this.at(wallMs);
    if (predicted !== null && Math.abs(sec - predicted) > this.opts.jumpSec) {
      this.restart([{ wallMs, sec }]);
      return 'jump';
    }
    this.seg.push({ wallMs, sec });
    const cutoff = wallMs - this.opts.windowMs;
    let drop = 0;
    while (drop < this.seg.length - this.opts.minFitSamples && this.seg[drop]!.wallMs < cutoff) drop++;
    if (drop) this.seg.splice(0, drop);
    this.refit();
    return 'ok';
  }

  /** Estimated τ at wall time `wallMs`, or null before the first reading. */
  at(wallMs: number): number | null {
    const last = this.seg[this.seg.length - 1];
    if (!last) return null;
    if (!this.playing) return last.sec;
    if (this.fit) return this.fit.a + (this.fit.b * (wallMs - this.fit.t0)) / 1000;
    return last.sec + (this.nominal * (wallMs - last.wallMs)) / 1000;
  }

  read(wallMs: number): TabClockReading | null {
    const tauSec = this.at(wallMs);
    if (tauSec === null) return null;
    const segmentAgeMs = this.segStartMs === null ? 0 : Math.max(0, wallMs - this.segStartMs);
    if (!this.playing) return { tauSec, rate: 0, playing: false, quality: 'paused', residualMs: null, epoch: this.epochCount, segmentAgeMs };
    return {
      tauSec,
      rate: this.fit ? this.fit.b : this.nominal,
      playing: true,
      quality: this.fit ? 'fit' : 'nominal',
      residualMs: this.fit ? this.fit.rmsSec * 1000 : null,
      epoch: this.epochCount,
      segmentAgeMs,
    };
  }

  private restart(seed: Reading[]): void {
    this.seg = seed;
    this.segStartMs = seed[0]?.wallMs ?? null;
    this.fit = null;
    this.epochCount++;
  }

  /** Least squares over the segment, centred to keep the arithmetic exact. */
  private refit(): void {
    const n = this.seg.length;
    const first = this.seg[0]!;
    const last = this.seg[n - 1]!;
    if (n < this.opts.minFitSamples || last.wallMs - first.wallMs < this.opts.minFitSpanMs) {
      this.fit = null;
      return;
    }
    let mx = 0;
    let my = 0;
    for (const r of this.seg) {
      mx += r.wallMs - first.wallMs;
      my += r.sec;
    }
    mx /= n;
    my /= n;
    let sxx = 0;
    let sxy = 0;
    for (const r of this.seg) {
      const dx = (r.wallMs - first.wallMs - mx) / 1000;
      sxx += dx * dx;
      sxy += dx * (r.sec - my);
    }
    if (sxx === 0) {
      this.fit = null;
      return;
    }
    const b = Math.max(0, sxy / sxx);
    const t0 = first.wallMs + mx;
    let ss = 0;
    for (const r of this.seg) {
      const e = r.sec - (my + (b * (r.wallMs - t0)) / 1000);
      ss += e * e;
    }
    this.fit = { t0, a: my, b, rmsSec: Math.sqrt(ss / n) };
  }
}
