// UG bridge (MAIN world): finds UG's player engine, hooks it, and relays what it says to the
// isolated-world adapter. Hooks and relays only; all logic lives in the adapter and core.
// Evidence for every hook: docs/INVESTIGATION.md Q2–Q10 (probe v2, 2026-12-05).
//
// - Clock: polls api.requestPlaybackSecond() (answered synchronously) at ~30 Hz while playing.
//   The answers to our own requests are not passed on to UG, whose handler would otherwise
//   dispatch a Redux update for each one.
// - Events: play status, play-head jumps, loop, speed (seen in UG's SetPlaybackSpeed calls),
//   volume, and the score summary from onScoreLoaded.
// - Bar scan: rewind, read the clock (the song start: rewind fires no position event), then step
//   bar by bar; afterwards the position is restored. The step skips bars with no notes.
// - Control tests: play, pause, seek, speed, volume through the api, for Phase 2's report.
// - Lyrics: UG fetches the tab data (/v1/tab/pro/meta?id=…, Q1/Q3) with fetch(); a copy of the
//   response's `lyrics` markup is passed on. The response itself goes to UG untouched.

import { BRIDGE_VERSION, isBridgeConnect, type BridgeCommand, type BridgeEvent, type ControlAction, type EngineInfo, type ScanKind, type ScanPoint, type ScoreInfo, type TabMeta } from '../protocol';
import { locateXtz, type XtzApi, type XtzModule } from './xtz-locate';

type Fn = (...args: unknown[]) => unknown;

const wallMs = (): number => performance.timeOrigin + performance.now();
const sleep = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms));
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const POLL_MS = 33;
const PAUSED_POLL_EVERY = 8; // ~4 Hz while not playing
// Look for the player often while the page loads: UG loads the score right after creating its
// player, and the score summary (onScoreLoaded) is sent only once. Checking once a second missed it.
const LOCATE_FAST_MS = 50;
const LOCATE_SLOW_MS = 1000;
/** Keep checking fast this long after start even with no player yet (UG builds it after page load). */
const LOCATE_FAST_FOR_MS = 120_000;
const LOCATE_FAIL_AFTER_MS = 60_000;
const WATCHDOG_MS = 2000;
const SCAN_STEP_TIMEOUT_MS = 300;
const SCAN_MAX_STEPS = 2000;
const SCORE_JSON_CAP = 300_000;

const REQUIRED_METHODS = [
  '_wasmCallSafe', 'play', 'pause', 'rewind', 'requestPlaybackSecond', 'setPlayPositionByTime', 'setPlaybackSpeed',
  'setGeneralVolume', 'movePlaybackPositionToNextMeasure',
];
const REQUIRED_CALLBACKS = [
  'onPlaybackSecondResponse', 'onPlaybackPositionChanged', 'onPlaybackStatusChanged', 'onPlayHeadPositionSet',
  'onLoopEnabledChanged', 'onScoreLoaded', 'onGeneralAudioStateChanged',
];
const HOOKED = Symbol('ugpaHooked');
const TAB_META_RE = /\/v1\/tab\/pro\/meta\?(?:.*&)?id=(\d+)/;

export class UgBridge {
  private port: MessagePort | null = null;
  private engine: EngineInfo = { state: 'waiting', reason: 'starting', version: null, missing: [] };
  private api: XtzApi | null = null;
  private module: XtzModule | null = null;
  private canvasSinceMs: number | null = null;
  private status: number | null = null;
  private speed: number | null = null;
  /** The speed UG's own control last set (ours may differ: the song speed, F2). */
  private uiSpeed: number | null = null;
  private ownSpeedCall = false;
  private loop: boolean | null = null;
  private score: ScoreInfo | null = null;
  private lastSec: number | null = null;
  private ownRequest = false;
  private scanning = false;
  private positionCount = 0;
  private lastPosition: unknown[] = [];
  private pollTick = 0;
  private readonly startedMs = performance.now();
  private lyrics: Extract<BridgeEvent, { t: 'lyrics' }> | null = null;

  start(): void {
    this.hookFetch();
    window.addEventListener('message', (e) => {
      if (e.source !== window || !isBridgeConnect(e.data) || !e.ports[0]) return;
      this.port?.close();
      this.port = e.ports[0];
      this.port.onmessage = (m: MessageEvent) => this.onCommand(m.data as BridgeCommand);
      this.send({ t: 'hello', v: BRIDGE_VERSION });
      this.resend();
    });
    this.locateLoop();
    window.setInterval(() => this.poll(), POLL_MS);
    window.setInterval(() => this.watchdog(), WATCHDOG_MS);
  }

  private send(event: BridgeEvent): void {
    try {
      this.port?.postMessage(event);
    } catch {
      /* the adapter went away (extension reloaded) */
    }
  }

