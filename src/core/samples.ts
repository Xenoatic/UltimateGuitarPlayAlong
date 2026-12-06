/** A timestamped observation of the video clock (PRODUCT.md §6.4). */
export interface VideoClockSample {
  /** Wall-clock ms when the sample was taken. */
  wallMs: number;
  vSec: number;
  rate: number;
  paused: boolean;
}

/**
 * Video time at wall time `wallMs`, extrapolated from the last sample taken at or
 * before it (or from the first sample if `wallMs` precedes them all).
 * `samples` must be sorted by wallMs. Returns null when there are no samples.
 */
export function videoTimeAt(samples: readonly VideoClockSample[], wallMs: number): number | null {
  if (samples.length === 0) return null;
  let lo = 0;
  let hi = samples.length - 1;
  let idx = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid]!.wallMs <= wallMs) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const s = samples[idx]!;
  return s.paused ? s.vSec : s.vSec + (s.rate * (wallMs - s.wallMs)) / 1000;
}

/**
 * The rate the video really plays at: least-squares slope of video time over wall
 * time. Null with fewer than 3 samples or less than `minSpanMs` of data.
 * Feed it only samples from one steady stretch (no seeks, pauses or rate changes).
 */
export function measureRate(
  samples: readonly VideoClockSample[],
  minSpanMs = 1000,
): { rate: number; spanSec: number } | null {
  if (samples.length < 3) return null;
  const t0 = samples[0]!.wallMs;
  const spanMs = samples[samples.length - 1]!.wallMs - t0;
  if (spanMs < minSpanMs) return null;

  let meanX = 0;
  let meanY = 0;
  for (const s of samples) {
    meanX += (s.wallMs - t0) / 1000;
    meanY += s.vSec;
  }
  meanX /= samples.length;
  meanY /= samples.length;

  let sxy = 0;
  let sxx = 0;
  for (const s of samples) {
    const dx = (s.wallMs - t0) / 1000 - meanX;
    sxy += dx * (s.vSec - meanY);
    sxx += dx * dx;
  }
  return sxx === 0 ? null : { rate: sxy / sxx, spanSec: spanMs / 1000 };
}

/** Rolling, time-ordered buffer of recent samples. */
export class SampleBuffer {
  private items: VideoClockSample[] = [];

  constructor(private readonly maxAgeMs = 15_000) {}

  /** Appends a sample. Out-of-order samples are dropped; old ones expire. */
  push(sample: VideoClockSample): void {
    const last = this.items[this.items.length - 1];
    if (last && sample.wallMs < last.wallMs) return;
    this.items.push(sample);
    const cutoff = sample.wallMs - this.maxAgeMs;
    let expired = 0;
    while (expired < this.items.length && this.items[expired]!.wallMs < cutoff) expired++;
    if (expired > 0) this.items.splice(0, expired);
  }

  clear(): void {
    this.items = [];
  }

  get samples(): readonly VideoClockSample[] {
    return this.items;
  }

  videoTimeAt(wallMs: number): number | null {
    return videoTimeAt(this.items, wallMs);
  }
}
