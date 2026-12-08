// Auto-map (ROADMAP Phase 8): the beats of a recording, from its sound, lined up with the tab.
//
// 1. Onset envelope: how strongly new sound starts at each moment (log-spectral flux), plus a
//    low-frequency version (bass and kick, stronger on downbeats). From blocks of captured audio
//    with their video times, onto a grid in video seconds.
// 2. Tempo: the beat period near the one the tab expects (autocorrelation).
// 3. Beats: dynamic programming over the envelope (Ellis 2007), steady around that period.
// 4. Lining up: the tab's beats (performed order) go onto consecutive detected beats, starting
//    where the music starts, at the beat whose pattern of strong downbeats fits the tab best.
//
// Pure: no DOM, no chrome.*. The page records the sound (content/ug/auto-map.ts).

import type { Anchor } from './syncmap';

// --- FFT (radix 2, in place)

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const xr = re[b]! * cr - im[b]! * ci;
        const xi = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - xr;
        im[b] = im[a]! - xi;
        re[a] = re[a]! + xr;
        im[a] = im[a]! + xi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

export const ONSET_HOP = 64;
export const ONSET_WIN = 512;
/**
 * Where in its window a frame's onset counts as happening (samples from the window start). A
 * sound shows in the log spectrum as soon as it enters the window's tail, so before the centre:
 * three quarters puts sharp hits on time (measured on synthetic drums, auto-map.test).
 */
export const ONSET_AT = (3 * ONSET_WIN) / 4;

/**
 * Onset strength per frame (frame k's onsets are at sample k·hop + ONSET_AT): the summed rise of the
 * log spectrum (`flux`), and the same below `lowHz` (`low`). `lowHz` is in the signal's own
 * frequencies (double it for sound captured at 2× without pitch correction).
 */
export function onsetFrames(x: Float32Array, sampleRate: number, lowHz = 300, rate = 1): { flux: Float32Array; low: Float32Array; chroma: Float32Array } {
  const frames = Math.max(0, Math.floor((x.length - ONSET_WIN) / ONSET_HOP) + 1);
  const flux = new Float32Array(frames);
  const low = new Float32Array(frames);
  // Chroma: how much of each of the 12 pitch classes sounds (song frequencies 110–2000 Hz; the
  // signal's own frequencies are `rate` times those).
  const chroma = new Float32Array(frames * 12);
  const half = ONSET_WIN / 2;
  const pc = new Int8Array(half).fill(-1);
  for (let k = 1; k < half; k++) {
    const hz = (k * sampleRate) / ONSET_WIN / rate;
    if (hz >= 110 && hz <= 2000) pc[k] = ((Math.round(12 * Math.log2(hz / 440)) % 12) + 12 + 9) % 12; // 0 = C
  }
  const lowBin = Math.max(2, Math.round((lowHz / sampleRate) * ONSET_WIN));
  const win = new Float64Array(ONSET_WIN).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / ONSET_WIN));
  const re = new Float64Array(ONSET_WIN);
  const im = new Float64Array(ONSET_WIN);
  let prev = new Float64Array(half);
  let cur = new Float64Array(half);
  for (let f = 0; f < frames; f++) {
    const o = f * ONSET_HOP;
    for (let i = 0; i < ONSET_WIN; i++) {
      re[i] = x[o + i]! * win[i]!;
      im[i] = 0;
    }
    fft(re, im);
    let all = 0;
    let lo = 0;
    for (let k = 1; k < half; k++) {
      cur[k] = Math.log1p(100 * Math.hypot(re[k]!, im[k]!));
      const rise = f > 0 ? Math.max(0, cur[k]! - prev[k]!) : 0;
      all += rise;
      if (k <= lowBin) lo += rise;
      if (pc[k]! >= 0) chroma[f * 12 + pc[k]!] = chroma[f * 12 + pc[k]!]! + cur[k]!;
    }
    flux[f] = all;
    low[f] = lo;
    [prev, cur] = [cur, prev];
  }
  return { flux, low, chroma };
}

