// Tab-master playback (PRODUCT.md §5.5, §6.3): UG's player is the clock, and the video is steered
// to follow it. Pure and deterministic: each tick gets the tab and video state with their wall
// time and returns the commands to send to the video, so it can be tested with simulated clocks.
//
// - The sync curve maps tab time τ to video time through the map's anchors (linear between them).
// - Feed-forward rate r_ff = s · k: the tab's measured rate times the stretch of the current span.
// - A proportional correction removes the error over the horizon, at most ±4% on top of r_ff.
// - Errors over the seek threshold (or a jump of the tab) mean a hard seek: the video is paused,
//   seeked a little ahead ("cued") and started as the tab gets there (see SyncEngine).
// - The tab starting to play starts the video; the tab pausing pauses it. Each is done once per
//   tab change, so pausing the video yourself isn't fought.

import { increasingSubset, slotsFor, type SyncMap } from './syncmap';
import type { Timeline } from './timeline';

// --- The sync curve

export interface CurvePoint {
  tSec: number;
  vSec: number;
}

export interface CurveReading {
  /** Video seconds for this tab time (extrapolated outside the anchors). */
  vSec: number;
  /** Video seconds per tab second here. */
  k: number;
  range: 'before' | 'in' | 'after';
  /** Inside a bar marked unsynced: follow at the feed-forward rate only. */
  unsynced: boolean;
}

/** Stretches outside this range are treated as mistakes in the map and clamped (a recording is never half or double the tab's tempo). */
const K_MIN = 0.5;
const K_MAX = 2;
const clampK = (k: number): number => (Number.isFinite(k) ? Math.min(K_MAX, Math.max(K_MIN, k)) : 1);

/** How many spans at each end set the stretch used outside the anchors. */
const EDGE_SPANS = 8;

export class SyncCurve {
  /** Stretch before the first and after the last anchor: the median over the nearest spans, so one off tap can't set it. */
  private readonly kBefore: number;
  private readonly kAfter: number;

  private constructor(
    readonly points: readonly CurvePoint[],
    private readonly unsyncedSpans: readonly (readonly [number, number])[],
  ) {
    const ks = points.slice(1).map((p, i) => (p.vSec - points[i]!.vSec) / (p.tSec - points[i]!.tSec));
    const median = (xs: number[]): number => {
      const s = [...xs].sort((a, b) => a - b);
      const n = s.length;
      return n === 0 ? 1 : n % 2 ? s[n >> 1]! : (s[n / 2 - 1]! + s[n / 2]!) / 2;
    };
    this.kBefore = clampK(median(ks.slice(0, EDGE_SPANS)));
    this.kAfter = clampK(median(ks.slice(-EDGE_SPANS)));
  }

  /** Null when the map has fewer than two usable anchors. */
  static fromMap(map: Pick<SyncMap, 'anchors' | 'tapMode' | 'unsyncedBars'>, timeline: Timeline): SyncCurve | null {
    const tOf = new Map(slotsFor(timeline, map.tapMode).map((s) => [`${s.bar}:${s.beat}`, s.tSec]));
    const unsynced = new Set(map.unsyncedBars);
    const points: CurvePoint[] = [];
    for (const a of map.anchors) {
      const tSec = tOf.get(`${a.bar}:${a.beat}`);
      if (tSec === undefined || unsynced.has(a.bar) || !Number.isFinite(a.vSec)) continue;
      points.push({ tSec, vSec: a.vSec });
    }
    points.sort((a, b) => a.tSec - b.tSec);
    const unique = points.filter((p, i) => i === 0 || p.tSec > points[i - 1]!.tSec);
    // The video must never be steered backwards: drop anchors that break the order (the editor
    // flags them), keeping the longest run that moves forward in both tab and video time.
    const forward = increasingSubset(unique.map((p) => p.vSec));
    const dedup = unique.filter((_, i) => forward[i]);
    if (dedup.length < 2) return null;
    const spans = timeline.bars.filter((b) => unsynced.has(b.index)).map((b) => [b.startSec, b.startSec + b.durSec] as const);
    return new SyncCurve(dedup, spans);
  }

