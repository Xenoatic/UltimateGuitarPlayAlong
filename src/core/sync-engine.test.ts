import { describe, expect, it } from 'vitest';
import { feedForwardRate, SyncCurve, SyncEngine, type EngineCommand, type EngineParams, type EngineState } from './sync-engine';
import { buildTimeline } from './timeline';
import { SYNCMAP_SCHEMA, type Anchor } from './syncmap';

// A deterministic random generator (mulberry32), so every run is the same.
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The map: 100 bars of 2 tab seconds; the video's bars are 2.1 s ± 3% each, starting at 10 s.
function makeCurve(seed = 1): SyncCurve {
  const r = rng(seed);
  const points = [];
  let v = 10;
  for (let n = 0; n <= 100; n++) {
    points.push({ tSec: 2 * n, vSec: v });
    v += 2.1 * (1 + (r() - 0.5) * 0.06);
  }
  return SyncCurve.fromPoints(points);
}

/** A simulated YouTube <video>: seeks freeze it for a while, play starts after a delay, the real rate may be a little off. */
class SimVideo {
  v = 0;
  paused = true;
  rate = 1;
  bufferUntil = -Infinity;
  seekedWallMs = -Infinity;
  ad = false;
  commands: { wallMs: number; cmd: EngineCommand }[] = [];

  constructor(
    private readonly seekMs = 250,
    private readonly playMs = 80,
    private readonly rateBias = 0,
  ) {}

  get buffering(): boolean {
    return this.now < this.bufferUntil;
  }

  now = 0;

  private delayed: { at: number; cmd: EngineCommand }[] = [];

  apply(cmd: EngineCommand): void {
    if (cmd.t === 'play' && cmd.delayMs) {
      this.delayed.push({ at: this.now + cmd.delayMs, cmd: { t: 'play' } });
      return;
    }
    this.commands.push({ wallMs: this.now, cmd });
    if (cmd.t === 'seek') {
      this.v = cmd.vSec;
      this.bufferUntil = this.now + this.seekMs;
      this.seekedWallMs = this.bufferUntil;
    } else if (cmd.t === 'play') {
      if (this.paused) {
        this.paused = false;
        this.bufferUntil = Math.max(this.bufferUntil, this.now + this.playMs);
      }
    } else if (cmd.t === 'pause') {
      this.paused = true;
    } else {
      this.rate = cmd.rate;
    }
  }

  advance(dtMs: number): void {
    const due = this.delayed.filter((d) => d.at <= this.now);
    this.delayed = this.delayed.filter((d) => d.at > this.now);
    for (const d of due) this.apply(d.cmd);
    const end = this.now + dtMs;
    if (!this.paused && !this.ad) {
      const from = Math.max(this.now, this.bufferUntil);
      if (end > from) this.v += (this.rate * (1 + this.rateBias) * (end - from)) / 1000;
    }
    this.now = end;
  }

  input(): { vSec: number; paused: boolean; buffering: boolean; ad: boolean; durationSec: number | null; seekedWallMs: number } {
    // seekedWallMs is only known once the seeked event has happened.
    return { vSec: this.v, paused: this.paused, buffering: this.buffering, ad: this.ad, durationSec: 400, seekedWallMs: this.now >= this.seekedWallMs ? this.seekedWallMs : -Infinity };
  }
}

/** A simulated UG player: τ advances at the speed while playing; readings jitter by ±3 ms. */
class SimTab {
  tau = 0;
  playing = false;
  speed = 1;
  epoch = 0;
  private readonly noise = rng(7);

  play(): void {
    this.playing = true;
    this.epoch++;
  }
  pause(): void {
    this.playing = false;
    this.epoch++;
  }
  jump(tau: number): void {
    this.tau = tau;
    this.epoch++;
  }
  setSpeed(s: number): void {
    this.speed = s;
    this.epoch++;
  }
  advance(dtMs: number): void {
    if (this.playing) this.tau += (this.speed * dtMs) / 1000;
  }
  input(): { tauSec: number; playing: boolean; rate: number; epoch: number } {
    return { tauSec: this.tau + (this.noise() - 0.5) * 0.006, playing: this.playing, rate: this.speed, epoch: this.epoch };
  }
}

interface Run {
  tab: SimTab;
  video: SimVideo;
  engine: SyncEngine;
  curve: SyncCurve;
  /** True error (target − video) per tick while both play, with the tick's time and state. */
  log: { wallMs: number; err: number; state: EngineState }[];
  /** Advance the simulation by ms, ticking the engine every 50 ms. */
  run(ms: number): void;
}

