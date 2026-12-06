// The performed timeline of a tab: bar and beat start times in tab seconds (100% speed), in
// playback order. Built from the engine's bar scan (INVESTIGATION.md Q2). Pure: no DOM, no UG
// specifics beyond plain numbers.
//
// Bars: the scan's "next bar" step skips bars with no notes (a multi-bar rest block, and an empty
// bar after it), so one scanned span can hold several bars. Such a span is split into bars of a
// length the song uses elsewhere.
// Beats: the engine has no beat step we can use (its "next bit" step moves note by note), so the
// beat length comes from the tempo if known, otherwise from the bar lengths: the beat that divides
// (nearly) every bar evenly and is closest to 120 bpm.

export interface TimelineBar {
  /** Performed bar index, 0-based. */
  index: number;
  startSec: number;
  durSec: number;
  /** Beat start times; beats[0] is the bar start. */
  beats: number[];
  /** The bar isn't a whole number of beats: only its downbeat is reliable. */
  beatsUneven: boolean;
  /** This bar came from splitting a longer scanned span (bars the scan skipped). */
  split: boolean;
}

export interface Timeline {
  bars: TimelineBar[];
  endSec: number;
  /** Beat length in tab seconds, or null if unknown (then bars have only a downbeat). */
  beatSec: number | null;
  beatSource: 'tempo' | 'bar lengths' | null;
  /** Things the user or Claude should know: shown in diagnostics. */
  problems: string[];
}

export interface TimelineInput {
  /** Bar start times in the order the scan produced them. */
  barStarts: readonly number[];
  /** The score's end in tab seconds, if known. */
  endSec?: number | null;
  /** The tempo (quarter notes per minute), if known. */
  tempoBpm?: number | null;
}

/** Two scan times closer than this are the same point. */
const SAME_SEC = 0.005;
/** A bar this many times longer than its neighbours holds bars the scan skipped. */
const SPLIT_RATIO = 1.8;
const MAX_BEATS = 16;
/** A bar length within this fraction of a whole number of beats counts as whole. */
const BEAT_FIT = 0.06;
/** Beat lengths tried when inferring: 40–240 bpm. */
const MIN_BEAT_SEC = 0.25;
const MAX_BEAT_SEC = 1.5;
/** Share of bars that must be whole numbers of the inferred beat. */
const INFER_MIN_SHARE = 0.9;

const fmt = (s: number): string => `${s.toFixed(2)} s`;

function median(values: number[]): number {
  if (values.length === 0) return NaN;
  const v = [...values].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
}

/** Sorted, de-duplicated copy, plus a note for each place the input went backwards. */
function clean(times: readonly number[], what: string, problems: string[]): number[] {
  for (let i = 1; i < times.length; i++) {
    if (times[i]! < times[i - 1]! - SAME_SEC) {
      problems.push(`The ${what} scan went backwards at step ${i} (${fmt(times[i - 1]!)} → ${fmt(times[i]!)}): it may follow the written order, not the performed one.`);
      break;
    }
  }
  const sorted = times.filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
  const out: number[] = [];
  for (const t of sorted) if (out.length === 0 || t - out[out.length - 1]! > SAME_SEC) out.push(t);
  return out;
}

/** Bar lengths the song uses, most common first (lengths within 2% are one group). */
export function commonLengths(durs: readonly number[]): number[] {
  const groups: { sum: number; n: number }[] = [];
  for (const d of durs) {
    if (!(d > 0)) continue;
    const g = groups.find((x) => Math.abs(d - x.sum / x.n) <= 0.02 * (x.sum / x.n));
    if (g) {
      g.sum += d;
      g.n++;
    } else groups.push({ sum: d, n: 1 });
  }
  return groups.sort((a, b) => b.n - a.n).map((g) => g.sum / g.n);
}

const fitsWhole = (d: number, unit: number): boolean => {
  const n = Math.round(d / unit);
  return n >= 1 && Math.abs(d - n * unit) <= BEAT_FIT * unit;
};

/** The beat length that divides (nearly) every bar evenly and is closest to 120 bpm, or null. */
export function inferBeatSec(durs: readonly number[]): number | null {
  const lengths = durs.filter((d) => d > 0);
  const main = commonLengths(lengths)[0];
  if (main === undefined) return null;
  let best: number | null = null;
  for (let n = 1; n <= MAX_BEATS; n++) {
    const p = main / n;
    if (p < MIN_BEAT_SEC || p > MAX_BEAT_SEC) continue;
    const share = lengths.filter((d) => fitsWhole(d, p)).length / lengths.length;
    if (share < INFER_MIN_SHARE) continue;
    if (best === null || Math.abs(Math.log(p / 0.5)) < Math.abs(Math.log(best / 0.5))) best = p;
  }
  return best;
}

