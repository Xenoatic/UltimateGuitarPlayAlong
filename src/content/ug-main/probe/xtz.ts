// Hooks UG's player engine ("xtz") once it exists and records what flows between UG's UI and
// the engine: UI → engine calls (api._wasmCallSafe(name, …): Play, Pause, SetPlaybackSpeed, …)
// and engine → UI callbacks (Module.on…: position, status, …). While the probe runs it also
// reads the engine's clock (requestPlaybackSecond) and, on request only, runs the bar scan,
// the one test that moves UG's cursor. Locating the engine: src/adapters/ug/main/xtz-locate.ts.

import { locateXtz, type XtzApi, type XtzModule } from '../../../adapters/ug/main/xtz-locate';
import type { XtzLive } from '../../../shared/probe';
import type { ProbeState } from './state';
import { describe, round, wallMs } from './util';

const LOCATE_EVERY_MS = 1000;
const LOCATE_GIVE_UP_MS = 5 * 60_000;
const CLOCK_POLL_MS = 50; // 20 Hz while playing, 2 Hz while paused
const TUPLE_CAP = 40_000;
const SCAN_MAX_STEPS = 1500;
const SCAN_STEP_TIMEOUT_MS = 300;
/** Called on every frame, scroll or mouse move: counted, not logged one by one. */
const NOISY_CALLS = new Set(['Render', 'Update', 'MouseMove', 'MouseWheel', 'RequestPlaybackSecond', 'SetScrollOffset', 'ResizeSurface']);
/** Recorded as compact tuples instead of events. */
const TUPLE_CALLBACKS = new Set(['onPlaybackPositionChanged', 'onPlaybackSecondResponse']);

type Fn = (...args: unknown[]) => unknown;

const sanitize = (args: unknown[]): unknown[] =>
  args.map((a) => {
    if (typeof a === 'number') return round(a, 6);
    if (typeof a === 'boolean') return a;
    if (typeof a === 'string') return a.length > 500 ? `${a.slice(0, 500)}…(${a.length})` : a;
    return describe(a, 100);
  });

const sleep = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms));

export class XtzRecorder {
  readonly live: XtzLive = { state: 'waiting', reason: 'starting', playing: null, sec: null, measure: null, speed: null, scan: '' };
  private api: XtzApi | null = null;
  private ctx: BaseAudioContext | null = null;
  private located: unknown = null;
  private locateAttempts = 0;
  private readonly problems: string[] = [];
  private readonly callCounts: Record<string, number> = {};
  private readonly callbackCounts: Record<string, number> = {};
  private readonly positions: unknown[][] = [];
  private readonly seconds: unknown[][] = [];
  private positionCount = 0;
  private lastPosition: unknown[] = [];
  private pendingRequestMs: number | null = null;
  private inRequest = false;
  private pollTick = 0;
  private scanning = false;
  private scanResult: unknown = null;

  constructor(private readonly state: ProbeState) {}

  start(): void {
    const startedMs = wallMs();
    const timer = window.setInterval(() => {
      const timedOut = wallMs() - startedMs > LOCATE_GIVE_UP_MS;
      if (!document.getElementById('xtz_canvas')) {
        this.live.reason = "waiting for UG's player (canvas#xtz_canvas)";
      } else {
        this.locateAttempts++;
        const r = locateXtz(window);
        if (r.ok) {
          window.clearInterval(timer);
          this.onFound(r.api, r.module);
          return;
        }
        this.live.reason = r.reason;
      }
      if (timedOut) {
        window.clearInterval(timer);
        this.live.state = 'failed';
      }
    }, LOCATE_EVERY_MS);
    window.setInterval(() => this.pollClock(), CLOCK_POLL_MS);
  }

  private onFound(api: XtzApi, module: XtzModule): void {
    this.api = api;
    const ctx = api._xtzAudioModule?.audioContext;
    this.ctx = ctx instanceof BaseAudioContext ? ctx : null;
    if (!this.ctx) this.problems.push('api._xtzAudioModule.audioContext not found: no ctxTime in samples');
    const proto = Object.getPrototypeOf(api) as object | null;
    this.located = {
      atMs: round(wallMs(), 1),
      attempts: this.locateAttempts,
      apiMethods: proto ? Object.getOwnPropertyNames(proto).sort() : [],
      apiOwnKeys: Object.keys(api).sort(),
      moduleCallbacks: Object.keys(module).filter((k) => /^on[A-Z]/.test(k)).sort(),
      audioContext: this.ctx ? { sampleRate: this.ctx.sampleRate, state: this.ctx.state, baseLatency: (this.ctx as AudioContext).baseLatency, outputLatency: (this.ctx as AudioContext).outputLatency } : null,
    };
    this.hookCalls(api);
    this.hookCallbacks(module);
    this.live.state = 'found';
    this.live.reason = '';
  }