  private resend(): void {
    this.send({ t: 'engine', info: this.engine });
    if (this.lyrics) this.send(this.lyrics);
    if (!this.api) return;
    this.send({ t: 'tab', meta: readTabMeta() });
    if (this.score) this.send({ t: 'score', wallMs: wallMs(), score: this.score });
    if (this.uiSpeed !== null) this.send({ t: 'speed', wallMs: wallMs(), speed: this.uiSpeed, own: false });
    if (this.speed !== null && this.speed !== this.uiSpeed) this.send({ t: 'speed', wallMs: wallMs(), speed: this.speed, own: true });
    if (this.loop !== null) this.send({ t: 'loop', wallMs: wallMs(), enabled: this.loop });
    if (this.status !== null) this.send({ t: 'status', wallMs: wallMs(), status: this.status });
    this.requestSecond();
  }

  /** Copies the lyrics out of UG's tab-data response (runs at document_start, before UG's fetch). */
  private hookFetch(): void {
    const original = window.fetch;
    if (typeof original !== 'function') return;
    const bridge = this;
    window.fetch = function ugpaFetch(this: unknown, ...args: Parameters<typeof fetch>): Promise<Response> {
      const result = original.apply(this, args);
      try {
        const input = args[0];
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input instanceof Request ? input.url : '';
        const m = TAB_META_RE.exec(url);
        if (m) {
          result
            .then((res) => (res.ok ? res.clone().json() : null))
            .then((body: unknown) => {
              const markup = (body as { lyrics?: unknown } | null)?.lyrics;
              bridge.lyrics = { t: 'lyrics', tabId: m[1]!, markup: typeof markup === 'string' && markup.trim() ? markup : null };
              bridge.send(bridge.lyrics);
            })
            .catch(() => undefined);
        }
      } catch {
        /* never get in UG's way */
      }
      return result;
    } as typeof fetch;
  }

  private setEngine(state: EngineInfo['state'], reason: string): void {
    if (this.engine.state === state && this.engine.reason === reason) return;
    this.engine = { ...this.engine, state, reason };
    this.send({ t: 'engine', info: this.engine });
  }

  // --- Finding the engine
  private locateLoop(): void {
    if (this.api) return;
    if (!document.getElementById('xtz_canvas')) {
      this.canvasSinceMs = null;
      this.setEngine('waiting', "no UG player on this page (yet)");
      const early = performance.now() - this.startedMs < LOCATE_FAST_FOR_MS;
      window.setTimeout(() => this.locateLoop(), early ? LOCATE_FAST_MS : LOCATE_SLOW_MS);
      return;
    }
    this.canvasSinceMs ??= wallMs();
    const r = locateXtz(window);
    if (r.ok) {
      this.attach(r.api, r.module);
      return;
    }
    const failed = wallMs() - this.canvasSinceMs > LOCATE_FAIL_AFTER_MS;
    this.setEngine(failed ? 'failed' : 'waiting', r.reason);
    window.setTimeout(() => this.locateLoop(), failed ? LOCATE_SLOW_MS : LOCATE_FAST_MS);
  }

  /** UG may replace the engine objects (e.g. a new tab without a page reload): re-attach. */
  private watchdog(): void {
    if (!this.api) return;
    const r = locateXtz(window);
    if (!r.ok) return;
    const callback = r.module.onPlaybackSecondResponse as { [HOOKED]?: boolean } | undefined;
    if (r.api !== this.api || r.module !== this.module || !callback?.[HOOKED]) this.attach(r.api, r.module);
  }

  private attach(api: XtzApi, module: XtzModule): void {
    this.api = api;
    this.module = module;
    const missing = [
      ...REQUIRED_METHODS.filter((m) => typeof api[m] !== 'function').map((m) => `api.${m}`),
      ...REQUIRED_CALLBACKS.filter((c) => typeof module[c] !== 'function').map((c) => `Module.${c}`),
    ];
    this.hookCalls(api);
    this.hookCallbacks(module);
    this.engine = { state: 'found', reason: '', version: typeof api.version === 'string' ? api.version : null, missing };
    this.resend();
  }

  // --- Hooks (they never throw into UG and always call the original)
  private hookCalls(api: XtzApi): void {
    const original = api._wasmCallSafe as (Fn & { [HOOKED]?: boolean }) | undefined;
    if (typeof original !== 'function' || original[HOOKED]) return;
    const self = this;
    const wrapped = function (this: unknown, name: string, ...rest: unknown[]): unknown {
      try {
        self.onCall(name, rest[2]);
      } catch {
        /* ignore */
      }
      return original.call(this, name, ...rest);
    };
    (wrapped as { [HOOKED]?: boolean })[HOOKED] = true;
    api._wasmCallSafe = wrapped;
  }