export function buildTimeline(input: TimelineInput): Timeline {
  const problems: string[] = [];
  const starts = clean(input.barStarts, 'bar', problems);
  if (starts.length === 0) {
    return { bars: [], endSec: input.endSec ?? 0, beatSec: null, beatSource: null, problems: [...problems, 'The bar scan found no bars.'] };
  }

  // Durations; the last bar runs to the score's end if that is known.
  const durs = starts.map((s, i) => (i + 1 < starts.length ? starts[i + 1]! - s : NaN));
  const typical = median(durs.filter(Number.isFinite));
  let endSec = input.endSec ?? NaN;
  const last = starts[starts.length - 1]!;
  if (!(endSec > last + SAME_SEC)) {
    if (Number.isFinite(input.endSec)) problems.push(`The score ends (${fmt(input.endSec!)}) before the last scanned bar (${fmt(last)}).`);
    else problems.push('The score length is unknown: the last bar is assumed to be a typical bar.');
    endSec = last + (Number.isFinite(typical) ? typical : 2);
  }
  durs[durs.length - 1] = endSec - last;

  // Spans holding skipped bars: split into the local bar length, or else another length the song uses.
  const common = commonLengths(durs);
  const spans: { startSec: number; durSec: number; split: boolean }[] = [];
  starts.forEach((s, i) => {
    const d = durs[i]!;
    const around = durs.slice(Math.max(0, i - 4), i).concat(durs.slice(i + 1, i + 5)).filter(Number.isFinite);
    const local = median(around);
    if (Number.isFinite(local) && local > 0 && d >= SPLIT_RATIO * local) {
      const unit = [local, ...common].find((c) => c > 0 && d >= SPLIT_RATIO * c && Math.abs(d - Math.round(d / c) * c) <= 0.03 * c);
      if (unit !== undefined) {
        const n = Math.round(d / unit);
        for (let k = 0; k < n; k++) spans.push({ startSec: s + (k * d) / n, durSec: d / n, split: true });
        problems.push(`${fmt(s)}–${fmt(s + d)} held ${n} bars the scan skipped (rests); split into ${n} bars of ${fmt(d / n)}.`);
        return;
      }
      problems.push(`The bar at ${fmt(s)} is unusually long (${fmt(d)}).`);
    }
    spans.push({ startSec: s, durSec: d, split: false });
  });

  // Beats.
  let beatSec: number | null = null;
  let beatSource: Timeline['beatSource'] = null;
  if (input.tempoBpm && input.tempoBpm > 0) {
    beatSec = 60 / input.tempoBpm;
    beatSource = 'tempo';
  } else {
    beatSec = inferBeatSec(spans.map((s) => s.durSec));
    if (beatSec !== null) beatSource = 'bar lengths';
    else problems.push('No tempo, and the bar lengths fit no common beat: only downbeats are known.');
  }
  let uneven = 0;
  const bars = spans.map((span, index): TimelineBar => {
    const whole = beatSec !== null && fitsWhole(span.durSec, beatSec);
    if (!whole) {
      if (beatSec !== null) uneven++;
      return { index, ...span, beats: [span.startSec], beatsUneven: beatSec !== null };
    }
    const n = Math.min(MAX_BEATS, Math.round(span.durSec / beatSec!));
    return { index, ...span, beats: Array.from({ length: n }, (_, k) => span.startSec + (k * span.durSec) / n), beatsUneven: false };
  });
  if (uneven) problems.push(`${uneven} bar(s) aren't a whole number of beats: only their downbeat is used.`);
  return { bars, endSec, beatSec, beatSource, problems };
}

export interface TimelinePlace {
  bar: number;
  beat: number;
  beatsInBar: number;
  /** 0–1 through the bar. */
  barFrac: number;
  /** τ is before the first bar (count-in, pickup) or after the end. */
  outside: 'before' | 'after' | null;
}

/** Index of the last element with value(el) ≤ x, or -1. */
function lastAtOrBefore<T>(items: readonly T[], x: number, value: (el: T) => number): number {
  let lo = 0;
  let hi = items.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (value(items[mid]!) <= x) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** Where τ falls in the timeline. */
export function locate(t: Timeline, tauSec: number): TimelinePlace | null {
  if (t.bars.length === 0) return null;
  const i = lastAtOrBefore(t.bars, tauSec + 1e-9, (b) => b.startSec);
  if (i < 0) return { bar: 0, beat: 0, beatsInBar: t.bars[0]!.beats.length, barFrac: 0, outside: 'before' };
  const bar = t.bars[i]!;
  const after = tauSec >= t.endSec;
  const beat = Math.max(0, lastAtOrBefore(bar.beats, tauSec + 1e-9, (b) => b));
  const barFrac = Math.min(1, Math.max(0, (tauSec - bar.startSec) / bar.durSec));
  return { bar: i, beat, beatsInBar: bar.beats.length, barFrac, outside: after ? 'after' : null };
}

export interface BeatTime {
  sec: number;
  bar: number;
  beat: number;
}

/** Beats with fromSec < sec ≤ toSec, in order (for the metronome). */
export function beatsInRange(t: Timeline, fromSec: number, toSec: number): BeatTime[] {
  const out: BeatTime[] = [];
  if (toSec <= fromSec) return out;
  let i = Math.max(0, lastAtOrBefore(t.bars, fromSec, (b) => b.startSec));
  for (; i < t.bars.length; i++) {
    const bar = t.bars[i]!;
    if (bar.startSec > toSec) break;
    bar.beats.forEach((sec, beat) => {
      if (sec > fromSec && sec <= toSec) out.push({ sec, bar: i, beat });
    });
  }
  return out;
}