  static fromPoints(points: CurvePoint[]): SyncCurve {
    return new SyncCurve([...points].sort((a, b) => a.tSec - b.tSec), []);
  }

  /** The other way: the tab time for a video time (the curve only moves forward, so this is unique). */
  tAt(vSec: number): number {
    const p = this.points;
    if (vSec <= p[0]!.vSec) return p[0]!.tSec + (vSec - p[0]!.vSec) / this.kBefore;
    const last = p[p.length - 1]!;
    if (vSec >= last.vSec) return last.tSec + (vSec - last.vSec) / this.kAfter;
    let lo = 0;
    let hi = p.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (p[mid]!.vSec <= vSec) lo = mid;
      else hi = mid - 1;
    }
    const a = p[lo]!;
    const b = p[lo + 1]!;
    return a.tSec + (vSec - a.vSec) / clampK((b.vSec - a.vSec) / (b.tSec - a.tSec));
  }

  at(tSec: number): CurveReading {
    const p = this.points;
    const unsynced = this.unsyncedSpans.some(([a, b]) => tSec >= a && tSec < b);
    // The span holding tSec: the last point at or before it (clamped to the first and last span).
    let lo = 0;
    let hi = p.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (p[mid]!.tSec <= tSec) lo = mid;
      else hi = mid - 1;
    }
    const a = p[lo]!;
    const b = p[lo + 1]!;
    const range = tSec < p[0]!.tSec ? 'before' : tSec > p[p.length - 1]!.tSec ? 'after' : 'in';
    // Outside the anchors, extrapolate from the end anchor with the typical stretch near that end.
    if (range === 'before') return { vSec: a.vSec + (tSec - a.tSec) * this.kBefore, k: this.kBefore, range, unsynced };
    if (range === 'after') return { vSec: b.vSec + (tSec - b.tSec) * this.kAfter, k: this.kAfter, range, unsynced };
    const k = clampK((b.vSec - a.vSec) / (b.tSec - a.tSec));
    return { vSec: a.vSec + (tSec - a.tSec) * k, k, range, unsynced };
  }
}

// --- The engine

export type OutOfRange = 'extrapolate' | 'pause';

export interface EngineParams {
  /** Seconds over which the correction removes an error (H). */
  horizonSec: number;
  /** The correction's limit, as a fraction of the feed-forward rate (c). */
  maxCorrection: number;
  rateMin: number;
  rateMax: number;
  /** A larger error means a hard seek. */
  seekThresholdSec: number;
  /** Right after a start, the threshold is this (let the rate fix a small miss instead of seeking again). */
  settleThresholdSec: number;
  settleMs: number;
  /** Only send a rate that differs from the last one sent by more than this… */
  minRateStep: number;
  /** …and no more often than this. */
  minRateIntervalMs: number;
  /** A seek or play that hasn't finished after this long is given up. */
  seekTimeoutMs: number;
  /** The first guesses at how long a seek, and starting to play, take (both are learnt). */
  initialSeekLatencyMs: number;
  initialPlayLatencyMs: number;
  /** A paused video up to this far ahead of the tab (wall seconds) is waited for instead of seeked. */
  maxWaitSec: number;
  /** How often step() is called (for timing play between ticks). */
  tickMs: number;
  /** A paused video up to this far behind is just started (the rest is left to the rate); more means a cue. */
  playNowSec: number;
  outOfRange: OutOfRange;
  /** Added to the target video time: positive puts the video earlier (for audio that arrives late). */
  avOffsetMs: number;
}

export const DEFAULT_ENGINE: EngineParams = {
  horizonSec: 3,
  maxCorrection: 0.04,
  rateMin: 0.25,
  rateMax: 2,
  seekThresholdSec: 0.15,
  settleThresholdSec: 0.4,
  settleMs: 1500,
  minRateStep: 0.002,
  minRateIntervalMs: 100,
  seekTimeoutMs: 4000,
  initialSeekLatencyMs: 250,
  initialPlayLatencyMs: 50,
  maxWaitSec: 1,
  playNowSec: 0.03,
  tickMs: 50,
  outOfRange: 'extrapolate',
  avOffsetMs: 0,
};