  private ctxTime(): number | null {
    return this.ctx ? round(this.ctx.currentTime, 6) : null;
  }

  // --- UI → engine
  private hookCalls(api: XtzApi): void {
    const original = api._wasmCallSafe;
    if (typeof original !== 'function') {
      this.problems.push('api._wasmCallSafe missing: UI → engine calls not recorded');
      return;
    }
    const onCall = (name: string, args: unknown[]): void => this.onCall(name, args);
    api._wasmCallSafe = function (this: unknown, name: string, returnType: string, argTypes: string[], args: unknown[]): unknown {
      try {
        onCall(name, Array.isArray(args) ? args : []);
      } catch {
        /* never break UG */
      }
      return original.call(this, name, returnType, argTypes, args);
    };
  }

  private onCall(name: string, args: unknown[]): void {
    this.state.counts.xtzCalls++;
    this.callCounts[name] = (this.callCounts[name] ?? 0) + 1;
    if (name === 'SetPlaybackSpeed' && typeof args[0] === 'number') this.live.speed = args[0];
    if (NOISY_CALLS.has(name) || this.scanning) return;
    this.state.record(this.state.xtzEvents, `call.${name}`, { args: sanitize(args), ctxTime: this.ctxTime(), sec: this.live.sec });
  }

  // --- engine → UI
  private hookCallbacks(module: XtzModule): void {
    let hooked = 0;
    for (const key of Object.keys(module)) {
      const original = module[key];
      if (!/^on[A-Z]/.test(key) || typeof original !== 'function') continue;
      const onCallback = (args: unknown[]): void => this.onCallback(key, args);
      module[key] = function (this: unknown, ...args: unknown[]): unknown {
        try {
          onCallback(args);
        } catch {
          /* never break UG */
        }
        return (original as Fn).apply(this, args);
      };
      hooked++;
    }
    if (!hooked) this.problems.push('no Module.on… callbacks found: engine → UI events not recorded');
  }

  private onCallback(key: string, args: unknown[]): void {
    this.state.counts.xtzCallbacks++;
    this.callbackCounts[key] = (this.callbackCounts[key] ?? 0) + 1;
    const t = round(wallMs(), 1);
    if (key === 'onPlaybackPositionChanged') {
      this.positionCount++;
      this.lastPosition = args;
      if (typeof args[0] === 'number') this.live.sec = round(args[0], 3);
      if (typeof args[3] === 'number') this.live.measure = args[3];
      if (this.positions.length < TUPLE_CAP) this.positions.push([t, this.ctxTime(), ...sanitize(args)]);
    } else if (key === 'onPlaybackSecondResponse') {
      const ots = this.ctx && 'getOutputTimestamp' in this.ctx ? (this.ctx as AudioContext).getOutputTimestamp() : null;
      if (this.seconds.length < TUPLE_CAP) {
        this.seconds.push([
          t,
          this.pendingRequestMs === null ? null : round(this.pendingRequestMs, 1),
          this.inRequest ? 1 : 0,
          ...sanitize(args),
          this.ctxTime(),
          ots?.contextTime === undefined ? null : round(ots.contextTime, 6),
          ots?.performanceTime === undefined ? null : round(performance.timeOrigin + ots.performanceTime, 1),
        ]);
      }
      this.pendingRequestMs = null;
    } else if (key === 'onPlaybackStatusChanged') {
      this.live.playing = args[0] === 0; // UG: status 0 → setIsPlaying(true)
    }
    if (!TUPLE_CALLBACKS.has(key) && !this.scanning) {
      this.state.record(this.state.xtzEvents, `cb.${key}`, { args: sanitize(args), ctxTime: this.ctxTime(), sec: this.live.sec });
    }
  }

  // --- The engine's clock, read the way UG's chords mode does (requestPlaybackSecond).
  private pollClock(): void {
    const api = this.api;
    if (!api || this.scanning) return;
    this.pollTick++;
    if (!this.live.playing && this.pollTick % 10 !== 0) return;
    const request = api.requestPlaybackSecond;
    if (typeof request !== 'function') return;
    this.pendingRequestMs = wallMs();
    this.inRequest = true;
    try {
      (request as Fn).call(api);
    } catch {
      /* recorded as a missing response */
    } finally {
      this.inRequest = false;
    }
  }