function sim(opts: { seekMs?: number; playMs?: number; rateBias?: number; params?: Partial<EngineParams> } = {}): Run {
  const curve = makeCurve();
  const tab = new SimTab();
  const video = new SimVideo(opts.seekMs, opts.playMs, opts.rateBias);
  const engine = new SyncEngine(curve, opts.params);
  const log: Run['log'] = [];
  let next = 0;
  return {
    tab,
    video,
    engine,
    curve,
    log,
    run(ms: number) {
      const end = video.now + ms;
      while (video.now < end) {
        if (video.now >= next) {
          next += 50;
          const t = engine.step(video.now, tab.input(), video.input());
          for (const c of t.commands) video.apply(c);
          if (tab.playing && !video.paused && !video.buffering) log.push({ wallMs: video.now, err: curve.at(tab.tau).vSec - video.v, state: t.status.state });
        }
        tab.advance(5);
        video.advance(5);
      }
    },
  };
}

const p95 = (xs: number[]): number => {
  const s = xs.map(Math.abs).sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(0.95 * s.length))] ?? 0;
};
const errorsAfter = (r: Run, fromMs: number, toMs = Infinity): number[] => r.log.filter((l) => l.wallMs >= fromMs && l.wallMs < toMs).map((l) => l.err);
const seeks = (r: Run): number => r.video.commands.filter((c) => c.cmd.t === 'seek').length;

describe('sync curve', () => {
  it('interpolates between anchors and extrapolates with the typical stretch', () => {
    const c = SyncCurve.fromPoints([{ tSec: 0, vSec: 10 }, { tSec: 2, vSec: 12 }, { tSec: 4, vSec: 15 }]);
    expect(c.at(1)).toMatchObject({ vSec: 11, k: 1, range: 'in' });
    expect(c.at(3).vSec).toBeCloseTo(13.5, 9);
    expect(c.at(3).k).toBeCloseTo(1.5, 9);
    // Outside: the median stretch of the spans (1 and 1.5 → 1.25).
    expect(c.at(-1)).toMatchObject({ vSec: 8.75, range: 'before' });
    expect(c.at(5)).toMatchObject({ vSec: 16.25, range: 'after' });
  });

  it('extrapolates with the typical stretch near each end, not one off tap', () => {
    // Anchors 1 s apart at k = 1, except the very first gap (a late tap: k = 0.6).
    const pts = [{ tSec: 10, vSec: 20 }, ...Array.from({ length: 12 }, (_, i) => ({ tSec: 11 + i, vSec: 20.6 + i }))];
    const c = SyncCurve.fromPoints(pts);
    expect(c.at(0).k).toBeCloseTo(1, 9);
    expect(c.at(0).vSec).toBeCloseTo(10, 9);
    expect(c.at(30).k).toBeCloseTo(1, 9);
  });

  it('builds from a map, skipping unsynced bars and flagging them', () => {
    const timeline = buildTimeline({ barStarts: [0, 2, 4, 6, 8], endSec: 10, tempoBpm: 120 });
    const anchors: Anchor[] = [0, 1, 2, 3, 4].map((bar) => ({ bar, beat: 0, vSec: 5 + bar * 2, src: 'fit', pinned: false, flag: null }));
    anchors[2]!.vSec = 99; // a bad anchor in an unsynced bar must not count
    const c = SyncCurve.fromMap({ anchors, tapMode: 'downbeat', unsyncedBars: [2] }, timeline)!;
    expect(c.points).toHaveLength(4);
    expect(c.at(5).vSec).toBeCloseTo(10, 9);
    expect(c.at(5).unsynced).toBe(true);
    expect(c.at(7).unsynced).toBe(false);
    void SYNCMAP_SCHEMA;
  });

  it('needs two anchors', () => {
    const timeline = buildTimeline({ barStarts: [0, 2], endSec: 4, tempoBpm: 120 });
    expect(SyncCurve.fromMap({ anchors: [{ bar: 0, beat: 0, vSec: 1, src: 'fit', pinned: false, flag: null }], tapMode: 'downbeat', unsyncedBars: [] }, timeline)).toBeNull();
  });
});