export interface TabInput {
  tauSec: number;
  playing: boolean;
  /** Measured tab seconds per wall second while playing (the speed setting while paused). */
  rate: number;
  /** Changes at every jump, play/pause and speed change. */
  epoch: number;
}

export interface VideoInput {
  /** Video time at the tick's wall time. */
  vSec: number;
  paused: boolean;
  buffering: boolean;
  ad: boolean;
  durationSec: number | null;
  /** Wall time of the video's last `seeked` event (−Infinity if none). */
  seekedWallMs: number;
}

/** `play` may carry a delay: send it that many ms later (finer than the tick). */
export type EngineCommand = { t: 'play'; delayMs?: number } | { t: 'pause' } | { t: 'seek'; vSec: number } | { t: 'setRate'; rate: number };

export type EngineState =
  | 'waiting' // UG is paused
  | 'starting' // cueing the video and starting it as the tab arrives
  | 'seeking'
  | 'following'
  | 'unsynced' // in a bar marked unsynced: feed-forward only
  | 'out-of-range' // outside the anchors, set to pause
  | 'before-video' // the tab is before the video's start
  | 'after-video' // past the video's end
  | 'video-paused' // the video was paused while UG plays (not fought)
  | 'ad';

export interface EngineStatus {
  state: EngineState;
  /** Target video time (offset applied). */
  targetSec: number;
  /** target − video, seconds (null while seeking or without a playing video). */
  errorSec: number | null;
  /** The rate last sent. */
  rate: number | null;
  feedForward: number | null;
  k: number;
  range: CurveReading['range'];
  seeks: number;
  seekLatencyMs: number;
  playLatencyMs: number;
}

export interface EngineTick {
  commands: EngineCommand[];
  status: EngineStatus;
}

/**
 * How a start or a re-sync works ("cueing"): the video is paused and seeked a little ahead of the
 * tab, and once the seek is done, play is sent just as the tab reaches that point (early by the
 * learnt play latency). So the landing doesn't depend on how long the seek takes, which varies a
 * lot on YouTube. A paused video that is already just ahead of the tab is simply waited for.
 */
export class SyncEngine {
  private params: EngineParams;
  private lastTabEpoch: number | null = null;
  private lastTabPlaying = false;
  /** A seek in flight (the video is paused at the cue). */
  private seekSent: number | null = null;
  /** Cues since the video last started: a safety net against cueing forever. */
  private cuesInRow = 0;
  /** Play sent, waiting for the video to run. */
  private playSent: number | null = null;
  /** Cueing: the engine paused the video and will start it (as opposed to you pausing it). */
  private cueing = false;
  /** After a start: the errors seen 0.3–0.8 s in, to learn the play latency from. */
  private learn: { from: number; to: number; errs: number[] } | null = null;
  private lastStartMs = -Infinity;
  private lastRate: number | null = null;
  private lastRateMs = -Infinity;
  private seekLatencyMs: number;
  private playLatencyMs: number;
  private seekCount = 0;
  /** The tab epoch the engine last acted on while the tab played. */
  private startedEpoch: number | null = null;
  /** Just created or reset: a paused tab then isn't a change (don't move the video you may be editing with). */
  private fresh = true;

  constructor(
    private curve: SyncCurve,
    params: Partial<EngineParams> = {},
  ) {
    this.params = { ...DEFAULT_ENGINE, ...params };
    this.seekLatencyMs = this.params.initialSeekLatencyMs;
    this.playLatencyMs = this.params.initialPlayLatencyMs;
  }

  setCurve(curve: SyncCurve): void {
    this.curve = curve;
  }

  setParams(params: Partial<EngineParams>): void {
    this.params = { ...this.params, ...params };
  }

  get seeks(): number {
    return this.seekCount;
  }

