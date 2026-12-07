// The UG adapter (isolated world): connects to the UG bridge in the MAIN world, turns its
// engine readings into tab time (core/tab-clock), builds and caches the bar/beat timeline
// from scans (core/timeline), and reports every layer's health for the diagnostics window.

import { TabClock } from '../../core/tab-clock';
import { buildTimeline, locate, type Timeline } from '../../core/timeline';
import { wallNowMs } from '../../shared/clock';
import { loadJson, saveJson } from '../../shared/storage';
import type { AdapterChange, AdapterLayer, ControlAction, ControlResult, ScanKind, ScanState, TabInfo, TabLyrics, TabPosition, UgAdapter } from '../adapter';
import { parseUgLyrics } from './lyrics-markup';
import { BRIDGE_VERSION, type BridgeCommand, type BridgeConnect, type BridgeEvent, type EngineInfo, type ScanPoint, type ScoreInfo, type TabMeta } from './protocol';
import { parseUgTabId } from './tab-url';

// v2: the scan includes the song start (v1 scans missed it, so v1 caches are ignored: rescan).
const TIMELINE_SCHEMA = 'ugpa.timeline/2';
const CONNECT_RETRY_MS = 1000;
const CONNECT_GIVE_UP_MS = 6000;
const CONTROL_TIMEOUT_MS = 2000;
const LOG_CAP = 200;

/** Stored under `timeline:<ugTabId>`. */
interface TimelineCacheV2 {
  schema: typeof TIMELINE_SCHEMA;
  tabId: string;
  savedAt: string;
  /** The score's duration as the engine reported it; a different value means the tab changed. */
  scoreDurationRaw: number | null;
  barStarts: number[];
}

interface LogEntry {
  wallMs: number;
  kind: string;
  detail: string;
}

/**
 * The engine's score duration in seconds. The engine doesn't say its unit; UG's meta API
 * uses ms for the same song (316032 for a 5:16 song, Q1), so large values are taken as ms.
 */
export function scoreEndSec(durationRaw: number | null): number | null {
  if (durationRaw === null || !(durationRaw > 0)) return null;
  return durationRaw > 3600 ? durationRaw / 1000 : durationRaw;
}

export class UgPageAdapter implements UgAdapter {
  private port: MessagePort | null = null;
  private connected = false;
  private connectStartedMs = 0;
  private connectTimer: number | undefined;
  private engine: EngineInfo = { state: 'waiting', reason: 'connecting to the page script', version: null, missing: [] };
  private meta: TabMeta | null = null;
  private score: ScoreInfo | null = null;
  private tabLyrics: TabLyrics = { state: 'waiting', lines: [] };
  private clock = new TabClock();
  private playStatus: number | null = null;
  private loop: boolean | null = null;
  private lastVolume: number | null = null;
  /** UG's own speed setting, and the song speed factor applied on top of it (F2). */
  private uiSpeed: number | null = null;
  private speedFactor = 1;
  private lastJump: { wallMs: number; sec: number; cause: string } | null = null;
  private sampleTimes: number[] = [];
  private barScan: ScanPoint[] | null = null;
  private timelineSource: 'cache' | 'scan' | null = null;
  /** Score duration stored with the cached timeline, to check it when the score arrives. */
  private cachedDurationRaw: number | null = null;
  private built: Timeline | null = null;
  private scanning: ScanState | null = null;
  private controlSeq = 0;
  private readonly pending = new Map<number, (r: ControlResult) => void>();
  private readonly controlLog: ControlResult[] = [];
  private readonly log: LogEntry[] = [];
  private readonly listeners = new Set<(change: AdapterChange) => void>();
  private currentTabId: string | null = parseUgTabId(location.href);
  private url = location.href;

  get tabId(): string | null {
    return this.currentTabId;
  }

  start(): void {
    this.connect();
    void this.loadCachedTimeline();
    // UG may switch tabs without a page load (Q13): watch the URL.
    window.setInterval(() => {
      if (location.href === this.url) return;
      this.url = location.href;
      const id = parseUgTabId(location.href);
      if (id === this.currentTabId) return;
      this.currentTabId = id;
      this.resetTab();
      this.note('tab', `URL changed; tab ${id ?? 'none'}`);
      void this.loadCachedTimeline();
      this.emit('tab');
    }, 1000);
  }