  // --- Bar scan: rewind, then "next bar" until the end, then back to where it was.
  // Shows whether the engine reports bar start times without playing, and whether it follows repeats.
  async scanBars(): Promise<void> {
    const api = this.api;
    if (!api) {
      this.live.scan = "Can't scan: UG's player isn't connected yet.";
      return;
    }
    if (this.scanning) return;
    if (this.live.playing) {
      this.live.scan = "Pause UG's player first, then click again.";
      return;
    }
    const methods = ['rewind', 'movePlaybackPositionToNextMeasure', 'setPlayPositionByTime'] as const;
    const missing = methods.filter((m) => typeof api[m] !== 'function');
    if (missing.length) {
      this.live.scan = `Can't scan: missing ${missing.join(', ')}`;
      return;
    }
    const call = (m: (typeof methods)[number], ...args: unknown[]): unknown => (api[m] as Fn).apply(api, args);
    this.scanning = true;
    const startSec = this.live.sec;
    const rows: unknown[][] = [];
    const step = async (label: string | number, action: () => unknown): Promise<unknown[] | null> => {
      const before = this.positionCount;
      const t0 = wallMs();
      action();
      const immediate = this.positionCount > before;
      while (this.positionCount === before && wallMs() - t0 < SCAN_STEP_TIMEOUT_MS) await sleep(5);
      const got = this.positionCount > before;
      rows.push([label, round(wallMs() - t0, 1), immediate ? 1 : 0, got ? 1 : 0, ...(got ? sanitize(this.lastPosition) : [])]);
      if (immediate) await sleep(0); // let UG redraw between synchronous steps
      return got ? this.lastPosition : null;
    };
    try {
      this.live.scan = 'Scanning…';
      await step('rewind', () => call('rewind'));
      let misses = 0;
      let prev: unknown[] | null = null;
      for (let i = 0; i < SCAN_MAX_STEPS && misses < 3; i++) {
        const pos = await step(i, () => call('movePlaybackPositionToNextMeasure'));
        const same = pos !== null && prev !== null && pos[0] === prev[0] && pos[3] === prev[3];
        misses = pos === null || same ? misses + 1 : 0;
        if (pos) prev = [...pos];
        this.live.scan = `Scanning… ${i + 1} steps, bar index ${String(pos?.[3] ?? '?')}`;
      }
      if (typeof startSec === 'number') await step('restore', () => call('setPlayPositionByTime', startSec));
      this.scanResult = {
        startSec,
        rowFormat: 'step, ms until a position event, event was synchronous (1/0), got an event (1/0), then the event args: sec, arg1, pageIndex, measureIndex, eventIndex, staffNumber',
        rows,
      };
      this.live.scan = `Done: ${rows.length} steps. You can save the report.`;
    } catch (err) {
      this.scanResult = { startSec, rows, error: String(err) };
      this.live.scan = `Scan failed: ${String(err)}`;
    } finally {
      this.scanning = false;
    }
  }

  report(): unknown {
    return {
      live: this.live,
      located: this.located,
      locateAttempts: this.locateAttempts,
      problems: this.problems,
      callCounts: this.callCounts,
      callbackCounts: this.callbackCounts,
      positionFormat: 't (wall ms), ctxTime, then the callback args: sec, arg1, pageIndex, measureIndex, eventIndex, staffNumber',
      positions: this.positions,
      secondsFormat: 't (wall ms), request sent (wall ms), answered during the request call (1/0), sec, ctxTime, outputTimestamp.contextTime, outputTimestamp.performanceTime (wall ms)',
      seconds: this.seconds,
      barScan: this.scanResult,
      store: storeSnapshot(),
    };
  }
}

/** UG's page data relevant to the player, including its own video sync (tab_view.tabVideoSync). */
function storeSnapshot(): unknown {
  try {
    const data = (window as unknown as { UGAPP?: { store?: { page?: { data?: Record<string, unknown> } } } }).UGAPP?.store?.page?.data;
    if (!data || typeof data !== 'object') return null;
    const tabView = data.tab_view as Record<string, unknown> | undefined;
    const tab = data.tab as Record<string, unknown> | undefined;
    const json = JSON.stringify(tabView?.tabVideoSync ?? null);
    return {
      dataKeys: Object.keys(data),
      tabViewKeys: tabView ? Object.keys(tabView) : null,
      tabVideoSync: json.length > 50_000 ? `${json.slice(0, 50_000)}…` : (JSON.parse(json) as unknown),
      tab: tab ? Object.fromEntries(Object.entries(tab).filter(([, v]) => v === null || typeof v !== 'object').map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 200) : v])) : null,
    };
  } catch (err) {
    return { error: String(err) };
  }
}