  private onCall(name: string, args: unknown): void {
    const first = Array.isArray(args) ? num(args[0]) : null;
    if (name === 'SetPlaybackSpeed' && first !== null) {
      this.speed = first;
      if (!this.ownSpeedCall) this.uiSpeed = first;
      this.send({ t: 'speed', wallMs: wallMs(), speed: first, own: this.ownSpeedCall });
    } else if (name === 'SetPlayPositionByTime' && first !== null && !this.scanning) {
      this.send({ t: 'jump', wallMs: wallMs(), sec: first, cause: 'seek' });
    }
  }

  private hookCallbacks(module: XtzModule): void {
    const handlers: Record<string, (args: unknown[]) => boolean | void> = {
      // Returning true swallows the call (only for answers to our own clock requests).
      onPlaybackSecondResponse: (a) => {
        const sec = num(a[0]);
        if (sec !== null) {
          this.lastSec = sec;
          if (!this.scanning) this.send({ t: 'sample', wallMs: wallMs(), sec, src: 'poll' });
        }
        return this.ownRequest;
      },
      onPlaybackPositionChanged: (a) => {
        this.positionCount++;
        this.lastPosition = a;
        const sec = num(a[0]);
        if (sec !== null && !this.scanning) this.send({ t: 'sample', wallMs: wallMs(), sec, src: 'note' });
      },
      onPlaybackStatusChanged: (a) => {
        const status = num(a[0]);
        if (status === null) return;
        this.status = status;
        this.send({ t: 'status', wallMs: wallMs(), status });
      },
      onPlayHeadPositionSet: (a) => {
        const sec = num(a[1]);
        if (sec !== null && !this.scanning) this.send({ t: 'jump', wallMs: wallMs(), sec, cause: 'playhead' });
      },
      onLoopEnabledChanged: (a) => {
        this.loop = Boolean(a[0]);
        this.send({ t: 'loop', wallMs: wallMs(), enabled: this.loop });
      },
      onScoreLoaded: (a) => {
        this.score = summarizeScore(a[1]);
        this.send({ t: 'score', wallMs: wallMs(), score: this.score });
      },
      onGeneralAudioStateChanged: (a) => {
        const volume = num(a[0]);
        if (volume !== null) this.send({ t: 'volume', volume, muted: Boolean(a[2]) });
      },
    };
    for (const [key, handle] of Object.entries(handlers)) {
      const original = module[key] as (Fn & { [HOOKED]?: boolean }) | undefined;
      if (typeof original !== 'function' || original[HOOKED]) continue;
      const wrapped = function (this: unknown, ...args: unknown[]): unknown {
        let swallow: boolean | void = false;
        try {
          swallow = handle(args);
        } catch {
          /* ignore */
        }
        return swallow ? undefined : original.apply(this, args);
      };
      (wrapped as { [HOOKED]?: boolean })[HOOKED] = true;
      module[key] = wrapped;
    }
  }

  // --- Clock
  private requestSecond(): void {
    const request = this.api?.requestPlaybackSecond;
    if (typeof request !== 'function') return;
    this.ownRequest = true;
    try {
      (request as Fn).call(this.api);
    } catch {
      /* engine not ready */
    } finally {
      this.ownRequest = false;
    }
  }

  private poll(): void {
    if (!this.api || this.scanning) return;
    this.pollTick++;
    if (this.status !== 0 && this.pollTick % PAUSED_POLL_EVERY !== 0) return;
    this.requestSecond();
  }

  // --- Commands
  private onCommand(cmd: BridgeCommand): void {
    if (cmd.t === 'resend') this.resend();
    else if (cmd.t === 'scan') void this.scan(cmd.kind);
    else if (cmd.t === 'control') this.control(cmd.id, cmd.action, cmd.value);
  }

  private control(id: number, action: ControlAction, value?: number): void {
    const api = this.api;
    const reply = (ok: boolean, detail: string): void => this.send({ t: 'control', id, action, ok, detail });
    if (!api) return reply(false, "UG's player isn't connected.");
    const method = { play: 'play', pause: 'pause', seek: 'setPlayPositionByTime', speed: 'setPlaybackSpeed', volume: 'setGeneralVolume' }[action];
    const fn = api[method];
    if (typeof fn !== 'function') return reply(false, `api.${method} is missing.`);
    const args = action === 'play' ? [false] : action === 'pause' ? [] : [value];
    if (action !== 'play' && action !== 'pause' && num(value) === null) return reply(false, 'No value given.');
    try {
      this.ownSpeedCall = action === 'speed';
      try {
        (fn as Fn).apply(api, args);
      } finally {
        this.ownSpeedCall = false;
      }
      reply(true, `api.${method}(${args.map(String).join(', ')}) called.`);
    } catch (err) {
      reply(false, `api.${method} threw: ${String(err)}`);
    }
  }