// --- Captured blocks → envelope in video time

/** A block of captured sound (shared/protocol VideoAudioEvent, minus the wall time). */
export interface AudioBlock {
  vSec: number;
  ctxSec: number;
  rate: number;
  paused: boolean;
  ad?: boolean;
  sampleRate: number;
  samples: Float32Array;
}

/** Onset strength on a grid of video time: value i is at startSec + i·stepSec. */
export interface Envelope {
  stepSec: number;
  flux: Float32Array;
  low: Float32Array;
  /** 12 pitch-class strengths per grid cell (cell i at i·12), or empty. */
  chroma: Float32Array;
}

const median = (xs: readonly number[]): number => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * Joins the blocks into runs of continuous sound (a seek, a stall or a rate change starts a new
 * run), works out each run's video times from the audio clock, and puts the onset strength onto a
 * grid of video seconds from 0 to `durationSec`. `latencySec` (video seconds) moves the sound
 * earlier, for the capture's delay.
 */
export function envelopeFromBlocks(blocks: readonly AudioBlock[], durationSec: number, stepSec = 0.01, latencySec = 0): Envelope {
  const n = Math.max(1, Math.ceil(durationSec / stepSec) + 1);
  const flux = new Float32Array(n);
  const low = new Float32Array(n);
  const chroma = new Float32Array(n * 12);
  const usable = blocks.filter((b) => !b.paused && !b.ad && b.samples.length > 0);
  const runs: AudioBlock[][] = [];
  for (const b of usable) {
    const run = runs[runs.length - 1];
    const last = run?.[run.length - 1];
    const blockSec = last ? last.samples.length / last.sampleRate : 0;
    const jump = last ? Math.abs(b.vSec - b.rate * b.ctxSec - (last.vSec - last.rate * last.ctxSec)) : 0;
    if (!run || !last || b.rate !== last.rate || b.sampleRate !== last.sampleRate || Math.abs(b.ctxSec - last.ctxSec - blockSec) > 0.5 * blockSec || jump > 0.15) runs.push([b]);
    else run.push(b);
  }
  for (const run of runs) {
    if (run.length < 4) continue;
    const { rate, sampleRate } = run[0]!;
    const offset = median(run.map((b) => b.vSec - b.rate * b.ctxSec));
    const total = run.reduce((s, b) => s + b.samples.length, 0);
    const x = new Float32Array(total);
    let at = 0;
    for (const b of run) {
      x.set(b.samples, at);
      at += b.samples.length;
    }
    const fr = onsetFrames(x, sampleRate, 150 * rate, rate);
    const t0 = offset + rate * run[0]!.ctxSec - latencySec;
    const frameV = (k: number): number => t0 + (rate * (k * ONSET_HOP + ONSET_AT)) / sampleRate;
    // Linear interpolation of the frames onto the grid cells they cover.
    for (let k = 0; k + 1 < fr.flux.length; k++) {
      const ta = frameV(k);
      const tb = frameV(k + 1);
      for (let i = Math.max(0, Math.ceil(ta / stepSec)); i < n && i * stepSec < tb; i++) {
        const u = (i * stepSec - ta) / (tb - ta);
        flux[i] = Math.max(flux[i]!, fr.flux[k]! * (1 - u) + fr.flux[k + 1]! * u);
        low[i] = Math.max(low[i]!, fr.low[k]! * (1 - u) + fr.low[k + 1]! * u);
        for (let p = 0; p < 12; p++) chroma[i * 12 + p] = fr.chroma[k * 12 + p]! * (1 - u) + fr.chroma[(k + 1) * 12 + p]! * u;
      }
    }
  }
  return { stepSec, flux: normalize(flux, stepSec), low: normalize(low, stepSec), chroma };
}

