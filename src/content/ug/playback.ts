// Tab-master playback on the page (ROADMAP Phase 4): every 50 ms, reads UG's clock (adapter) and
// the video's (VideoState), runs the SyncEngine, and sends its commands to the video. Also mutes
// UG's own audio while it plays (FR-P7) and keeps a session trace for tuning (FR-P6).

import type { UgAdapter } from '../../adapters/adapter';
import { feedForwardRate, SyncCurve, SyncEngine, type EngineCommand, type EngineState, type EngineStatus, type OutOfRange } from '../../core/sync-engine';
import { fingerprintMatches, songSpeedFactor, type SyncMap } from '../../core/syncmap';
import type { Timeline } from '../../core/timeline';
import { wallNowMs } from '../../shared/clock';
import { loadJson, saveJson } from '../../shared/storage';
import type { Profiles } from './profiles';
import type { SyncSession } from './sync-session';
import type { VideoClient } from './video-client';
import type { VideoState } from './video-state';

export interface PlaybackSettings {
  /** Steer the video to follow UG's player. */
  follow: boolean;
  /** Mute UG's own audio while UG plays with the video. */
  muteUg: boolean;
  outOfRange: OutOfRange;
  /** With no usable sync map (or no bar scan), play the video from the tab's time anyway (F10). */
  freeRun: boolean;
}

const SETTINGS_KEY = 'settings:playback';
const TICK_MS = 50;
const TRACE_MAX = 12_000; // 10 minutes at 20 Hz

/** One tick of the session trace (numbers rounded to keep exports small). */
export interface TraceEntry {
  /** Wall ms. */
  w: number;
  /** Tab time, and whether UG plays. */
  tau: number;
  tp: boolean;
  /** Tab rate (measured). */
  tr: number;
  bar: number | null;
  /** Target and actual video time. */
  tgt: number;
  v: number;
  /** Error in ms (target − video), null while seeking. */
  eMs: number | null;
  /** Rate last sent. */
  r: number | null;
  st: EngineState;
  /** Commands sent this tick. */
  c?: string;
}

export interface PlaybackView {
  /** Why nothing is being followed (null when the engine runs). */
  idle: string | null;
  status: EngineStatus | null;
  bar: number | null;
  /** Warnings worth showing (tab changed, mute failed, …). */
  notes: string[];
  /** Playing with no usable sync map: why (shown as a small warning), else null. */
  free: string | null;
  /** 95th percentile of |error| over the last 30 s of following, in ms. */
  p95Ms: number | null;
}

const round = (x: number, d: number): number => Math.round(x * 10 ** d) / 10 ** d;

