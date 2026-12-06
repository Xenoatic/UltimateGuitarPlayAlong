// Metronome check (ROADMAP Phase 2): a click on every beat, computed from tab time τ and the
// timeline. If the clicks line up with UG's own backing track at 100% and 70%, the clock and
// the timeline are right. `offsetMs` shifts the clicks to measure a constant audio delay.

import type { UgAdapter } from '../../adapters/adapter';
import { beatsInRange } from '../../core/timeline';
import { wallNowMs } from '../../shared/clock';

const TICK_MS = 25;
/** How far ahead clicks are scheduled (wall time). */
const LOOKAHEAD_MS = 200;
const CATCH_UP_SEC = 0.03;

export class Metronome {
  offsetMs = 0;
  private ctx: AudioContext | null = null;
  private timer: number | undefined;
  private nodes: { osc: OscillatorNode; atWallMs: number }[] = [];
  private epoch = -1;
  /** Latest beat scheduled in this epoch, so a small backwards wobble of τ never doubles a click. */
  private lastSec = -Infinity;

  constructor(private readonly adapter: UgAdapter) {}

  get running(): boolean {
    return this.timer !== undefined;
  }

  /** Call from a click handler: browsers only start audio after a user gesture. */
  start(): void {
    this.ctx ??= new AudioContext({ latencyHint: 'interactive' });
    void this.ctx.resume();
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.tick(), TICK_MS);
  }

  stop(): void {
    window.clearInterval(this.timer);
    this.timer = undefined;
    this.cancel();
  }

  private tick(): void {
    const ctx = this.ctx;
    const timeline = this.adapter.timeline();
    const now = wallNowMs();
    const pos = this.adapter.position(now);
    if (!ctx || !timeline || !pos || !pos.playing || pos.rate <= 0) {
      this.cancel();
      return;
    }
    if (pos.epoch !== this.epoch) {
      this.cancel();
      this.epoch = pos.epoch;
      // A jump or play start right on a beat should still click it.
      this.lastSec = pos.tauSec - CATCH_UP_SEC;
    }
    this.nodes = this.nodes.filter((n) => n.atWallMs > now - 100);
    const from = Math.max(pos.tauSec - CATCH_UP_SEC, this.lastSec);
    const to = pos.tauSec + (pos.rate * LOOKAHEAD_MS) / 1000;
    for (const beat of beatsInRange(timeline, from, to)) {
      const atWallMs = now + ((beat.sec - pos.tauSec) / pos.rate) * 1000 + this.offsetMs;
      this.lastSec = beat.sec;
      if (atWallMs >= now - CATCH_UP_SEC * 1000) this.click(ctx, atWallMs, beat.beat === 0);
    }
  }

  private click(ctx: AudioContext, atWallMs: number, downbeat: boolean): void {
    // The output timestamp maps context time to when it is heard, so output latency is included.
    const ts = ctx.getOutputTimestamp();
    let when =
      ts.contextTime !== undefined && ts.performanceTime !== undefined && ts.performanceTime > 0
        ? ts.contextTime + (atWallMs - (performance.timeOrigin + ts.performanceTime)) / 1000
        : ctx.currentTime + (atWallMs - wallNowMs()) / 1000;
    when = Math.max(when, ctx.currentTime);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = downbeat ? 1760 : 1175;
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(downbeat ? 0.7 : 0.4, when + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
    osc.connect(gain).connect(ctx.destination);
    osc.start(when);
    osc.stop(when + 0.06);
    this.nodes.push({ osc, atWallMs });
  }

  /** Silences clicks already scheduled (after a jump, pause or speed change). */
  private cancel(): void {
    for (const n of this.nodes) {
      try {
        n.osc.stop();
      } catch {
        /* already stopped */
      }
    }
    this.nodes = [];
    this.epoch = -1;
    this.lastSec = -Infinity;
  }
}