  // --- Connection to the bridge
  private connect(): void {
    this.connectStartedMs ||= wallNowMs();
    const channel = new MessageChannel();
    channel.port1.onmessage = (e: MessageEvent) => this.onEvent(e.data as BridgeEvent);
    this.port?.close();
    this.port = channel.port1;
    const hello: BridgeConnect = { ugpaBridge: 'connect', v: BRIDGE_VERSION };
    window.postMessage(hello, '/', [channel.port2]);
    window.clearTimeout(this.connectTimer);
    this.connectTimer = window.setTimeout(() => {
      if (this.connected) return;
      if (wallNowMs() - this.connectStartedMs > CONNECT_GIVE_UP_MS) {
        this.engine = { ...this.engine, state: 'failed', reason: "the extension's page script didn't answer: reload this page" };
        this.emit('status');
        return;
      }
      this.connect();
    }, CONNECT_RETRY_MS);
  }

  private send(cmd: BridgeCommand): void {
    this.port?.postMessage(cmd);
  }

  private onEvent(e: BridgeEvent): void {
    switch (e.t) {
      case 'hello':
        this.connected = true;
        window.clearTimeout(this.connectTimer);
        break;
      case 'engine':
        if (e.info.state !== this.engine.state || e.info.reason !== this.engine.reason) this.note('engine', `${e.info.state} ${e.info.reason}`.trim());
        this.engine = e.info;
        if (e.info.state === 'found') this.applySpeedFactor();
        this.emit('status');
        break;
      case 'tab':
        this.meta = e.meta;
        this.emit('tab');
        break;
      case 'lyrics': {
        if (e.tabId !== null && this.currentTabId !== null && e.tabId !== this.currentTabId) break; // another tab's (navigation)
        const lines = e.markup ? parseUgLyrics(e.markup) : [];
        this.tabLyrics = { state: lines.length ? 'ok' : 'none', lines };
        this.note('lyrics', lines.length ? `${lines.length} lines` : 'none in the tab data');
        this.emit('lyrics');
        break;
      }
      case 'score':
        this.score = e.score;
        if (this.timelineSource === 'cache' && this.cachedDurationRaw !== null && e.score.durationRaw !== null && e.score.durationRaw !== this.cachedDurationRaw) {
          this.note('timeline', 'cached timeline is for another version of this tab: rescan');
          this.barScan = null;
          this.timelineSource = null;
        }
        this.note('score', `duration ${String(e.score.durationRaw)}, ${String(e.score.startTempoBpm)} bpm, ${e.score.parts.length} parts`);
        this.rebuild();
        this.emit('status');
        break;
      case 'sample': {
        this.sampleTimes.push(e.wallMs);
        if (this.sampleTimes.length > 120) this.sampleTimes.splice(0, this.sampleTimes.length - 120);
        if (this.clock.push(e.wallMs, e.sec) === 'jump') {
          this.lastJump = { wallMs: e.wallMs, sec: e.sec, cause: 'detected' };
          this.emit('jump');
        }
        break;
      }
      case 'status': {
        this.playStatus = e.status;
        this.clock.setPlaying(e.status === 0, e.wallMs);
        this.note('status', e.status === 0 ? 'playing' : e.status === 1 ? 'paused' : `status ${e.status}`);
        this.emit('status');
        break;
      }
      case 'jump':
        this.clock.jump(e.sec, e.wallMs);
        this.lastJump = { wallMs: e.wallMs, sec: e.sec, cause: e.cause };
        this.note('jump', `${e.cause} → ${e.sec.toFixed(3)} s`);
        this.emit('jump');
        break;
      case 'speed':
        this.clock.setSpeed(e.speed, e.wallMs);
        this.note('speed', `${e.speed}${e.own ? ' (song speed)' : ''}`);
        if (!e.own) {
          this.uiSpeed = e.speed;
          this.applySpeedFactor();
        }
        this.emit('status');
        break;
      case 'loop':
        this.loop = e.enabled;
        this.note('loop', e.enabled ? 'on' : 'off');
        this.emit('status');
        break;
      case 'volume':
        this.lastVolume = e.volume;
        break;
      case 'scan':
        this.onScan(e);
        break;
      case 'control': {
        const result: ControlResult = { action: e.action, ok: e.ok, detail: e.detail };
        this.pending.get(e.id)?.(result);
        this.pending.delete(e.id);
        break;
      }
      default:
        break;
    }
  }

