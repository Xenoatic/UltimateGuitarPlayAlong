// The performed timeline of a tab: bar and beat start times in tab seconds (100% speed), in
// playback order. Built from the engine's bar scan and, if run, its beat scan
// (INVESTIGATION.md Q2). Pure: no DOM, no UG specifics beyond plain numbers.

export interface TimelineBar {
  /** Performed bar index, 0-based. */
  index: number;
  startSec: number;
  durSec: number;
  /** Beat start times; beats[0] is the bar start. */
  beats: number[];
  /** The beats were derived by an equal split, not scanned. */
  beatsEstimated: boolean;
  /** This bar came from splitting a longer scanned span (a collapsed multi-bar rest). */
  split: boolean;
}

export interface Timeline {
  bars: TimelineBar[];
  endSec: number;
  /** Things the user or Claude should know: shown in diagnostics. */
  problems: string[];
}

export interface TimelineInput {
  /** Bar start times in the order the scan produced them. */
  barStarts: readonly number[];
  /** Beat start times from the beat scan, if it was run. */
  beatStarts?: readonly number[] | null;
  /** The score's end in tab seconds, if known. */
  endSec?: number | null;
  /** Tempo used to estimate beats when there is no beat scan. */
  tempoBpm?: number | null;
}

/** Two scan times closer than this are the same point. */
const SAME_SEC = 0.005;
/** A bar this many times longer than its neighbours is treated as a collapsed rest. */
const SPLIT_RATIO = 1.8;
const MAX_BEATS = 16;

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

export function buildTimeline(input: TimelineInput): Timeline {
  const problems: string[] = [];
  const starts = clean(input.barStarts, 'bar', problems);
  if (starts.length === 0) return { bars: [], endSec: input.endSec ?? 0, problems: [...problems, 'The bar scan found no bars.'] };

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

  // Collapsed multi-bar rests: split a span that is a whole multiple of its neighbours.
  const spans: { startSec: number; durSec: number; split: boolean }[] = [];
  starts.forEach((s, i) => {
    const d = durs[i]!;
    const around = durs.slice(Math.max(0, i - 4), i).concat(durs.slice(i + 1, i + 5)).filter(Number.isFinite);
    const local = median(around);
    if (Number.isFinite(local) && local > 0 && d >= SPLIT_RATIO * local) {
      const n = Math.round(d / local);
      if (n >= 2 && Math.abs(d - n * local) <= 0.1 * local) {
        for (let k = 0; k < n; k++) spans.push({ startSec: s + (k * d) / n, durSec: d / n, split: true });
        problems.push(`${fmt(s)}–${fmt(s + d)} looked like a ${n}-bar rest and was split into ${n} bars.`);
        return;
      }
      problems.push(`The bar at ${fmt(s)} is unusually long (${fmt(d)}).`);
    }
    spans.push({ startSec: s, durSec: d, split: false });
  });

  const beatStarts = input.beatStarts ? clean(input.beatStarts, 'beat', problems) : null;
  const beatSec = input.tempoBpm && input.tempoBpm > 0 ? 60 / input.tempoBpm : null;
  let estimated = 0;
  const bars = spans.map((span, index): TimelineBar => {
    const end = span.startSec + span.durSec;
    if (beatStarts) {
      const inside = beatStarts.filter((b) => b >= span.startSec - SAME_SEC && b < end - SAME_SEC);
      if (inside.length > 0 && Math.abs(inside[0]! - span.startSec) <= SAME_SEC * 2) {
        return { index, ...span, beats: [span.startSec, ...inside.slice(1)], beatsEstimated: false };
      }
    }
    estimated++;
    const n = beatSec ? Math.min(MAX_BEATS, Math.max(1, Math.round(span.durSec / beatSec))) : 1;
    return { index, ...span, beats: Array.from({ length: n }, (_, k) => span.startSec + (k * span.durSec) / n), beatsEstimated: true };
  });
  if (beatStarts && estimated) problems.push(`${estimated} bar(s) had no matching beats in the beat scan; their beats are estimated.`);
  if (!beatStarts && !beatSec) problems.push('No beat scan and no tempo: only downbeats are known.');
  return { bars, endSec, problems };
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