/** Removes the slow level (1 s moving average), keeps the rises, scales to unit spread. */
function normalize(x: Float32Array, stepSec: number): Float32Array {
  const w = Math.max(1, Math.round(0.5 / stepSec));
  const out = new Float32Array(x.length);
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < Math.min(x.length, w); i++) {
    sum += x[i]!;
    cnt++;
  }
  for (let i = 0; i < x.length; i++) {
    if (i + w < x.length) {
      sum += x[i + w]!;
      cnt++;
    }
    if (i - w - 1 >= 0) {
      sum -= x[i - w - 1]!;
      cnt--;
    }
    out[i] = Math.max(0, x[i]! - sum / cnt);
  }
  let sq = 0;
  for (const v of out) sq += v * v;
  const sd = Math.sqrt(sq / Math.max(1, out.length)) || 1;
  for (let i = 0; i < out.length; i++) out[i] = out[i]! / sd;
  return out;
}

/**
 * Chord change at each grid cell: how different the notes over the `spanSec` before are from those
 * over the `spanSec` after (1 − cosine similarity of their chroma), z-scored. Chords change on
 * beat 1 far more than elsewhere, so this tells beat 1 apart where the drums don't.
 */
export function chordChange(env: Envelope, spanSec: number): Float32Array {
  const n = env.flux.length;
  const out = new Float32Array(n);
  if (env.chroma.length < n * 12) return out;
  const w = Math.max(2, Math.round(spanSec / env.stepSec));
  const pre = new Float64Array((n + 1) * 12);
  for (let i = 0; i < n; i++) for (let p = 0; p < 12; p++) pre[(i + 1) * 12 + p] = pre[i * 12 + p]! + env.chroma[i * 12 + p]!;
  const sum = (a: number, b: number, p: number): number => pre[b * 12 + p]! - pre[a * 12 + p]!;
  for (let i = w; i + w <= n; i++) {
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let p = 0; p < 12; p++) {
      const a = sum(i - w, i, p);
      const b = sum(i, i + w, p);
      dot += a * b;
      na += a * a;
      nb += b * b;
    }
    out[i] = na > 0 && nb > 0 ? 1 - dot / Math.sqrt(na * nb) : 0;
  }
  let mu = 0;
  for (const v of out) mu += v;
  mu /= n;
  let sd = 0;
  for (const v of out) sd += (v - mu) ** 2;
  sd = Math.sqrt(sd / n) || 1;
  for (let i = 0; i < n; i++) out[i] = (out[i]! - mu) / sd;
  return out;
}

// --- Tempo and beats

/** The beat period (seconds) between 0.7× and 1.4× `expectedSec` that the envelope repeats at most strongly. */
export function estimatePeriod(env: Float32Array, stepSec: number, expectedSec: number): number {
  const lo = Math.max(2, Math.floor((0.7 * expectedSec) / stepSec));
  const hi = Math.min(env.length - 2, Math.ceil((1.4 * expectedSec) / stepSec));
  const ac = (lag: number): number => {
    let s = 0;
    for (let i = lag; i < env.length; i++) s += env[i]! * env[i - lag]!;
    return s / (env.length - lag);
  };
  let best = lo;
  let bestV = -Infinity;
  const vals = new Map<number, number>();
  for (let lag = lo - 1; lag <= hi + 1; lag++) vals.set(lag, ac(lag));
  for (let lag = lo; lag <= hi; lag++) {
    // A period also repeats at twice its length: count that too, so half the true period doesn't win.
    const v = vals.get(lag)! + 0.5 * (2 * lag < env.length ? ac(2 * lag) : 0);
    if (v > bestV) {
      bestV = v;
      best = lag;
    }
  }
  const a = vals.get(best - 1)!;
  const b = vals.get(best)!;
  const c = vals.get(best + 1)!;
  const d = a - 2 * b + c;
  const shift = d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d)) : 0;
  return (best + shift) * stepSec;
}

/**
 * Beat times (seconds on the envelope's grid) through the whole envelope, about `periodSec`
 * apart: dynamic programming over onset strength with a penalty on gaps away from the period.
 */