  // --- Timeline
  private onScan(e: Extract<BridgeEvent, { t: 'scan' }>): void {
    this.scanning = { kind: e.kind, state: e.state, steps: e.steps, detail: e.detail };
    if (e.state !== 'running') this.note('scan', `${e.kind}: ${e.state} ${e.detail}`);
    if (e.state === 'done' && e.points) {
      this.barScan = e.points;
      this.timelineSource = 'scan';
      this.rebuild();
      void this.saveTimeline();
    }
    this.emit('scan');
  }

  private rebuild(): void {
    if (!this.barScan || this.barScan.length === 0) {
      this.built = null;
    } else {
      this.built = buildTimeline({
        barStarts: this.barScan.map((p) => p.sec),
        endSec: scoreEndSec(this.score?.durationRaw ?? null),
        tempoBpm: this.score?.startTempoBpm ?? null,
      });
    }
    this.emit('timeline');
  }

  private async loadCachedTimeline(): Promise<void> {
    const id = this.currentTabId;
    if (!id) return;
    const cached = await loadJson<TimelineCacheV2>(`timeline:${id}`);
    if (id !== this.currentTabId || cached?.schema !== TIMELINE_SCHEMA || this.timelineSource === 'scan') return;
    const known = this.score?.durationRaw ?? null;
    if (known !== null && cached.scoreDurationRaw !== null && known !== cached.scoreDurationRaw) {
      this.note('timeline', 'cached timeline is for another version of this tab: rescan');
      return;
    }
    this.barScan = cached.barStarts.map((sec) => ({ sec, measureIndex: null }));
    this.timelineSource = 'cache';
    this.cachedDurationRaw = cached.scoreDurationRaw;
    this.note('timeline', `loaded from cache (${cached.savedAt})`);
    this.rebuild();
  }

  private async saveTimeline(): Promise<void> {
    const id = this.currentTabId;
    if (!id || !this.barScan) return;
    const record: TimelineCacheV2 = {
      schema: TIMELINE_SCHEMA,
      tabId: id,
      savedAt: new Date().toISOString(),
      scoreDurationRaw: this.score?.durationRaw ?? null,
      barStarts: this.barScan.map((p) => p.sec),
    };
    await saveJson(`timeline:${id}`, record);
  }

  private resetTab(): void {
    this.clock = new TabClock();
    this.barScan = null;
    this.built = null;
    this.timelineSource = null;
    this.score = null;
    this.meta = null;
    this.tabLyrics = { state: 'waiting', lines: [] };
    this.lastJump = null;
    this.scanning = null;
    this.send({ t: 'resend' });
  }

  // --- UgAdapter
  tabInfo(): TabInfo {
    return {
      id: this.currentTabId ?? this.meta?.id ?? null,
      url: location.href,
      title: this.meta?.title ?? null,
      artist: this.meta?.artist ?? null,
      siteVideoId: this.meta?.ugVideo?.youTubeVideoId ?? null,
    };
  }

  timeline(): Timeline | null {
    return this.built;
  }

  lyrics(): TabLyrics {
    return this.tabLyrics;
  }

  position(wallMs = wallNowMs()): TabPosition | null {
    const r = this.clock.read(wallMs);
    if (!r) return null;
    return {
      wallMs,
      tauSec: r.tauSec,
      playing: r.playing,
      speed: this.clock.speed,
      rate: r.rate,
      quality: r.quality,
      segmentAgeMs: r.segmentAgeMs,
      residualMs: r.residualMs,
      epoch: r.epoch,
      place: this.built ? locate(this.built, r.tauSec) : null,
    };
  }