  /** Steps the engine bar by bar from the song start, then restores the position. */
  private async scan(kind: ScanKind): Promise<void> {
    const api = this.api;
    const fail = (detail: string): void => this.send({ t: 'scan', kind, state: 'failed', steps: 0, detail });
    if (!api) return fail("UG's player isn't connected.");
    if (this.scanning) return fail('A scan is already running.');
    if (this.status === 0) return fail("Pause UG's player first.");
    if (this.loop === true) return fail("Turn off UG's loop first: it limits the scan to the loop.");
    const stepMethod = 'movePlaybackPositionToNextMeasure';
    for (const m of ['rewind', stepMethod, 'setPlayPositionByTime']) {
      if (typeof api[m] !== 'function') return fail(`api.${m} is missing.`);
    }
    this.requestSecond();
    const startSec = this.lastSec;
    this.scanning = true;
    const points: ScanPoint[] = [];
    // One engine action, then wait for its position event (they arrive on the next frame, ~16 ms).
    const step = async (method: string): Promise<boolean> => {
      const before = this.positionCount;
      const t0 = wallMs();
      (api[method] as Fn).call(api);
      while (this.positionCount === before && wallMs() - t0 < SCAN_STEP_TIMEOUT_MS) await sleep(4);
      if (this.positionCount === before) return false;
      const sec = num(this.lastPosition[0]);
      const prev = points[points.length - 1];
      if (sec === null || (prev && Math.abs(sec - prev.sec) < 1e-6)) return false;
      points.push({ sec, measureIndex: num(this.lastPosition[3]) });
      return true;
    };
    try {
      await step('rewind');
      if (points.length === 0) {
        // Rewind fired no position event (Phase 2 test): read where it went.
        this.requestSecond();
        if (this.lastSec !== null) points.push({ sec: this.lastSec, measureIndex: null });
      }
      let misses = 0;
      for (let i = 0; i < SCAN_MAX_STEPS && misses < 3; i++) {
        misses = (await step(stepMethod)) ? 0 : misses + 1;
        if (i % 20 === 0) this.send({ t: 'scan', kind, state: 'running', steps: points.length, detail: '' });
      }
      if (startSec !== null) (api.setPlayPositionByTime as Fn).call(api, startSec);
      this.send({ t: 'scan', kind, state: 'done', steps: points.length, detail: `${points.length} ${kind}s`, points });
    } catch (err) {
      this.send({ t: 'scan', kind, state: 'failed', steps: points.length, detail: `Scan failed: ${String(err)}` });
    } finally {
      this.scanning = false;
      this.requestSecond();
    }
  }
}

function readTabMeta(): TabMeta {
  const empty: TabMeta = { id: null, title: null, artist: null, type: null, ugVideo: null };
  try {
    const data = (window as unknown as { UGAPP?: { store?: { page?: { data?: Record<string, unknown> } } } }).UGAPP?.store?.page?.data;
    const tab = data?.tab as Record<string, unknown> | undefined;
    const video = (data?.tab_view as Record<string, unknown> | undefined)?.tabVideoSync as Record<string, unknown> | null | undefined;
    const str = (v: unknown): string | null => (typeof v === 'string' || typeof v === 'number' ? String(v) : null);
    return {
      id: str(tab?.id),
      title: str(tab?.song_name),
      artist: str(tab?.artist_name),
      type: str(tab?.type),
      ugVideo: video && typeof video.youTubeVideoId === 'string' ? { youTubeVideoId: video.youTubeVideoId, videoPointsUrl: str(video.videoPointsUrl) ?? '' } : null,
    };
  } catch {
    return empty;
  }
}

function summarizeScore(raw: unknown): ScoreInfo {
  const json = typeof raw === 'string' ? raw : '';
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(json) as Record<string, unknown>;
  } catch {
    /* keep empty */
  }
  const marks = Array.isArray(parsed.marks) ? (parsed.marks as Record<string, unknown>[]) : [];
  const parts = Array.isArray(parsed.parts) ? (parsed.parts as Record<string, unknown>[]) : [];
  return {
    keys: Object.keys(parsed),
    durationRaw: num(parsed.duration),
    startTempoBpm: num(parsed.startTempoBpm),
    nmeasures: num(parsed.nmeasures),
    haveAnacrusis: typeof parsed.haveAnacrusis === 'boolean' ? parsed.haveAnacrusis : null,
    marks: marks.map((m) => ({ name: String(m.name ?? ''), time: num(m.time) ?? NaN })).filter((m) => Number.isFinite(m.time)),
    parts: parts.map((p) => String(p.partName ?? '')),
    json: json.length > SCORE_JSON_CAP ? `${json.slice(0, SCORE_JSON_CAP)}…(truncated, ${json.length} chars)` : json,
  };
}
