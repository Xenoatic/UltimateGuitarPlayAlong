// Recording takes (ROADMAP Phase 3, 5c): tap on downbeats (or beats) while the video plays. A take
// on a bar with no map is the first recording; with a map it is a punch-in over the bars tapped
// (core/syncmap-edit addTake). Also: preview clicks at the anchors over the video (FR-E5), jumping
// the video to a bar, importing downbeat times, the tap-mode check, and re-running the cleanup.
// No window of its own: the Sync window drives it.

import type { UgAdapter } from '../../adapters/adapter';
import { parseBeatTimes } from '../../core/beat-import';
import { SyncCurve } from '../../core/sync-engine';
import { blankSyncMap, fingerprint, recomputeAnchors, slotsFor, songSpeedFactor, tapModeMismatch, type SyncMap, type TapMode } from '../../core/syncmap';
import type { Timeline } from '../../core/timeline';
import { wallNowMs } from '../../shared/clock';
import { addTake, changeTapMode, startOver } from '../../core/syncmap-edit';
import { ClickScheduler } from './metronome';
import type { SyncSession } from './sync-session';
import type { TapCapture } from './tap-capture';
import type { VideoClient } from './video-client';
import type { VideoState } from './video-state';

/** Seconds of lead-in when jumping the video to a bar. */
export const LEAD_IN_SEC = 2;

/** A beat's length at `bar` in tab seconds: from the bar, else the timeline's beat, else 120 bpm. */
function beatTabSec(timeline: Timeline, bar: number): number {
  const b = timeline.bars[bar];
  if (b && b.beats.length > 1 && !b.beatsUneven) return b.durSec / b.beats.length;
  return timeline.beatSec ?? 0.5;
}

/** Beats in a count-in: one bar's worth (4 if the bar has no beats). */
function countInBeats(timeline: Timeline, bar: number): number {
  const n = timeline.bars[bar]?.beats.length ?? 0;
  return n > 1 && n <= 12 ? n : 4;
}

export const FLAG_TEXT: Record<string, string> = {
  missed: 'missed tap: inserted',
  double: 'double tap: one dropped',
  check: 'bar length looks odd: check',
  residual: 'tap far from its neighbours: check',
  order: 'goes backwards in the video: ignored by playback, fix it',
};

interface Recording {
  /** Video times of the taps. */
  taps: number[];
  fromBar: number;
  mode: TapMode;
  rate: number;
  ignored: number;
  /** A punch-in into an existing map (else the first take of a new one). */
  punch: boolean;
}

export class SyncRecorder {
  private recording: Recording | null = null;
  private prevOnTap: ((wallMs: number) => void) | null = null;
  readonly preview: ClickScheduler;
  private readonly listeners = new Set<() => void>();
  private mismatchFor: { map: SyncMap | null; result: ReturnType<typeof tapModeMismatch> } = { map: null, result: null };
  /** Shows a message to the user (set by the Sync window). */
  say: (text: string) => void = () => {};
  /** Count-in before a take (F8; set by the Sync window, which saves it). */
  countIn = false;
  /** The count-in's clicks: on the wall clock (first take) or on the video (punch-in, lined up with the map). */
  private countClicks: { clock: 'wall' | 'video'; t0Wall: number; secs: number[] } = { clock: 'wall', t0Wall: 0, secs: [] };
  private readonly countScheduler: ClickScheduler;
  private countTimer: number | undefined;
  private counting = false;

  constructor(
    private readonly adapter: UgAdapter,
    private readonly client: VideoClient,
    private readonly video: VideoState,
    private readonly session: SyncSession,
    private readonly tapCapture: TapCapture,
  ) {
    this.preview = new ClickScheduler({
      now: (wallMs) => {
        const v = this.video.now(wallMs);
        return v ? { pos: v.vSec, rate: v.rate, playing: v.playing, epoch: v.epoch } : null;
      },
      clicksIn: (from, to) => {
        const m = this.session.map;
        if (!m) return [];
        const off = new Set(m.unsyncedBars);
        return m.anchors.filter((a) => a.vSec > from && a.vSec <= to && !off.has(a.bar) && a.flag !== 'order').map((a) => ({ sec: a.vSec, accent: a.beat === 0 }));
      },
    });
    this.countScheduler = new ClickScheduler({
      now: (wallMs) => {
        const c = this.countClicks;
        if (c.clock === 'wall') return { pos: (wallMs - c.t0Wall) / 1000, rate: 1, playing: true, epoch: c.t0Wall };
        const v = this.video.now(wallMs);
        return v ? { pos: v.vSec, rate: v.rate, playing: v.playing, epoch: v.epoch } : null;
      },
      clicksIn: (from, to) => this.countClicks.secs.filter((t) => t > from && t <= to).map((sec) => ({ sec, accent: sec === this.countClicks.secs[0] })),
    });
    window.addEventListener('keydown', (e) => {
      if (this.recording && e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        void this.stop();
      }
    }, true);
    client.on((e) => {
      if (e.t !== 'key' || !this.recording) return;
      if (e.code === 'Escape') void this.stop();
      else if (e.code === this.tapCapture.code) this.onTap(e.wallMs);
    });
  }