  volume(): number | null {
    return this.lastVolume;
  }

  scan(kind: ScanKind): void {
    if (!this.connected) {
      this.scanning = { kind, state: 'failed', steps: 0, detail: "Not connected to UG's player." };
      this.emit('scan');
      return;
    }
    this.scanning = { kind, state: 'running', steps: 0, detail: '' };
    this.emit('scan');
    this.send({ t: 'scan', kind });
  }

  setSpeedFactor(factor: number): void {
    if (!(factor > 0) || factor === this.speedFactor) return;
    this.speedFactor = factor;
    this.applySpeedFactor();
  }

  speedInfo(): { ui: number | null; factor: number } {
    return { ui: this.uiSpeed, factor: this.speedFactor };
  }

  /** Sets the engine to UG's own speed × the song factor (UG's display keeps showing its own, Q17). */
  private applySpeedFactor(): void {
    if (this.engine.state !== 'found') return; // re-applied when the engine is found
    // Until UG's own control has set a speed, UG plays at the speed the clock knows (100% at load).
    const ui = this.uiSpeed ?? this.clock.speed;
    if (this.uiSpeed === null && this.speedFactor === 1) return;
    this.uiSpeed = ui;
    const target = Math.round(ui * this.speedFactor * 1000) / 1000;
    if (Math.abs(target - this.clock.speed) < 0.0005) return;
    void this.control('speed', target);
  }

  scanState(): ScanState | null {
    return this.scanning;
  }