export function trackBeats(env: Float32Array, stepSec: number, periodSec: number, tightness = 100): number[] {
  const n = env.length;
  const P = periodSec / stepSec;
  const local = smooth(env, P);
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  const from = Math.round(2 * P);
  const to = Math.max(1, Math.round(P / 2));
  for (let t = 0; t < n; t++) {
    let best = 0;
    let arg = -1;
    for (let tau = t - from; tau <= t - to; tau++) {
      if (tau < 0) continue;
      const v = score[tau]! - tightness * Math.log((t - tau) / P) ** 2;
      if (v > best) {
        best = v;
        arg = tau;
      }
    }
    score[t] = local[t]! + best;
    back[t] = arg;
  }
  // The last beat: the best score in the final period.
  let end = n - 1;
  for (let t = Math.max(0, n - Math.round(P)); t < n; t++) if (score[t]! > score[end]!) end = t;
  const cells: number[] = [];
  for (let t = end; t >= 0; t = back[t]!) cells.push(t);
  cells.reverse();
  return cells.map((c) => refine(env, c) * stepSec);
}

/** The envelope smoothed by a Gaussian of width period/32 (cells), as the beat trackers score it. */
function smooth(env: Float32Array, periodCells: number): Float64Array {
  const n = env.length;
  const sigma = Math.max(1, periodCells / 32);
  const half = Math.ceil(3 * sigma);
  const kernel = Array.from({ length: 2 * half + 1 }, (_, i) => Math.exp(-0.5 * ((i - half) / sigma) ** 2));
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = -half; k <= half; k++) if (i + k >= 0 && i + k < n) s += env[i + k]! * kernel[k + half]!;
    out[i] = s;
  }
  return out;
}

/** Sub-grid placement of a beat at cell c: the peak of the raw envelope within ±2 cells. */
function refine(env: Float32Array, c: number): number {
  let p = c;
  for (let k = c - 2; k <= c + 2; k++) if (k >= 0 && k < env.length && env[k]! > env[p]!) p = k;
  const a = env[p - 1] ?? 0;
  const b = env[p]!;
  const d = env[p + 1] ?? 0;
  const den = a - 2 * b + d;
  return p + (den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - d)) / den)) : 0);
}

/**
 * The local beat period (video seconds) around each moment, from beats found freely: the median
 * gap between beats within ±`spanSec`, ignoring gaps far from the overall period (a skipped beat).
 */
export function localPeriod(beats: readonly number[], periodSec: number, spanSec = 4): (sec: number) => number {
  const gaps = beats.slice(1).map((b, i) => ({ at: (b + beats[i]!) / 2, g: b - beats[i]! })).filter((x) => x.g > 0.75 * periodSec && x.g < 1.33 * periodSec);
  const cache = new Map<number, number>();
  return (sec: number): number => {
    const key = Math.round(sec * 2);
    let v = cache.get(key);
    if (v === undefined) {
      const near = gaps.filter((x) => Math.abs(x.at - key / 2) <= spanSec).map((x) => x.g);
      v = near.length >= 3 ? median(near) : periodSec;
      cache.set(key, v);
    }
    return v;
  };
}

/**
 * Places every tab beat in the video, in order, none skipped (ROADMAP Phase 8): dynamic
 * programming over (tab beat, time). Beat i+1 comes 0.7–1.4 × its expected gap after beat i, the
 * expected gap being the local beat period (`periodAt`, from the free beats) scaled by the tab
 * beat's length; gaps away from it are penalised (`tightness`). Onsets score, and on the tab's
 * downbeats the bass rise scores too. Beat 0 is within half a beat of `startSec`. Returns the
 * video time of each beat placed (fewer than the tab's if the sound ends first).
 */
/** How much a chord change counts on beat 1 (against onsets and bass, z-scored alike). */
const CHORD_WEIGHT = 1;

/** Cells in a break: the onset strength within ±w cells is under 30% of the music's typical. */
function quietCells(flux: Float32Array, w: number): Uint8Array {
  const n = flux.length;
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i]! + flux[i]!;
  const mean = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - w);
    const b = Math.min(n, i + w + 1);
    mean[i] = (pre[b]! - pre[a]!) / (b - a);
  }
  const typical = median(Array.from(mean).filter((x) => x > 0.05));
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = mean[i]! < 0.3 * typical ? 1 : 0;
  return out;
}