export class Playback {
  settings: PlaybackSettings = { follow: true, muteUg: true, outOfRange: 'extrapolate', freeRun: true };
  private engine: SyncEngine | null = null;
  private curveMap: SyncMap | null = null;
  private curveTimeline: Timeline | null = null;
  private curveProblem: string | null = null;
  private curve: SyncCurve | null = null;
  /** The curve changed and the engine doesn't have it yet. */
  private curveDirty = false;
  private free: string | null = null;
  private freeStartSec = 0;
  private view: PlaybackView = { idle: 'Starting…', status: null, bar: null, notes: [], free: null, p95Ms: null };
  private trace: TraceEntry[] = [];
  private events: { w: number; text: string }[] = [];
  private lastState: EngineState | null = null;
  /** Whether the video was paused at the last tick (to see you start it). */
  private prevVideoPaused: boolean | null = null;
  /** UG's state at the last tick, to see the tab end. */
  private prevTab: { playing: boolean; tauSec: number } | null = null;
  /** The tab ended and the video plays on to its own end (outro, reverb) until you play or pause. */
  private outro = false;
  /** UG's volume before we muted it, while muted. */
  private mutedFrom: number | null = null;
  private muteBusy = false;
  private muteNote: string | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly adapter: UgAdapter,
    private readonly session: SyncSession,
    private readonly client: VideoClient,
    private readonly video: VideoState,
    private readonly profiles: Profiles,
    /** A reason not to follow right now (recording a sync, a map that needs fixing), or null. */
    private readonly busy: () => string | null,
  ) {
    window.setInterval(() => this.tick(), TICK_MS);
    // Put UG's volume back if the page goes away while muted.
    window.addEventListener('pagehide', () => void this.unmute());
  }

  async init(): Promise<void> {
    const saved = await loadJson<Partial<PlaybackSettings>>(SETTINGS_KEY);
    if (saved) this.settings = { ...this.settings, ...saved };
    this.emit();
  }

  async setSettings(patch: Partial<PlaybackSettings>): Promise<void> {
    const wasFollowing = this.settings.follow;
    this.settings = { ...this.settings, ...patch };
    if (this.settings.follow && !wasFollowing) this.engine?.reset();
    // Turned off (e.g. to practise a section with UG alone): stop the video where it is.
    if (!this.settings.follow && wasFollowing) this.client.send({ t: 'pause' });
    if (!this.settings.muteUg || !this.settings.follow) void this.unmute();
    this.log(`settings: ${JSON.stringify(patch)}`);
    await saveJson(SETTINGS_KEY, this.settings);
    this.emit();
  }

  get state(): PlaybackView {
    return this.view;
  }

  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  private log(text: string): void {
    this.events.push({ w: Math.round(wallNowMs()), text });
    if (this.events.length > 2000) this.events.shift();
  }

  private setIdle(reason: string): void {
    if (this.view.idle !== reason) this.log(`idle: ${reason}`);
    this.view = { idle: reason, status: null, bar: null, notes: this.notes(), free: null, p95Ms: null };
    this.lastState = null;
    this.prevVideoPaused = null;
    this.prevTab = null;
    // Start fresh when following resumes (the engine then acts as if UG had just changed).
    this.engine?.reset();
    if (this.mutedFrom !== null) void this.unmute();
  }

  private notes(): string[] {
    const out: string[] = [];
    if (this.curveProblem) out.push(this.curveProblem);
    if (this.muteNote) out.push(this.muteNote);
    return out;
  }

  /**
   * Rebuilds the sync curve when the map or the timeline changed (returns true then). Without a
   * usable map, or without the bar scan, the curve is "free run": video time = tab time + the
   * song's start offset (F10). Also sets the song speed (F2) on UG.
   */
  private updateCurve(map: SyncMap | null, timeline: Timeline | null): boolean {
    const startSec = map?.song.startSec ?? 0;
    if (map === this.curveMap && timeline === this.curveTimeline && startSec === this.freeStartSec) return false;
    this.curveMap = map;
    this.curveTimeline = timeline;
    this.freeStartSec = startSec;
    this.curveDirty = true;
    this.adapter.setSpeedFactor(songSpeedFactor(map, timeline));
    const synced = map && timeline ? SyncCurve.fromMap(map, timeline) : null;
    this.curveProblem = map && timeline && synced && !fingerprintMatches(map, timeline) ? "UG's tab has changed since this sync was recorded: bars may be off. Re-record if it sounds wrong." : null;
    if (synced) {
      this.curve = synced;
      this.free = null;
    } else {
      const far = 1e5;
      this.curve = SyncCurve.fromPoints([{ tSec: 0, vSec: startSec }, { tSec: far, vSec: far + startSec }]);
      this.free =
        map && map.anchors.length > 1 && !timeline
          ? 'Bars not scanned (Sync → Scan bars), so the sync map can’t be used: the video plays free and may not match the tab.'
          : map && map.anchors.length > 1
            ? 'The sync map has fewer than two usable bars: the video plays free and may not match the tab.'
            : 'No sync map for this video: it plays free from the tab’s time and may not match the tab.';
    }
    this.log(`curve: ${synced ? `${synced.points.length} points` : `free run from ${startSec} s`}${this.curveProblem ? ' (fingerprint differs)' : ''}`);
    return true;
  }

  private tick(): void {
    const now = wallNowMs();
    const busy = this.busy();
    const map = this.session.ids ? this.session.map : null;
    const timeline = this.adapter.timeline();
    this.updateCurve(map, timeline);
    if (!this.settings.follow) return this.setIdle('Following is off.');
    if (busy) return this.setIdle(busy);
    if (!this.session.ids) return this.setIdle('No video loaded.');
    if (this.free && !this.settings.freeRun) return this.setIdle(`${this.free.replace(/:.*$/, '')}. (Playing without a sync is off in the Audio window.)`);
    if (this.curveDirty || !this.engine) {
      if (this.engine) this.engine.setCurve(this.curve!);
      else this.engine = new SyncEngine(this.curve!);
      this.curveDirty = false;
    }
    const pos = this.adapter.position(now);
    if (!pos) return this.setIdle("UG's clock isn't running yet.");
    const v = this.video.now(now);
    const info = this.video.info();
    if (!v || !info) return this.setIdle("The video isn't connected yet.");

    // The tab ended (UG stopped within its last bar while playing): don't pause the video with
    // it, let the recording play on (outro, reverb) until you start UG again or pause the video.
    const lastBar = timeline?.bars[timeline.bars.length - 1];
    const endSec = timeline ? timeline.endSec : null;
    const tabEnded = this.prevTab?.playing === true && !pos.playing && endSec !== null && this.prevTab.tauSec >= endSec - Math.max(1, lastBar?.durSec ?? 0);
    this.prevTab = { playing: pos.playing, tauSec: pos.tauSec };
    if (tabEnded && !info.paused && !this.outro) {
      this.outro = true;
      this.log('tab ended: the video plays on');
    }
    if (this.outro) {
      if (!pos.playing && !info.paused) {
        this.setIdle('The tab ended: the video plays on to its end (pause it, or play UG, to carry on).');
        this.prevTab = { playing: pos.playing, tauSec: pos.tauSec };
        return;
      }
      this.outro = false;
      this.log('outro over');
    }

    // You started the video (we didn't) while UG is paused: start UG where the video is.
    const youStarted = this.prevVideoPaused === true && !info.paused && !info.ad && !pos.playing && now - this.client.lastPlaySentMs > 1500;
    this.prevVideoPaused = info.paused;
    if (youStarted && this.curve) {
      const avSec = (this.profiles.active.avOffsetMs + (map?.offsets.avOffsetMs ?? 0)) / 1000;
      const tau = Math.max(0, this.curve.tAt(v.vSec - avSec));
      this.log(`video started by you at ${v.vSec.toFixed(2)} s: UG to ${tau.toFixed(2)} s and play`);
      void this.adapter.control('seek', tau).then(() => this.adapter.control('play'));
    }

    this.engine.setParams({ avOffsetMs: this.profiles.active.avOffsetMs + (map?.offsets.avOffsetMs ?? 0), outOfRange: this.settings.outOfRange });
    const tabRate = feedForwardRate(pos.playing, pos.speed, pos.rate, pos.quality === 'fit', pos.segmentAgeMs);
    const out = this.engine.step(now, { tauSec: pos.tauSec, playing: pos.playing, rate: tabRate, epoch: pos.epoch }, {
      vSec: v.vSec,
      paused: info.paused,
      buffering: info.buffering,
      ad: info.ad,
      durationSec: this.video.durationSec,
      seekedWallMs: info.seekedWallMs,
    });
    for (const c of out.commands) {
      if (c.t === 'play' && c.delayMs) {
        // Timed between ticks: play when the tab reaches the cue (dropped if UG changed meanwhile).
        const epoch = pos.epoch;
        window.setTimeout(() => {
          if (this.settings.follow && this.adapter.position()?.epoch === epoch) this.client.send({ t: 'play' });
        }, c.delayMs);
      } else {
        this.client.send(c.t === 'play' ? { t: 'play' } : c);
      }
    }

    const s = out.status;
    if (s.state !== this.lastState) this.log(`state: ${s.state}`);
    // You paused the video while UG plays: pause UG too (its Play then restarts both).
    if (s.state === 'video-paused' && this.lastState !== 'video-paused' && pos.playing) {
      this.log('video paused by you: pausing UG');
      void this.adapter.control('pause');
    }
    this.lastState = s.state;
    const bar = pos.place?.bar ?? null;
    this.trace.push({
      w: Math.round(now),
      tau: round(pos.tauSec, 4),
      tp: pos.playing,
      tr: round(tabRate, 5),
      bar,
      tgt: round(s.targetSec, 4),
      v: round(v.vSec, 4),
      eMs: s.errorSec === null ? null : round(s.errorSec * 1000, 1),
      r: s.rate === null ? null : round(s.rate, 5),
      st: s.state,
      ...(out.commands.length ? { c: out.commands.map(describe).join(' ') } : {}),
    });
    if (this.trace.length > TRACE_MAX) this.trace.splice(0, this.trace.length - TRACE_MAX);

    if (this.settings.muteUg) {
      // Muted from the moment UG plays, including the lead-in before the video starts (a map
      // that starts later in the video), so UG's track never sounds before the video takes over.
      const videoPlays = pos.playing && s.state !== 'video-paused' && s.state !== 'out-of-range' && s.state !== 'after-video';
      if (videoPlays && this.mutedFrom === null) void this.mute();
      else if (!pos.playing && this.mutedFrom !== null) void this.unmute();
    }
    this.view = { idle: null, status: s, bar, notes: this.notes(), free: this.free, p95Ms: this.p95(now) };
  }

  private p95(now: number): number | null {
    const errs: number[] = [];
    for (let i = this.trace.length - 1; i >= 0; i--) {
      const t = this.trace[i]!;
      if (t.w < now - 30_000) break;
      if (t.st === 'following' && t.eMs !== null) errs.push(Math.abs(t.eMs));
    }
    if (errs.length < 20) return null;
    errs.sort((a, b) => a - b);
    return errs[Math.floor(0.95 * (errs.length - 1))]!;
  }

  private async mute(): Promise<void> {
    if (this.muteBusy) return;
    const prior = this.adapter.volume();
    if (prior === null) {
      this.muteNote = "UG's volume isn't known yet, so it wasn't muted: turn UG's volume down yourself.";
      return;
    }
    if (prior === 0) return; // already silent
    this.muteBusy = true;
    const r = await this.adapter.control('volume', 0);
    this.muteBusy = false;
    if (r.ok) {
      this.mutedFrom = prior;
      this.muteNote = null;
      this.log(`muted UG (was ${prior})`);
    } else {
      this.muteNote = `Couldn't mute UG (${r.detail}): turn its volume down yourself.`;
      this.settings.muteUg = false;
      this.log(`mute failed: ${r.detail}`);
    }
  }

  private async unmute(): Promise<void> {
    const prior = this.mutedFrom;
    if (prior === null || this.muteBusy) return;
    this.mutedFrom = null;
    this.muteBusy = true;
    const r = await this.adapter.control('volume', prior);
    this.muteBusy = false;
    this.log(r.ok ? `restored UG volume ${prior}` : `restoring UG volume failed: ${r.detail}`);
    if (!r.ok) this.muteNote = `Couldn't restore UG's volume (${r.detail}): set it back yourself.`;
  }

  /** The session trace as JSON, for tuning (FR-P6). */
  exportTrace(): string {
    const map = this.session.map;
    const info = this.adapter.tabInfo();
    return JSON.stringify(
      {
        schema: 'ugpa.trace/1',
        exportedAt: new Date().toISOString(),
        tab: { id: info.id, title: info.title, artist: info.artist },
        videoId: this.session.ids?.videoId ?? null,
        settings: this.settings,
        profile: this.profiles.active,
        map: map && { anchors: map.anchors.length, tapMode: map.tapMode, smoothing: map.smoothing ?? 'strong', unsyncedBars: map.unsyncedBars, offsets: map.offsets, updatedAt: map.updatedAt },
        status: this.view,
        events: this.events,
        entries: this.trace,
      },
      null,
      0,
    );
  }

  clearTrace(): void {
    this.trace = [];
    this.events = [];
    this.log('trace cleared');
  }

  get traceLength(): number {
    return this.trace.length;
  }
}

function describe(c: EngineCommand): string {
  switch (c.t) {
    case 'seek':
      return `seek:${c.vSec.toFixed(3)}`;
    case 'setRate':
      return `rate:${c.rate.toFixed(4)}`;
    default:
      return c.t;
  }
}