  control(action: ControlAction, value?: number): Promise<ControlResult> {
    const id = ++this.controlSeq;
    return new Promise((resolve) => {
      const done = (r: ControlResult): void => {
        this.controlLog.push(r);
        if (this.controlLog.length > 50) this.controlLog.shift();
        this.note('control', `${r.action} ${r.ok ? 'ok' : 'FAILED'}: ${r.detail}`);
        this.emit('control');
        resolve(r);
      };
      this.pending.set(id, done);
      window.setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        done({ action, ok: false, detail: 'No answer from the page script.' });
      }, CONTROL_TIMEOUT_MS);
      this.send({ t: 'control', id, action, value });
    });
  }

  onChange(listener: (change: AdapterChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Readings per second over the last 2 s (the clock poll runs at ~30/s while playing). */
  private sampleRate(now: number): number {
    return this.sampleTimes.filter((t) => t > now - 2000).length / 2;
  }

  layers(): AdapterLayer[] {
    const now = wallNowMs();
    const layers: AdapterLayer[] = [];
    layers.push(
      this.connected
        ? { name: 'Page script', state: 'ok', detail: 'connected' }
        : { name: 'Page script', state: this.engine.state === 'failed' ? 'failed' : 'waiting', detail: this.engine.reason },
    );
    if (this.connected) {
      const e = this.engine;
      if (e.state === 'found') {
        layers.push({
          name: "UG's player",
          state: e.missing.length ? 'warn' : 'ok',
          detail: e.missing.length ? `found, but missing: ${e.missing.join(', ')}` : `found${e.version ? ` (engine ${e.version})` : ''}`,
        });
      } else {
        layers.push({ name: "UG's player", state: e.state === 'failed' ? 'failed' : 'waiting', detail: e.reason });
      }
    }
    if (this.engine.state === 'found') {
      const r = this.clock.read(now);
      const perSec = this.sampleRate(now);
      if (!r) layers.push({ name: 'Clock', state: 'waiting', detail: 'no reading yet' });
      else if (!r.playing) layers.push({ name: 'Clock', state: 'ok', detail: 'paused' });
      else if (perSec < 10) layers.push({ name: 'Clock', state: 'warn', detail: `only ${perSec.toFixed(0)} readings/s` });
      else layers.push({ name: 'Clock', state: 'ok', detail: `${perSec.toFixed(0)} readings/s, ${r.quality}${r.residualMs !== null ? `, ±${r.residualMs.toFixed(0)} ms` : ''}` });
      layers.push(
        this.score
          ? { name: 'Score info', state: 'ok', detail: `${this.score.parts.length} parts, ${String(this.score.startTempoBpm ?? '?')} bpm, ${this.score.nmeasures !== null ? `UG counts ${this.score.nmeasures} bars` : 'no bar count'}${this.score.haveAnacrusis ? ', starts with a pickup bar' : ''}` }
          : { name: 'Score info', state: 'warn', detail: 'not received (the player loaded before we hooked it): bars still work; reload to get it' },
      );
    }
    const t = this.built;
    if (!t) layers.push({ name: 'Timeline', state: 'waiting', detail: 'no bar scan yet: pause UG, turn its loop off, click "Scan bars"' });
    else {
      // Skipped rests that were split are expected, not a warning.
      const worrying = t.problems.filter((p) => !/the scan skipped/.test(p));
      // UG's own bar count (onScoreLoaded nmeasures) is the check on the scan and the rest splitting.
      const ugBars = this.score?.nmeasures ?? null;
      const countCheck = ugBars === null ? '' : ugBars === t.bars.length ? ', same as UG' : `, but UG counts ${ugBars}`;
      if (ugBars !== null && ugBars !== t.bars.length) worrying.push('bar count differs from UG');
      const beats = t.beatSec === null ? 'downbeats only' : `beat ${t.beatSec.toFixed(3)} s = ♩ ${(60 / t.beatSec).toFixed(0)} (from ${t.beatSource})`;
      layers.push({
        name: 'Timeline',
        state: worrying.length ? 'warn' : 'ok',
        detail: `${t.bars.length} bars from ${this.timelineSource ?? '?'}${countCheck}; ${beats}${t.problems.length ? `; ${t.problems.length} note(s)` : ''}`,
      });
    }
    const ly = this.tabLyrics;
    layers.push(
      ly.state === 'ok'
        ? { name: 'Lyrics', state: 'ok', detail: `${ly.lines.length} lines from the tab` }
        : ly.state === 'none'
          ? { name: 'Lyrics', state: 'ok', detail: 'this tab has none' }
          : { name: 'Lyrics', state: 'waiting', detail: "not seen yet (UG loads them with the tab; reload the page if this stays)" },
    );
    return layers;
  }

  diagnostics(): unknown {
    const now = wallNowMs();
    const t = this.built;
    const pick = (points: ScanPoint[] | null) =>
      points ? { count: points.length, first: points.slice(0, 24), last: points.slice(-6) } : null;
    return {
      report: 'ugpa.diagnostics/1',
      extensionVersion: chrome.runtime?.getManifest?.().version ?? null,
      at: new Date().toISOString(),
      url: location.href,
      tab: this.tabInfo(),
      layers: this.layers(),
      engine: this.engine,
      position: this.position(now),
      readingsPerSec: this.sampleRate(now),
      playStatus: this.playStatus,
      loop: this.loop,
      volume: this.lastVolume,
      lastJump: this.lastJump,
      score: this.score ? { ...this.score, json: this.score.json.slice(0, 30_000) } : null,
      scoreEndSecAssumed: scoreEndSec(this.score?.durationRaw ?? null),
      timeline: t
        ? {
            source: this.timelineSource,
            bars: t.bars.length,
            endSec: t.endSec,
            beatSec: t.beatSec,
            beatSource: t.beatSource,
            problems: t.problems,
            firstBars: t.bars.slice(0, 12).map((b) => ({ startSec: b.startSec, durSec: b.durSec, beats: b.beats.length, uneven: b.beatsUneven, split: b.split })),
          }
        : null,
      barScan: pick(this.barScan),
      scanState: this.scanning,
      controls: this.controlLog,
      log: this.log.slice(-80),
      userAgent: navigator.userAgent,
    };
  }

  private note(kind: string, detail: string): void {
    this.log.push({ wallMs: Math.round(wallNowMs()), kind, detail });
    if (this.log.length > LOG_CAP) this.log.shift();
  }

  private emit(change: AdapterChange): void {
    for (const l of this.listeners) {
      try {
        l(change);
      } catch (err) {
        console.warn('[UG Play-Along] adapter listener failed', err);
      }
    }
  }
}