export function alignTab(env: Envelope, tab: readonly TabBeat[], startSec: number, periodAt: (sec: number) => number, tightness = 400): number[] {
  const n = env.flux.length;
  const step = env.stepSec;
  const gaps = tab.slice(1).map((b, i) => b.tSec - tab[i]!.tSec);
  const tabBeat = median(gaps.filter((g) => g > 0));
  const P = periodAt(startSec) / step;
  const flux = smooth(env.flux, P);
  const low = smooth(env.low, P);
  const chord = chordChange(env, P * step);
  // Beat 1 scores the bass rise and the chord change too.
  const score = (i: number, c: number): number => flux[c]! + (tab[i]!.beat === 0 ? 0.5 * low[c]! + CHORD_WEIGHT * Math.max(0, chord[c]!) : 0);
  // In a break (hardly any onsets for a beat around), the gap rule is loose: the beats after it
  // find their own place (and beat 1) from the music that follows, not from the count before.
  const quiet = quietCells(env.flux, Math.round(P));
  // The expected gap (cells) before a beat at cell c, for a tab gap of `rel` typical beats.
  const periodCells = new Float64Array(n);
  let pMin = Infinity;
  let pMax = 0;
  for (let c = 0; c < n; c++) {
    const p = periodAt(c * step) / step;
    periodCells[c] = p;
    pMin = Math.min(pMin, p);
    pMax = Math.max(pMax, p);
  }

  const h = Math.max(1, Math.round(P / 2));
  const c0 = Math.round(startSec / step);
  let lo = Math.max(0, c0 - h);
  let hi = Math.min(n - 1, c0 + h);
  if (lo > hi) return [];
  let prev = new Float64Array(hi - lo + 1);
  for (let c = lo; c <= hi; c++) prev[c - lo] = score(0, c);
  const los = [lo];
  const backs: Uint16Array[] = [new Uint16Array(0)];
  for (let i = 1; i < tab.length; i++) {
    const rel = gaps[i - 1]! > 0 ? gaps[i - 1]! / tabBeat : 1;
    const nlo = lo + Math.max(1, Math.ceil(0.7 * rel * pMin));
    const nhi = Math.min(n - 1, hi + Math.floor(1.4 * rel * pMax));
    if (nlo > nhi) break;
    const cur = new Float64Array(nhi - nlo + 1);
    const back = new Uint16Array(nhi - nlo + 1);
    for (let c = nlo; c <= nhi; c++) {
      const g = Math.max(1, rel * periodCells[c]!);
      let best = -Infinity;
      let arg = 0;
      const gMin = Math.max(1, Math.ceil(0.7 * g));
      const gMax = Math.max(gMin, Math.floor(1.4 * g));
      const uFrom = Math.max(lo, c - gMax);
      const uTo = Math.min(hi, c - gMin);
      for (let u = uFrom; u <= uTo; u++) {
        const v = prev[u - lo]! - (quiet[c] ? 0.05 : 1) * tightness * Math.log((c - u) / g) ** 2;
        if (v > best) {
          best = v;
          arg = c - u;
        }
      }
      cur[c - nlo] = best + score(i, c);
      back[c - nlo] = arg;
    }
    prev = cur;
    lo = nlo;
    hi = nhi;
    los.push(lo);
    backs.push(back);
  }
  // Back from the best placement of the last beat placed.
  let c = lo;
  for (let k = lo; k <= hi; k++) if (prev[k - lo]! > prev[c - lo]!) c = k;
  const cells: number[] = [];
  for (let i = los.length - 1; i >= 0; i--) {
    cells.push(c);
    if (i > 0) c -= backs[i]![c - los[i]!]!;
  }
  cells.reverse();
  return cells.map((x) => refine(env.flux, x) * step);
}

// --- Lining the tab up with the beats

/** One of the tab's beats, in performed order. */
export interface TabBeat {
  bar: number;
  beat: number;
  /** Where the beat is in the tab (tab seconds). */
  tSec: number;
}