  /** Called when recording or preview starts or stops. */
  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }

  private changed(): void {
    for (const l of this.listeners) l();
  }

  get isRecording(): boolean {
    return this.recording !== null;
  }

  /** The live line while recording, or null. */
  liveText(): string | null {
    const rec = this.recording;
    if (!rec) return null;
    if (this.counting) return `Count-in… then tap from bar ${rec.fromBar + 1} · Esc or ■ Stop cancels`;
    const head = `● ${rec.punch ? 'Punch-in' : 'Recording'} from bar ${rec.fromBar + 1} · ${rec.taps.length} taps`;
    let next = '';
    const timeline = this.adapter.timeline();
    if (!rec.punch && timeline) {
      const slots = slotsFor(timeline, rec.mode);
      const first = slots.findIndex((s) => s.bar === rec.fromBar && s.beat === 0);
      const s = slots[first + rec.taps.length];
      next = ` · next: ${s ? `bar ${s.bar + 1}${rec.mode === 'beat' ? ` beat ${s.beat + 1}` : ''}` : 'past the end'}`;
    }
    return `${head}${next}${this.video.playing ? '' : ' · video not playing'} · Esc or ■ Stop ends it`;
  }

  // --- Recording

  /**
   * Starts a take from `fromBar` (0-based). With a map, a punch-in: the video starts a little
   * before the bar (taps before it are skipped). Without one, the first recording, in `mode`.
   */
  start(fromBar: number, opts: { mode: TapMode; rate: number }): void {
    if (this.recording) return;
    const timeline = this.adapter.timeline();
    if (!timeline) return this.say('Scan the bars first (Scan bars, top left).');
    if (!this.session.ids) return this.say('Load a video first (Video window).');
    const punch = this.session.hasMap;
    const mode = punch ? this.session.map!.tapMode : opts.mode;
    const bar = Math.max(0, Math.min(timeline.bars.length - 1, fromBar));
    this.recording = { taps: [], fromBar: bar, mode, rate: opts.rate, ignored: 0, punch };
    this.prevOnTap = this.tapCapture.onTap;
    this.tapCapture.onTap = (wallMs) => this.onTap(wallMs);
    this.tapCapture.enabled = true;
    this.client.send({ t: 'config', tapKeyCode: this.tapCapture.code });
    this.client.send({ t: 'setRate', rate: opts.rate });
    if (punch) {
      // Start a little before the bar, so the first tap can be on time. Past the end of the map,
      // from where the map extrapolates the bar to be.
      const m = this.session.map!;
      const a = m.anchors.find((x) => x.bar === bar && x.beat === 0 && x.flag !== 'order');
      const tSec = timeline.bars[bar]?.startSec;
      const vSec = a?.vSec ?? (tSec !== undefined ? SyncCurve.fromMap(m, timeline)?.at(tSec).vSec : undefined);
      if (vSec !== undefined) this.client.send({ t: 'seek', vSec: Math.max(0, vSec - 2 * LEAD_IN_SEC) });
      if (this.countIn) this.countInOnVideo(m, timeline, bar);
      this.client.send({ t: 'play' });
    } else if (this.countIn) {
      // No map yet: one bar of clicks at the song's tempo, then the video starts.
      const beatWallSec = beatTabSec(timeline, bar) / (songSpeedFactor(this.session.map, timeline) * opts.rate);
      const n = countInBeats(timeline, bar);
      const t0 = wallNowMs() + 150;
      this.countClicks = { clock: 'wall', t0Wall: t0, secs: Array.from({ length: n }, (_, i) => i * beatWallSec) };
      this.counting = true;
      this.countScheduler.start();
      this.countTimer = window.setTimeout(() => {
        this.counting = false;
        this.countScheduler.stop();
        if (this.recording) this.client.send({ t: 'play' });
        this.changed();
      }, Math.max(0, t0 + n * beatWallSec * 1000 - wallNowMs()));
    } else {
      this.client.send({ t: 'play' });
    }
    this.changed();
  }

  /** Punch-in count-in: clicks on the beats of the bar before `bar`, where the map puts them in the video. */
  private countInOnVideo(m: SyncMap, timeline: Timeline, bar: number): void {
    const curve = SyncCurve.fromMap(m, timeline);
    const start = timeline.bars[bar]?.startSec;
    if (!curve || start === undefined) return;
    const beat = beatTabSec(timeline, Math.max(0, bar - 1));
    const n = countInBeats(timeline, Math.max(0, bar - 1));
    this.countClicks = { clock: 'video', t0Wall: 0, secs: Array.from({ length: n }, (_, i) => curve.at(start - (n - i) * beat).vSec) };
    this.countScheduler.start();
  }

  private stopCountIn(): void {
    window.clearTimeout(this.countTimer);
    this.counting = false;
    this.countScheduler.stop();
    this.countClicks = { clock: 'wall', t0Wall: 0, secs: [] };
  }

  private onTap(wallMs: number): void {
    const rec = this.recording;
    if (!rec) return;
    const vSec = this.video.timeAt(wallMs);
    if (vSec === null || !this.video.playing) {
      rec.ignored++;
      return;
    }
    rec.taps.push(vSec);
  }

  async stop(): Promise<void> {
    const rec = this.recording;
    this.recording = null;
    this.stopCountIn();
    this.tapCapture.enabled = false;
    this.tapCapture.onTap = this.prevOnTap;
    this.client.send({ t: 'config', tapKeyCode: null });
    this.client.send({ t: 'setRate', rate: 1 });
    this.changed();
    const timeline = this.adapter.timeline();
    if (!rec || !timeline || !this.session.ids) return;
    const ignored = rec.ignored ? ` ${rec.ignored} tap(s) while the video wasn't playing ignored.` : '';
    if (!rec.punch && rec.taps.length < 4) return this.say(`Only ${rec.taps.length} tap(s): nothing saved. Tap at least 4 bars.${ignored}`);
    if (rec.taps.length < 2) return this.say(`Only ${rec.taps.length} tap(s): nothing changed.${ignored}`);

    const base = rec.punch ? this.session.map! : this.emptyMap(rec.mode);
    const r = addTake(base, timeline, rec.fromBar, rec.taps, rec.rate);
    if (r.replaced === 0) return this.say(`No taps from bar ${rec.fromBar + 1} on${r.leadIn ? ` (${r.leadIn} tap(s) before it, in the lead-in)` : ''}: nothing changed.${ignored}`);
    await this.session.set(r.map);
    const parts = [
      r.leadIn ? `${r.leadIn} lead-in tap(s) before bar ${rec.fromBar + 1} skipped` : '',
      r.startBar !== rec.fromBar ? `first tap landed on bar ${r.startBar + 1}` : '',
      r.dropped ? `${r.dropped} double tap(s) dropped` : '',
    ].filter(Boolean);
    this.say(`${rec.punch ? 'Punch-in' : 'Recording'} saved: ${r.replaced} bars from bar ${r.startBar + 1}${parts.length ? ` (${parts.join('; ')})` : ''}.${ignored}`);
  }

  /**
   * The map a first take goes into: the current one if it has no takes left (after Start over,
   * keeping its settings), else a new one.
   */
  emptyMap(mode: TapMode): SyncMap {
    const ids = this.session.ids!;
    const timeline = this.adapter.timeline()!;
    const now = new Date().toISOString();
    const old = this.session.map;
    if (old && old.ugTabId === ids.tabId && old.videoId === ids.videoId) {
      return { ...startOver(old), tapMode: mode, ugFingerprint: fingerprint(timeline), offsets: { ...old.offsets, tapLatencyMs: this.latencyMs() } };
    }
    return blankSyncMap({ ugTabId: ids.tabId, ugTabUrl: location.href, videoId: ids.videoId, videoDurationSec: this.video.durationSec, timeline, tapMode: mode, tapLatencyMs: this.latencyMs(), now });
  }

  /** The tap latency to use for new maps (the active audio setup's). Set by the Sync window. */
  latencyMs: () => number = () => 0;

  // --- Map-wide actions

  /**
   * Imports a list of downbeat times (core/beat-import) as a first take from `fromBar`. The tap
   * latency is added to each, so the cleanup (which subtracts it) puts the anchors exactly on the
   * imported times. Replaces the map (undoable).
   */
  async importDownbeats(file: File, fromBar: number): Promise<void> {
    const timeline = this.adapter.timeline();
    if (!this.session.ids || !timeline) return this.say('Needs scanned bars and a loaded video first.');
    if (this.recording) return this.say('Stop the recording first.');
    const parsed = parseBeatTimes(await file.text());
    if (!parsed.ok) return this.say(`Import of ${file.name} failed: ${parsed.reason}`);
    const base = { ...this.emptyMap('downbeat'), notes: `Imported downbeats from ${file.name} (${parsed.times.length} times).` };
    const latencySec = base.offsets.tapLatencyMs / 1000;
    const bar = Math.max(0, Math.min(timeline.bars.length - 1, fromBar));
    base.takes = [{ bar, beat: 0, taps: parsed.times.map((t) => t + latencySec) }];
    const r = recomputeAnchors(base, timeline);
    base.anchors = r.anchors;
    await this.session.set(base);
    this.say(`Imported ${parsed.times.length} downbeats from ${file.name} from bar ${bar + 1}: ${r.anchors.length} bars. Check with Preview clicks.`);
  }

  /** Re-runs the cleanup with the active audio setup's tap latency. */
  async recompute(): Promise<void> {
    const timeline = this.adapter.timeline();
    const m = this.session.map;
    if (!m || !timeline) return;
    const next: SyncMap = { ...structuredClone(m), offsets: { ...m.offsets, tapLatencyMs: this.latencyMs() } };
    const r = recomputeAnchors(next, timeline);
    next.anchors = r.anchors;
    await this.session.set(next);
    this.say(`Cleaned up again with tap latency ${next.offsets.tapLatencyMs} ms: ${r.anchors.length} bars${r.dropped ? `, ${r.dropped} double tap(s) dropped` : ''}.`);
  }

  async startOver(): Promise<void> {
    if (!this.session.map || this.recording) return;
    await this.session.edit((m) => startOver(m));
    this.say('Map cleared (Undo brings it back). Pick the bar of your first tap and press ● Record.');
  }

  /** The tap-mode check for the current map (cached per map object). */
  mismatch(): ReturnType<typeof tapModeMismatch> {
    const m = this.session.map;
    const timeline = this.adapter.timeline();
    if (!m || !timeline) return null;
    if (this.mismatchFor.map !== m) this.mismatchFor = { map: m, result: tapModeMismatch(m, timeline) };
    return this.mismatchFor.result;
  }

  async fixTapMode(): Promise<void> {
    const timeline = this.adapter.timeline();
    const mm = this.mismatch();
    if (!timeline || !mm) return;
    await this.session.edit((m) => changeTapMode(m, timeline, mm.likely));
    this.say(`Re-read your taps as ${mm.likely === 'beat' ? 'every beat' : 'beat 1 of each bar'}: ${this.session.map?.anchors.length ?? 0} anchors. (Undo if it's worse.)`);
  }

  // --- Preview and jumping

  /** Turns the preview clicks on or off (no change if already so). */
  setPreview(on: boolean): void {
    if (this.preview.running !== on) this.togglePreview();
  }

  togglePreview(): void {
    if (this.preview.running) this.preview.stop();
    else this.preview.start();
    this.changed();
  }

  /**
   * Plays the video from one bar before `bar` (from the previous bar's anchor), so there is a
   * run-up to hear the bar arrive. Without a synced previous bar, LEAD_IN_SEC before it.
   */
  goToBar(bar: number): void {
    const downbeats = (this.session.map?.anchors ?? []).filter((x) => x.beat === 0);
    const a = downbeats.find((x) => x.bar === bar);
    if (!a) return this.say(`Bar ${bar + 1} isn't synced.`);
    const prev = downbeats.find((x) => x.bar === bar - 1);
    const from = prev && a.vSec - prev.vSec < 2 * LEAD_IN_SEC ? prev.vSec : a.vSec - LEAD_IN_SEC;
    this.client.send({ t: 'seek', vSec: Math.max(0, from) });
    this.client.send({ t: 'play' });
  }
}