describe('sync engine (simulated)', () => {
  it('follows a whole song at 100%: p95 error under 30 ms, no seeks after the lock', () => {
    const r = sim();
    r.tab.play();
    r.run(2000);
    const seeksAtLock = seeks(r);
    r.run(150_000);
    expect(seeksAtLock).toBeLessThanOrEqual(2);
    expect(seeks(r)).toBe(seeksAtLock);
    expect(p95(errorsAfter(r, 3000))).toBeLessThan(0.03);
  });

  it('starts when playing takes longer than seeking (cue lands far enough ahead)', () => {
    // Christmas Wrapping, 2026-12-08: seeks took ~20 ms, play ~150 ms; every cue landed too close,
    // so the engine re-cued every tick and the video never played.
    for (const playMs of [150, 300, 600]) {
      const r = sim({ seekMs: 20, playMs, params: { initialSeekLatencyMs: 20, initialPlayLatencyMs: playMs } });
      r.tab.play();
      r.run(4000);
      expect(seeks(r)).toBeLessThanOrEqual(3);
      expect(p95(errorsAfter(r, 3000))).toBeLessThan(0.05);
    }
  });

  it('follows at 70% (k is scaled by the speed)', () => {
    const r = sim();
    r.tab.setSpeed(0.7);
    r.tab.play();
    r.run(2000);
    const seeksAtLock = seeks(r);
    r.run(150_000);
    expect(seeks(r)).toBe(seeksAtLock);
    expect(p95(errorsAfter(r, 3000))).toBeLessThan(0.03);
    const rates = r.video.commands.filter((c) => c.cmd.t === 'setRate').map((c) => (c.cmd as { rate: number }).rate);
    expect(Math.max(...rates)).toBeLessThan(0.7 * 1.09 * 1.05);
  });

  it('corrects a video that plays 0.4% fast without seeking', () => {
    const r = sim({ rateBias: 0.004 });
    r.tab.play();
    r.run(2000);
    const seeksAtLock = seeks(r);
    r.run(120_000);
    expect(seeks(r)).toBe(seeksAtLock);
    expect(p95(errorsAfter(r, 5000))).toBeLessThan(0.03);
  });

  it('learns the seek latency, so seeks land on time', () => {
    const r = sim({ seekMs: 600, params: { initialSeekLatencyMs: 100 } });
    r.tab.play();
    r.run(3000);
    for (let i = 0; i < 4; i++) {
      r.tab.jump(20 + i * 10);
      r.run(3000);
    }
    expect(r.engine.step(r.video.now, r.tab.input(), r.video.input()).status.seekLatencyMs).toBeGreaterThan(500);
    // The last jump: the video lands within 60 ms (before the rate correction does the rest).
    const landed = r.log.find((l) => l.wallMs > r.video.now - 3000 + 650);
    expect(Math.abs(landed!.err)).toBeLessThan(0.06);
  });

  it('a 4-bar loop repeats cleanly 10 times: re-synced within 500 ms of each jump', () => {
    const r = sim();
    r.tab.jump(20);
    r.tab.play();
    r.run(3000);
    for (let i = 0; i < 10; i++) {
      const loopStart = r.video.now;
      // Play until the end of the 4 bars (8 tab s from 20), then jump back.
      r.run((28 - r.tab.tau) * 1000);
      r.tab.jump(20);
      const jumpAt = r.video.now;
      r.run(1000);
      const after = errorsAfter(r, jumpAt + 500, jumpAt + 1000);
      expect(after.length).toBeGreaterThan(0);
      expect(p95(after)).toBeLessThan(0.05);
      void loopStart;
    }
  });

  it('pause and resume: no drift builds up', () => {
    const r = sim();
    r.tab.play();
    r.run(4000);
    for (let i = 0; i < 6; i++) {
      r.tab.pause();
      r.run(1500);
      expect(r.video.paused).toBe(true);
      r.tab.play();
      const resumedAt = r.video.now;
      r.run(4000);
      expect(p95(errorsAfter(r, resumedAt + 1000, resumedAt + 4000))).toBeLessThan(0.03);
    }
  });

  it('a speed change while playing adjusts the rate without a seek', () => {
    const r = sim();
    r.tab.play();
    r.run(5000);
    const before = seeks(r);
    r.tab.setSpeed(0.8);
    r.run(10_000);
    expect(seeks(r)).toBe(before);
    expect(p95(errorsAfter(r, r.video.now - 8000))).toBeLessThan(0.03);
  });

  it('sends nothing while an ad shows', () => {
    const r = sim();
    r.tab.play();
    r.run(3000);
    r.video.ad = true;
    const n = r.video.commands.length;
    r.run(3000);
    expect(r.video.commands.length).toBe(n);
    r.video.ad = false;
    r.run(4000);
    expect(p95(errorsAfter(r, r.video.now - 1500))).toBeLessThan(0.05);
  });

  it('lines the video up when you click another bar while UG is paused', () => {
    const r = sim();
    r.run(500);
    r.tab.jump(50);
    r.run(500);
    expect(r.video.paused).toBe(true);
    expect(r.video.v).toBeCloseTo(r.curve.at(50).vSec, 2);
  });

  it("doesn't fight you pausing the video while UG plays", () => {
    const r = sim();
    r.tab.play();
    r.run(3000);
    r.video.apply({ t: 'pause' });
    r.run(2000);
    expect(r.video.paused).toBe(true);
    expect(r.engine.step(r.video.now, r.tab.input(), r.video.input()).status.state).toBe('video-paused');
    // Pressing UG's play again (pause + play) starts it again.
    r.tab.pause();
    r.run(200);
    r.tab.play();
    r.run(2000);
    expect(r.video.paused).toBe(false);
  });

  it('holds the video at its start while the tab is before it, then starts it', () => {
    // The curve puts τ = 0 at video 10 s, so τ = −20 s ... use a curve that starts the video late instead.
    const curve = SyncCurve.fromPoints([{ tSec: 10, vSec: 1 }, { tSec: 110, vSec: 101 }]);
    const tab = new SimTab();
    const video = new SimVideo();
    const engine = new SyncEngine(curve);
    tab.play();
    let state: EngineState = 'waiting';
    for (let t = 0; t < 12_000; t += 50) {
      const r = engine.step(video.now, tab.input(), video.input());
      state = r.status.state;
      for (const c of r.commands) video.apply(c);
      if (t === 5000) {
        expect(state).toBe('before-video');
        expect(video.paused).toBe(true);
      }
      tab.advance(50);
      video.advance(50);
    }
    expect(state).toBe('following');
    expect(Math.abs(curve.at(tab.tau).vSec - video.v)).toBeLessThan(0.03);
  });

  it('pauses outside the anchors when set to', () => {
    const r = sim({ params: { outOfRange: 'pause' } });
    r.tab.jump(250); // after the last anchor (200)
    r.tab.play();
    r.run(1000);
    expect(r.video.paused).toBe(true);
    expect(r.engine.step(r.video.now, r.tab.input(), r.video.input()).status.state).toBe('out-of-range');
  });

  it('the A/V offset puts the video earlier', () => {
    const r = sim({ params: { avOffsetMs: 120 } });
    r.tab.play();
    r.run(20_000);
    const errs = errorsAfter(r, 5000);
    const mean = errs.reduce((a, b) => a + b, 0) / errs.length;
    expect(mean).toBeCloseTo(-0.12, 2);
  });
});