export interface AutoMapResult {
  /** The video time of each tab beat from the first, in order (as many as the music holds). */
  times: number[];
  /** The beat period found, in video seconds. */
  periodSec: number;
  /** Video time where the music was found to start and end. */
  musicStartSec: number;
  musicEndSec: number;
  /** How clearly the downbeats stood out (0 = not at all). */
  downbeatContrast: number;
  /** All beats found (video seconds), for the report. */
  beats: number[];
  /** Bars where hardly anything sounds on the beats (a break): shown as problems to check. */
  quietBars: number[];
  /** The first bar after each break (a new section: smoothing doesn't cross it). */
  breaks: number[];
}

const peakNear = (x: Float32Array, i: number): number => Math.max(x[i - 1] ?? 0, x[i] ?? 0, x[i + 1] ?? 0, x[i - 2] ?? 0, x[i + 2] ?? 0);

/**
 * The whole analysis: tempo near `expectedBeatSec` (the tab's typical beat in tab seconds), the
 * beats, and the tab's beats (`tab`, performed order) placed on them.
 */
export function autoMap(env: Envelope, tab: readonly TabBeat[], expectedBeatSec: number, tightness = 400): AutoMapResult | null {
  if (tab.length < 4) return null;
  const periodSec = estimatePeriod(env.flux, env.stepSec, expectedBeatSec);
  const beats = trackBeats(env.flux, env.stepSec, periodSec);
  if (beats.length < 8) return null;
  const cell = (t: number): number => Math.round(t / env.stepSec);
  const lowS = beats.map((t) => peakNear(env.low, cell(t)));
  // How much sound starts on each beat: overall rise plus bass rise (a kick shows mostly in the bass).
  const strength = beats.map((t, j) => peakNear(env.flux, cell(t)) + lowS[j]!);
  const m = median(strength);
  // Where the music is: a beat with sound, starting 4 beats in a row with a fair share of the
  // typical strength (and the same backwards for the end).
  const run = (j: number): number => (strength[j]! + (strength[j + 1] ?? 0) + (strength[j + 2] ?? 0) + (strength[j + 3] ?? 0)) / 4;
  let j0 = 0;
  while (j0 < beats.length - 4 && (strength[j0]! < 0.3 * m || run(j0) < 0.5 * m)) j0++;
  let j1 = beats.length - 1;
  while (j1 > j0 + 4 && (strength[j1]! < 0.3 * m || run(j1 - 3) < 0.5 * m)) j1--;

  // Accent per beat: the bass rise (kick and bass notes land on beat 1 most) and the chord
  // change, z-scored over the music.
  const chord = chordChange(env, periodSec);
  const acc = beats.map((t, j) => lowS[j]! + CHORD_WEIGHT * Math.max(0, peakNear(chord, cell(t))));
  const inMusic = acc.slice(j0, j1 + 1);
  const mu = inMusic.reduce((s, v) => s + v, 0) / inMusic.length;
  const sd = Math.sqrt(inMusic.reduce((s, v) => s + (v - mu) ** 2, 0) / inMusic.length) || 1;
  const z = acc.map((v) => (v - mu) / sd);

  // Typical beats per bar, for the candidate range.
  const perBar = new Map<number, number>();
  for (const b of tab) perBar.set(b.bar, (perBar.get(b.bar) ?? 0) + 1);
  const B = Math.max(1, Math.round(median([...perBar.values()])));
  const span = Math.min(tab.length, 32 * B);
  const accentScore = (k: number): number => {
    let down = 0;
    let nd = 0;
    let other = 0;
    let no = 0;
    let quietRun = 0;
    for (let i = 0; i < span && k + i <= j1; i++) {
      // Only up to the first break: after one, beat 1 may fall elsewhere in the count.
      quietRun = strength[k + i]! < 0.25 * m ? quietRun + 1 : 0;
      if (quietRun >= B) break;
      if (tab[i]!.beat === 0) {
        down += z[k + i]!;
        nd++;
      } else {
        other += z[k + i]!;
        no++;
      }
    }
    return (nd ? down / nd : 0) - (no ? other / no : 0);
  };
  const first = Math.max(0, j0 - B);
  const last = Math.min(j1 - 4, j0 + 2 * B);
  const scores: { k: number; s: number }[] = [];
  for (let k = first; k <= last; k++) scores.push({ k, s: accentScore(k) });
  if (!scores.length) return null;
  const best = scores.reduce((a, b) => (b.s > a.s ? b : a));
  // The earliest start (not before the music, give or take a beat) that fits nearly as well.
  const pick = scores.find((c) => c.k >= j0 - 1 && c.s >= best.s - 0.25 * Math.abs(best.s) && (c.k - best.k) % B === 0) ?? best;
  const k = pick.k;
  // The free beats found the tempo and bar 1; now every tab beat is placed in order, so a beat
  // can't be skipped (the free tracker slipped a beat twice on Father Christmas).
  const count = Math.min(tab.length, j1 - k + 1);
  const times = alignTab(env, tab.slice(0, count), beats[k]!, localPeriod(beats, periodSec), tightness);
  // Breaks: bars where most beats have hardly any onset. The bar after a break starts a section.
  const beatStrength = times.map((t) => peakNear(env.flux, cell(t)) + peakNear(env.low, cell(t)));
  const typical = median(beatStrength);
  const quietBeat = new Map<number, number[]>();
  times.forEach((_, i) => {
    const b = tab[i]!.bar;
    const q = quietBeat.get(b) ?? [0, 0];
    q[0]! += beatStrength[i]! < 0.25 * typical ? 1 : 0;
    q[1]! += 1;
    quietBeat.set(b, q);
  });
  const quietBars = [...quietBeat].filter(([, q]) => q[0]! * 2 >= q[1]! && q[1]! > 0).map(([b]) => b).sort((a, b) => a - b);
  const breaks = quietBars.filter((b) => !quietBars.includes(b + 1) && quietBeat.has(b + 1)).map((b) => b + 1);
  return { times, periodSec, musicStartSec: beats[j0]!, musicEndSec: beats[j1]!, downbeatContrast: best.s, beats, quietBars, breaks };
}