  /** Forget the tab state, so the next tick acts as if the tab just changed (e.g. after turning following back on). */
  reset(): void {
    this.lastTabEpoch = null;
    this.seekSent = null;
    this.playSent = null;
    this.cueing = false;
    this.cuesInRow = 0;
    this.learn = null;
    this.startedEpoch = null;
    this.lastRate = null;
    this.fresh = true;
  }

  step(wallMs: number, tab: TabInput, video: VideoInput): EngineTick {
    const P = this.params;
    const cmds: EngineCommand[] = [];
    const reading = this.curve.at(tab.tauSec);
    const target = reading.vSec + P.avOffsetMs / 1000;
    const tabChanged = tab.epoch !== this.lastTabEpoch && !(this.fresh && !tab.playing);
    this.fresh = false;
    const becamePaused = tabChanged && !tab.playing && this.lastTabPlaying;
    this.lastTabEpoch = tab.epoch;
    this.lastTabPlaying = tab.playing;
    const rff = tab.playing ? Math.min(P.rateMax, Math.max(P.rateMin, tab.rate * reading.k)) : null;
    const status = (state: EngineState, errorSec: number | null = null): EngineTick => ({
      commands: cmds,
      status: {
        state,
        targetSec: target,
        errorSec,
        rate: this.lastRate,
        feedForward: rff,
        k: reading.k,
        range: reading.range,
        seeks: this.seekCount,
        seekLatencyMs: this.seekLatencyMs,
        playLatencyMs: this.playLatencyMs,
      },
    });
    const setRate = (r: number, force = false): void => {
      if (!force && this.lastRate !== null && (Math.abs(r - this.lastRate) <= P.minRateStep || wallMs - this.lastRateMs < P.minRateIntervalMs)) return;
      cmds.push({ t: 'setRate', rate: r });
      this.lastRate = r;
      this.lastRateMs = wallMs;
    };
    const play = (delayMs: number): void => {
      cmds.push(delayMs > 1 ? { t: 'play', delayMs: Math.round(delayMs) } : { t: 'play' });
      this.playSent = wallMs;
      this.cueing = false;
      this.cuesInRow = 0;
    };
    /** Pause and seek ahead of the tab, by enough to finish the seek before the tab gets there. */
    const cue = (r: number): void => {
      if (!video.paused) cmds.push({ t: 'pause' });
      // Far enough ahead to finish the seek, wait a tick, and still have time to start playing
      // (without the play latency, a slow start re-cued every tick and never played).
      const leadSec = (1.5 * this.seekLatencyMs + this.playLatencyMs + 1.5 * P.tickMs + 100) / 1000;
      cmds.push({ t: 'seek', vSec: Math.max(0, target + r * leadSec) });
      this.seekSent = wallMs;
      this.cueing = true;
      this.seekCount++;
      this.cuesInRow++;
    };
    const idle = (): void => {
      this.seekSent = null;
      this.playSent = null;
      this.cueing = false;
      this.learn = null;
    };

    if (video.ad) {
      idle();
      return status('ad');
    }

    // UG paused: pause the video once; if the tab moved while paused, line the video up.
    if (!tab.playing) {
      idle();
      if (becamePaused && !video.paused) cmds.push({ t: 'pause' });
      if (tabChanged && Math.abs(target - video.vSec) > P.seekThresholdSec && target >= 0) cmds.push({ t: 'seek', vSec: target });
      this.startedEpoch = null;
      return status('waiting');
    }
    const r = rff!;
    if (tabChanged) {
      // A new tab state (start, jump, speed): anything in flight is stale.
      this.seekSent = null;
      this.playSent = null;
      setRate(r, true);
    }

    // A seek in flight: wait for it, and learn how long it took.
    if (this.seekSent !== null) {
      if (video.seekedWallMs >= this.seekSent && !video.buffering) {
        this.seekLatencyMs = Math.min(3000, Math.max(20, 0.5 * this.seekLatencyMs + 0.5 * (video.seekedWallMs - this.seekSent)));
        this.seekSent = null;
      } else if (wallMs - this.seekSent > P.seekTimeoutMs) {
        this.seekSent = null;
      } else {
        return status('starting');
      }
    }
    // Play sent: wait for the video to run.
    if (this.playSent !== null) {
      if (!video.paused && !video.buffering) {
        this.playSent = null;
        this.lastStartMs = wallMs;
        this.learn = { from: wallMs + 300, to: wallMs + 800, errs: [] };
      } else if (wallMs - this.playSent > P.seekTimeoutMs) {
        this.playSent = null;
      } else {
        return status('starting');
      }
    }

    if (reading.range !== 'in' && P.outOfRange === 'pause') {
      if (!video.paused) cmds.push({ t: 'pause' });
      idle();
      return status('out-of-range');
    }
    if (target < -r * P.maxWaitSec) {
      // The tab is well before the video starts: hold at 0 until the start comes up.
      if (!video.paused) cmds.push({ t: 'pause' });
      if (video.vSec > 0.05) cmds.push({ t: 'seek', vSec: 0 });
      this.cueing = true;
      this.startedEpoch = tab.epoch;
      return status('before-video');
    }
    if (video.durationSec !== null && target > video.durationSec) {
      if (!video.paused) cmds.push({ t: 'pause' });
      idle();
      return status('after-video');
    }

    const isNewEpoch = this.startedEpoch !== tab.epoch;
    this.startedEpoch = tab.epoch;

    if (video.paused) {
      // Paused by you (not by the engine, and UG hasn't changed since): leave it.
      if (!isNewEpoch && !this.cueing) return status('video-paused');
      this.cueing = true;
      // How far the video is ahead of where the tab will be once play takes effect.
      const gap = video.vSec - (target + (r * this.playLatencyMs) / 1000);
      // The tab gets there before the next tick: play, delayed to the moment it does.
      const nextTick = (r * P.tickMs * 1.5) / 1000;
      if (gap > nextTick && gap < r * P.maxWaitSec) return status('starting'); // the tab is coming: wait
      if (gap >= -P.playNowSec && gap <= nextTick) {
        play(Math.max(0, (gap / r) * 1000));
        return status('starting');
      }
      // Behind (e.g. resuming where it paused: playing takes a moment) or far off: cue. After a
      // few cues that didn't line up, play anyway: following while playing fixes the rest.
      if (this.cuesInRow >= 5 && gap > -1) play(0);
      else cue(r);
      return status('starting');
    }

    if (video.buffering) return status('seeking');

    const e = target - video.vSec;
    const L = this.learn;
    if (L && wallMs >= L.from) {
      if (wallMs <= L.to) L.errs.push(e);
      else {
        // A late start shows as the video behind (e > 0): start that much earlier next time.
        if (L.errs.length >= 3) {
          const mean = L.errs.reduce((a, b) => a + b, 0) / L.errs.length;
          this.playLatencyMs = Math.min(1000, Math.max(0, this.playLatencyMs + (0.6 * mean * 1000) / r));
        }
        this.learn = null;
      }
    }
    const settling = wallMs - this.lastStartMs < P.settleMs;
    const threshold = settling ? P.settleThresholdSec : P.seekThresholdSec;
    if (!reading.unsynced && Math.abs(e) > threshold) {
      cue(r);
      return status('seeking', e);
    }
    const corr = reading.unsynced ? 0 : Math.min(P.maxCorrection, Math.max(-P.maxCorrection, e / (P.horizonSec * r)));
    setRate(Math.min(P.rateMax, Math.max(P.rateMin, r * (1 + corr))));
    return status(reading.unsynced ? 'unsynced' : 'following', e);
  }
}

/**
 * The tab speed to steer by. UG's position stands still for a moment after Play (audio warm-up),
 * so the rate measured over the first second or two is far too low: use the speed setting, and
 * the measured rate only once it has settled and clearly disagrees (the engine glitch in
 * INVESTIGATION Q6, or a speed UG set before we were listening).
 */
export function feedForwardRate(playing: boolean, speed: number, measured: number, fitted: boolean, segmentAgeMs: number): number {
  if (!playing || !fitted || segmentAgeMs < 2500 || !(measured > 0)) return speed;
  return Math.abs(measured / speed - 1) > 0.15 ? measured : speed;
}