describe('sync engine: starting over', () => {
  it("doesn't move a paused video when it starts (or restarts) with UG paused", () => {
    const curve = SyncCurve.fromPoints([{ tSec: 0, vSec: 10 }, { tSec: 100, vSec: 110 }]);
    const engine = new SyncEngine(curve);
    const video = { vSec: 50, paused: true, buffering: false, ad: false, durationSec: 200, seekedWallMs: -Infinity };
    expect(engine.step(0, { tauSec: 5, playing: false, rate: 1, epoch: 3 }, video).commands).toEqual([]);
    engine.reset();
    expect(engine.step(50, { tauSec: 5, playing: false, rate: 1, epoch: 3 }, video).commands).toEqual([]);
    // UG playing after a restart cues the video just ahead of the tab, then starts it as the tab gets there.
    const start = engine.step(100, { tauSec: 5, playing: true, rate: 1, epoch: 4 }, video).commands;
    const cueAt = (start.find((c) => c.t === 'seek') as { vSec: number }).vSec;
    expect(cueAt).toBeGreaterThan(15);
    expect(start.find((c) => c.t === 'play')).toBeUndefined();
    const cued = { ...video, vSec: cueAt, seekedWallMs: 300 };
    let wall = 350;
    let played = false;
    let delay = 0;
    for (; wall < 2000 && !played; wall += 50) {
      const play = engine.step(wall, { tauSec: 5 + (wall - 100) / 1000, playing: true, rate: 1, epoch: 4 }, cued).commands.find((c) => c.t === 'play');
      played = !!play;
      delay = (play as { delayMs?: number } | undefined)?.delayMs ?? 0;
    }
    expect(played).toBe(true);
    // Play goes out when the tab reaches the cue, less the play latency (50 ms at first).
    const playWall = wall - 50 + delay;
    expect(10 + 5 + (playWall - 100) / 1000).toBeCloseTo(cueAt - 0.05, 2);
  });
});

describe('feed-forward tab rate', () => {
  it("uses UG's speed setting while the measured rate is young or close to it", () => {
    // Right after Play, UG's position stands still for a moment: the young fit reads far too slow.
    expect(feedForwardRate(true, 1, 0.2, true, 800)).toBe(1);
    expect(feedForwardRate(true, 0.7, 0.69, true, 10_000)).toBe(0.7);
    expect(feedForwardRate(false, 0.7, 0, false, 10_000)).toBe(0.7);
  });

  it('trusts a settled measurement that clearly disagrees (engine glitch, missed speed change)', () => {
    expect(feedForwardRate(true, 1, 0.7, true, 3000)).toBe(0.7);
  });
});

describe('sync curve, video time to tab time', () => {
  const curve = SyncCurve.fromPoints([{ tSec: 0, vSec: 5 }, { tSec: 2, vSec: 7.2 }, { tSec: 4, vSec: 9.2 }]);
  it('inverts the curve inside the anchors and past both ends', () => {
    for (const t of [-1.5, 0, 0.7, 2, 3.3, 4, 6.5]) expect(curve.tAt(curve.at(t).vSec)).toBeCloseTo(t, 9);
  });
});