// --- Checking against a tapped map

export interface MapComparison {
  /** Auto-map's bar b lines up with your bar b + barShift (0 when it found the same bar 1). */
  barShift: number;
  /** Bars compared. */
  n: number;
  /** Median of (auto − yours), ms: a steady offset (capture delay, or how you tap). */
  medianMs: number;
  /** Median distance from that offset, ms: how closely the bars agree apart from it. */
  spreadMs: number;
  /** Share of bars within 30 ms of yours after removing the offset. */
  within30: number;
}

/** Compares bar starts (beat 0 anchors) of two maps, trying bar shifts of up to ±8. */
export function compareDownbeats(auto: readonly Anchor[], mine: readonly Anchor[]): MapComparison | null {
  const a = new Map(auto.filter((x) => x.beat === 0).map((x) => [x.bar, x.vSec]));
  const b = new Map(mine.filter((x) => x.beat === 0 && x.flag !== 'order').map((x) => [x.bar, x.vSec]));
  let best: MapComparison | null = null;
  for (let shift = -8; shift <= 8; shift++) {
    const d: number[] = [];
    for (const [bar, v] of a) {
      const w = b.get(bar + shift);
      if (w !== undefined) d.push(v - w);
    }
    if (d.length < 4) continue;
    const med = median(d);
    const dev = d.map((x) => Math.abs(x - med));
    const c: MapComparison = {
      barShift: shift,
      n: d.length,
      medianMs: Math.round(med * 1000),
      spreadMs: Math.round(median(dev) * 1000),
      within30: dev.filter((x) => x <= 0.03).length / d.length,
    };
    // Prefer the shift where the bars agree best (small offset and spread).
    const cost = (x: MapComparison): number => Math.abs(x.medianMs) + 2 * x.spreadMs;
    if (!best || cost(c) < cost(best)) best = c;
  }
  return best;
}
