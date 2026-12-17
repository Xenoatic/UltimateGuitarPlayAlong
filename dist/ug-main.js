"use strict";
(() => {
  // src/adapters/ug/protocol.ts
  var BRIDGE_VERSION = 1;
  var isBridgeConnect = (d) => typeof d === "object" && d !== null && d.ugpaBridge === "connect";

  // src/adapters/ug/main/xtz-locate.ts
  var UG_CHUNK_GLOBAL = "webpackChunkug_react_i18n_es6";
  var XTZ_SERVICE_MARKER = "XTZ API service is already initialized";
  function isXtzService(value) {
    if (typeof value !== "object" || value === null) return false;
    const s = value;
    return typeof s.setListeners === "function" && typeof s.listeners === "object" && "api" in s && "isInitialized" in s;
  }
  function getWebpackRequire(win) {
    const chunks = win[UG_CHUNK_GLOBAL];
    if (!Array.isArray(chunks) || chunks.push === Array.prototype.push) return null;
    const box = { req: null };
    chunks.push([[`ugpa-${Date.now()}-${Math.random()}`], {}, (req) => {
      if (typeof req === "function" && typeof req.m === "object") box.req = req;
    }]);
    return box.req;
  }
  function findModuleId(req, marker, skip) {
    for (const id of Object.keys(req.m)) {
      if (skip?.has(id)) continue;
      skip?.add(id);
      const factory = req.m[id];
      if (typeof factory !== "function") continue;
      let source;
      try {
        source = Function.prototype.toString.call(factory);
      } catch {
        continue;
      }
      if (source.includes(marker)) return id;
    }
    return null;
  }
  var cachedRequire = null;
  var serviceModuleId = null;
  var searchedIds = /* @__PURE__ */ new Set();
  function locateXtz(win) {
    const req = cachedRequire ??= getWebpackRequire(win);
    if (!req) return { ok: false, reason: `webpack runtime not found (${UG_CHUNK_GLOBAL})` };
    serviceModuleId ??= findModuleId(req, XTZ_SERVICE_MARKER, searchedIds);
    if (serviceModuleId === null) return { ok: false, reason: "XTZ service module not loaded (yet?)" };
    let exports;
    try {
      exports = req(serviceModuleId);
    } catch (err) {
      return { ok: false, reason: `require(${serviceModuleId}) threw: ${String(err)}` };
    }
    if (typeof exports !== "object" || exports === null) return { ok: false, reason: "XTZ service module has no exports" };
    const service = Object.values(exports).find(isXtzService);
    if (!service) return { ok: false, reason: "XTZ service object not found in its module (shape changed?)" };
    if (!service.isInitialized || !service.api) return { ok: false, reason: "XTZ service not initialized yet" };
    const module = service.api._xtzMainWasmModule;
    if (typeof module !== "object" || module === null) return { ok: false, reason: "api._xtzMainWasmModule missing" };
    return { ok: true, service, api: service.api, module };
  }

  // src/adapters/ug/main/bridge.ts
  var wallMs = () => performance.timeOrigin + performance.now();
  var sleep = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
  var num = (v) => typeof v === "number" && Number.isFinite(v) ? v : null;
  var POLL_MS = 33;
  var PAUSED_POLL_EVERY = 8;
  var LOCATE_FAST_MS = 50;
  var LOCATE_SLOW_MS = 1e3;
  var LOCATE_FAST_FOR_MS = 12e4;
  var LOCATE_FAIL_AFTER_MS = 6e4;
  var WATCHDOG_MS = 2e3;
  var SCAN_STEP_TIMEOUT_MS = 300;
  var SCAN_MAX_STEPS = 2e3;
  var SCORE_JSON_CAP = 3e5;
  var REQUIRED_METHODS = [
    "_wasmCallSafe",
    "play",
    "pause",
    "rewind",
    "requestPlaybackSecond",
    "setPlayPositionByTime",
    "setPlaybackSpeed",
    "setGeneralVolume",
    "movePlaybackPositionToNextMeasure"
  ];
  var REQUIRED_CALLBACKS = [
    "onPlaybackSecondResponse",
    "onPlaybackPositionChanged",
    "onPlaybackStatusChanged",
    "onPlayHeadPositionSet",
    "onLoopEnabledChanged",
    "onScoreLoaded",
    "onGeneralAudioStateChanged"
  ];
  var HOOKED = /* @__PURE__ */ Symbol("ugpaHooked");
  var TAB_META_RE = /\/v1\/tab\/pro\/meta\?(?:.*&)?id=(\d+)/;
  var UgBridge = class {
    port = null;
    engine = { state: "waiting", reason: "starting", version: null, missing: [] };
    api = null;
    module = null;
    canvasSinceMs = null;
    status = null;
    speed = null;
    /** The speed UG's own control last set (ours may differ: the song speed, F2). */
    uiSpeed = null;
    ownSpeedCall = false;
    loop = null;
    score = null;
    lastSec = null;
    ownRequest = false;
    scanning = false;
    positionCount = 0;
    lastPosition = [];
    pollTick = 0;
    startedMs = performance.now();
    lyrics = null;
    start() {
      this.hookFetch();
      window.addEventListener("message", (e) => {
        if (e.source !== window || !isBridgeConnect(e.data) || !e.ports[0]) return;
        this.port?.close();
        this.port = e.ports[0];
        this.port.onmessage = (m) => this.onCommand(m.data);
        this.send({ t: "hello", v: BRIDGE_VERSION });
        this.resend();
      });
      this.locateLoop();
      window.setInterval(() => this.poll(), POLL_MS);
      window.setInterval(() => this.watchdog(), WATCHDOG_MS);
    }
    send(event) {
      try {
        this.port?.postMessage(event);
      } catch {
      }
    }
    resend() {
      this.send({ t: "engine", info: this.engine });
      if (this.lyrics) this.send(this.lyrics);
      if (!this.api) return;
      this.send({ t: "tab", meta: readTabMeta() });
      if (this.score) this.send({ t: "score", wallMs: wallMs(), score: this.score });
      if (this.uiSpeed !== null) this.send({ t: "speed", wallMs: wallMs(), speed: this.uiSpeed, own: false });
      if (this.speed !== null && this.speed !== this.uiSpeed) this.send({ t: "speed", wallMs: wallMs(), speed: this.speed, own: true });
      if (this.loop !== null) this.send({ t: "loop", wallMs: wallMs(), enabled: this.loop });
      if (this.status !== null) this.send({ t: "status", wallMs: wallMs(), status: this.status });
      this.requestSecond();
    }
    /** Copies the lyrics out of UG's tab-data response (runs at document_start, before UG's fetch). */
    hookFetch() {
      const original = window.fetch;
      if (typeof original !== "function") return;
      const bridge = this;
      window.fetch = function ugpaFetch(...args) {
        const result = original.apply(this, args);
        try {
          const input = args[0];
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input instanceof Request ? input.url : "";
          const m = TAB_META_RE.exec(url);
          if (m) {
            result.then((res) => res.ok ? res.clone().json() : null).then((body) => {
              const markup = body?.lyrics;
              bridge.lyrics = { t: "lyrics", tabId: m[1], markup: typeof markup === "string" && markup.trim() ? markup : null };
              bridge.send(bridge.lyrics);
            }).catch(() => void 0);
          }
        } catch {
        }
        return result;
      };
    }
    setEngine(state, reason) {
      if (this.engine.state === state && this.engine.reason === reason) return;
      this.engine = { ...this.engine, state, reason };
      this.send({ t: "engine", info: this.engine });
    }
    // --- Finding the engine
    locateLoop() {
      if (this.api) return;
      if (!document.getElementById("xtz_canvas")) {
        this.canvasSinceMs = null;
        this.setEngine("waiting", "no UG player on this page (yet)");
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
      this.setEngine(failed ? "failed" : "waiting", r.reason);
      window.setTimeout(() => this.locateLoop(), failed ? LOCATE_SLOW_MS : LOCATE_FAST_MS);
    }
    /** UG may replace the engine objects (e.g. a new tab without a page reload): re-attach. */
    watchdog() {
      if (!this.api) return;
      const r = locateXtz(window);
      if (!r.ok) return;
      const callback = r.module.onPlaybackSecondResponse;
      if (r.api !== this.api || r.module !== this.module || !callback?.[HOOKED]) this.attach(r.api, r.module);
    }
    attach(api, module) {
      this.api = api;
      this.module = module;
      const missing = [
        ...REQUIRED_METHODS.filter((m) => typeof api[m] !== "function").map((m) => `api.${m}`),
        ...REQUIRED_CALLBACKS.filter((c) => typeof module[c] !== "function").map((c) => `Module.${c}`)
      ];
      this.hookCalls(api);
      this.hookCallbacks(module);
      this.engine = { state: "found", reason: "", version: typeof api.version === "string" ? api.version : null, missing };
      this.resend();
    }
    // --- Hooks (they never throw into UG and always call the original)
    hookCalls(api) {
      const original = api._wasmCallSafe;
      if (typeof original !== "function" || original[HOOKED]) return;
      const self = this;
      const wrapped = function(name, ...rest) {
        try {
          self.onCall(name, rest[2]);
        } catch {
        }
        return original.call(this, name, ...rest);
      };
      wrapped[HOOKED] = true;
      api._wasmCallSafe = wrapped;
    }
    onCall(name, args) {
      const first = Array.isArray(args) ? num(args[0]) : null;
      if (name === "SetPlaybackSpeed" && first !== null) {
        this.speed = first;
        if (!this.ownSpeedCall) this.uiSpeed = first;
        this.send({ t: "speed", wallMs: wallMs(), speed: first, own: this.ownSpeedCall });
      } else if (name === "SetPlayPositionByTime" && first !== null && !this.scanning) {
        this.send({ t: "jump", wallMs: wallMs(), sec: first, cause: "seek" });
      }
    }
    hookCallbacks(module) {
      const handlers = {
        // Returning true swallows the call (only for answers to our own clock requests).
        onPlaybackSecondResponse: (a) => {
          const sec = num(a[0]);
          if (sec !== null) {
            this.lastSec = sec;
            if (!this.scanning) this.send({ t: "sample", wallMs: wallMs(), sec, src: "poll" });
          }
          return this.ownRequest;
        },
        onPlaybackPositionChanged: (a) => {
          this.positionCount++;
          this.lastPosition = a;
          const sec = num(a[0]);
          if (sec !== null && !this.scanning) this.send({ t: "sample", wallMs: wallMs(), sec, src: "note" });
        },
        onPlaybackStatusChanged: (a) => {
          const status = num(a[0]);
          if (status === null) return;
          this.status = status;
          this.send({ t: "status", wallMs: wallMs(), status });
        },
        onPlayHeadPositionSet: (a) => {
          const sec = num(a[1]);
          if (sec !== null && !this.scanning) this.send({ t: "jump", wallMs: wallMs(), sec, cause: "playhead" });
        },
        onLoopEnabledChanged: (a) => {
          this.loop = Boolean(a[0]);
          this.send({ t: "loop", wallMs: wallMs(), enabled: this.loop });
        },
        onScoreLoaded: (a) => {
          this.score = summarizeScore(a[1]);
          this.send({ t: "score", wallMs: wallMs(), score: this.score });
        },
        onGeneralAudioStateChanged: (a) => {
          const volume = num(a[0]);
          if (volume !== null) this.send({ t: "volume", volume, muted: Boolean(a[2]) });
        }
      };
      for (const [key, handle] of Object.entries(handlers)) {
        const original = module[key];
        if (typeof original !== "function" || original[HOOKED]) continue;
        const wrapped = function(...args) {
          let swallow = false;
          try {
            swallow = handle(args);
          } catch {
          }
          return swallow ? void 0 : original.apply(this, args);
        };
        wrapped[HOOKED] = true;
        module[key] = wrapped;
      }
    }
    // --- Clock
    requestSecond() {
      const request = this.api?.requestPlaybackSecond;
      if (typeof request !== "function") return;
      this.ownRequest = true;
      try {
        request.call(this.api);
      } catch {
      } finally {
        this.ownRequest = false;
      }
    }
    poll() {
      if (!this.api || this.scanning) return;
      this.pollTick++;
      if (this.status !== 0 && this.pollTick % PAUSED_POLL_EVERY !== 0) return;
      this.requestSecond();
    }
    // --- Commands
    onCommand(cmd) {
      if (cmd.t === "resend") this.resend();
      else if (cmd.t === "scan") void this.scan(cmd.kind);
      else if (cmd.t === "control") this.control(cmd.id, cmd.action, cmd.value);
    }
    control(id, action, value) {
      const api = this.api;
      const reply = (ok, detail) => this.send({ t: "control", id, action, ok, detail });
      if (!api) return reply(false, "UG's player isn't connected.");
      const method = { play: "play", pause: "pause", seek: "setPlayPositionByTime", speed: "setPlaybackSpeed", volume: "setGeneralVolume" }[action];
      const fn = api[method];
      if (typeof fn !== "function") return reply(false, `api.${method} is missing.`);
      const args = action === "play" ? [false] : action === "pause" ? [] : [value];
      if (action !== "play" && action !== "pause" && num(value) === null) return reply(false, "No value given.");
      try {
        this.ownSpeedCall = action === "speed";
        try {
          fn.apply(api, args);
        } finally {
          this.ownSpeedCall = false;
        }
        reply(true, `api.${method}(${args.map(String).join(", ")}) called.`);
      } catch (err) {
        reply(false, `api.${method} threw: ${String(err)}`);
      }
    }
    /** Steps the engine bar by bar from the song start, then restores the position. */
    async scan(kind) {
      const api = this.api;
      const fail = (detail) => this.send({ t: "scan", kind, state: "failed", steps: 0, detail });
      if (!api) return fail("UG's player isn't connected.");
      if (this.scanning) return fail("A scan is already running.");
      if (this.status === 0) return fail("Pause UG's player first.");
      if (this.loop === true) return fail("Turn off UG's loop first: it limits the scan to the loop.");
      const stepMethod = "movePlaybackPositionToNextMeasure";
      for (const m of ["rewind", stepMethod, "setPlayPositionByTime"]) {
        if (typeof api[m] !== "function") return fail(`api.${m} is missing.`);
      }
      this.requestSecond();
      const startSec = this.lastSec;
      this.scanning = true;
      const points = [];
      const step = async (method) => {
        const before = this.positionCount;
        const t0 = wallMs();
        api[method].call(api);
        while (this.positionCount === before && wallMs() - t0 < SCAN_STEP_TIMEOUT_MS) await sleep(4);
        if (this.positionCount === before) return false;
        const sec = num(this.lastPosition[0]);
        const prev = points[points.length - 1];
        if (sec === null || prev && Math.abs(sec - prev.sec) < 1e-6) return false;
        points.push({ sec, measureIndex: num(this.lastPosition[3]) });
        return true;
      };
      try {
        await step("rewind");
        if (points.length === 0) {
          this.requestSecond();
          if (this.lastSec !== null) points.push({ sec: this.lastSec, measureIndex: null });
        }
        let misses = 0;
        for (let i = 0; i < SCAN_MAX_STEPS && misses < 3; i++) {
          misses = await step(stepMethod) ? 0 : misses + 1;
          if (i % 20 === 0) this.send({ t: "scan", kind, state: "running", steps: points.length, detail: "" });
        }
        if (startSec !== null) api.setPlayPositionByTime.call(api, startSec);
        this.send({ t: "scan", kind, state: "done", steps: points.length, detail: `${points.length} ${kind}s`, points });
      } catch (err) {
        this.send({ t: "scan", kind, state: "failed", steps: points.length, detail: `Scan failed: ${String(err)}` });
      } finally {
        this.scanning = false;
        this.requestSecond();
      }
    }
  };
  function readTabMeta() {
    const empty = { id: null, title: null, artist: null, type: null, ugVideo: null };
    try {
      const data = window.UGAPP?.store?.page?.data;
      const tab = data?.tab;
      const video = data?.tab_view?.tabVideoSync;
      const str = (v) => typeof v === "string" || typeof v === "number" ? String(v) : null;
      return {
        id: str(tab?.id),
        title: str(tab?.song_name),
        artist: str(tab?.artist_name),
        type: str(tab?.type),
        ugVideo: video && typeof video.youTubeVideoId === "string" ? { youTubeVideoId: video.youTubeVideoId, videoPointsUrl: str(video.videoPointsUrl) ?? "" } : null
      };
    } catch {
      return empty;
    }
  }
  function summarizeScore(raw) {
    const json = typeof raw === "string" ? raw : "";
    let parsed = {};
    try {
      parsed = JSON.parse(json);
    } catch {
    }
    const marks = Array.isArray(parsed.marks) ? parsed.marks : [];
    const parts = Array.isArray(parsed.parts) ? parsed.parts : [];
    return {
      keys: Object.keys(parsed),
      durationRaw: num(parsed.duration),
      startTempoBpm: num(parsed.startTempoBpm),
      nmeasures: num(parsed.nmeasures),
      haveAnacrusis: typeof parsed.haveAnacrusis === "boolean" ? parsed.haveAnacrusis : null,
      marks: marks.map((m) => ({ name: String(m.name ?? ""), time: num(m.time) ?? NaN })).filter((m) => Number.isFinite(m.time)),
      parts: parts.map((p) => String(p.partName ?? "")),
      json: json.length > SCORE_JSON_CAP ? `${json.slice(0, SCORE_JSON_CAP)}\u2026(truncated, ${json.length} chars)` : json
    };
  }

  // src/shared/probe.ts
  var PROBE_VERSION = 2;
  var PROBE_FLAG_KEY = "ugpa.probe.armedAt";
  var PROBE_MAX_ARMED_MS = 2 * 60 * 60 * 1e3;
  function probeArmedAt(storage, nowMs = Date.now()) {
    let raw;
    try {
      raw = storage.getItem(PROBE_FLAG_KEY);
    } catch {
      return null;
    }
    if (raw === null) return null;
    const armedAt = Number(raw);
    const age = nowMs - armedAt;
    return Number.isFinite(armedAt) && age >= 0 && age < PROBE_MAX_ARMED_MS ? armedAt : null;
  }
  var emptyCounts = () => ({
    requests: 0,
    bodies: 0,
    bodyBytes: 0,
    audioEvents: 0,
    mediaEvents: 0,
    audioContexts: 0,
    mediaElements: 0,
    domChanges: 0,
    interactions: 0,
    markers: 0,
    navigations: 0,
    pageErrors: 0,
    xtzCalls: 0,
    xtzCallbacks: 0
  });
  var isProbeCommand = (d) => typeof d === "object" && d !== null && d.ugpaProbe === "cmd";

  // src/content/ug-main/probe/util.ts
  var wallMs2 = () => performance.timeOrigin + performance.now();
  var WORDY_KEY_RE = /tempo|bpm|measure|beat|signature|lyric|syllable|cursor|playback|position|speed|tick|repeat|volta|coda|segno|backing|metronome|count_?in|timeline|duration/i;
  var BAR_KEY_RE = /^bars?(?:[A-Z_0-9]|$)|[a-z0-9_]Bars?(?:[A-Z_0-9]|$)|_bars?(?:_|$)/;
  function isInterestingKey(key) {
    return WORDY_KEY_RE.test(key) || BAR_KEY_RE.test(key);
  }
  function describe(value, max = 100) {
    if (value === null) return "null";
    switch (typeof value) {
      case "number":
      case "boolean":
      case "bigint":
        return String(value);
      case "string":
        return JSON.stringify(value.length > max ? `${value.slice(0, max)}\u2026` : value);
      case "undefined":
        return "undefined";
      case "symbol":
        return value.toString();
      case "function":
        return `function ${value.name || "(anonymous)"}`;
      default:
        break;
    }
    if (Array.isArray(value)) return `array\xD7${value.length}`;
    if (ArrayBuffer.isView(value)) return `${value.constructor.name}(${value.byteLength} bytes)`;
    let ctor = "Object";
    let keys = [];
    try {
      ctor = value.constructor?.name || "Object";
      keys = Object.keys(value);
    } catch {
    }
    return `${ctor}{${keys.slice(0, 12).join(",")}${keys.length > 12 ? ",\u2026" : ""}}`;
  }
  function selectorPath(el, depth = 6) {
    const parts = [];
    for (let e = el; e && parts.length < depth && e.tagName !== "HTML"; e = e.parentElement) {
      const classes = (e.getAttribute("class") ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 2);
      parts.unshift(e.tagName.toLowerCase() + (e.id ? `#${e.id}` : "") + classes.map((c) => `.${c}`).join(""));
    }
    return parts.join(" > ");
  }
  function bytesToBase64(bytes) {
    let binary = "";
    const CHUNK = 32768;
    for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    return btoa(binary);
  }
  function headOf(bytes, n = 24) {
    const head = [...bytes.subarray(0, n)];
    return {
      hex: head.map((b) => b.toString(16).padStart(2, "0")).join(" "),
      ascii: head.map((b) => b >= 32 && b < 127 ? String.fromCharCode(b) : ".").join("")
    };
  }
  var MAX_TEXT_BODY = 3e6;
  var MAX_BINARY_BODY = 2e6;
  var MAX_TOTAL_BODY_BYTES = 4e7;
  var TRACKER_HOST_RE = /google|doubleclick|facebook|amplitude|sentry|hotjar|segment|mixpanel|criteo|adnxs|taboola|outbrain|pubmatic|rubiconproject|amazon-adsystem|scorecardresearch|quantserve|onesignal|clarity\.ms|tiktok|snapchat|bing\.com|yandex|twitter|pinterest|reddit|cookielaw|onetrust|cloudflareinsights|newrelic|nr-data|datadoghq|intercom|branch\.io|appsflyer|adsrvr|casalemedia|openx|indexww|smartadserver|teads|moatads|doubleverify|adsafeprotected/i;
  function bodyPolicy(url, contentType) {
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {
      return "meta-only";
    }
    if (TRACKER_HOST_RE.test(host)) return "meta-only";
    if (/^(audio|video|image|font)\/|event-stream|multipart/i.test(contentType)) return "meta-only";
    if (/json|text\/|javascript|xml|html/i.test(contentType)) return "text";
    return "binary";
  }
  function shortStack(skip = 3, lines = 6) {
    return (new Error().stack ?? "").split("\n").slice(skip, skip + lines).map((s) => s.trim()).join(" | ");
  }
  function searchObject(root, rootPath, opts = {}) {
    const { maxDepth = 5, maxNodes = 3e4, maxHits = 300, skip = () => false } = opts;
    const hits = [];
    const seen = /* @__PURE__ */ new WeakSet();
    const queue = [[root, rootPath, 0]];
    let nodes = 0;
    for (let head = 0; head < queue.length; head++) {
      const [value, path, depth] = queue[head];
      if (value === null || typeof value !== "object" && typeof value !== "function") continue;
      const obj = value;
      if (seen.has(obj)) continue;
      seen.add(obj);
      try {
        if (skip(obj)) continue;
      } catch {
        continue;
      }
      if (++nodes > maxNodes) return { hits, nodes, truncated: true };
      let entries;
      try {
        entries = childEntries(obj);
      } catch {
        continue;
      }
      for (const [key, child] of entries) {
        const childPath = /^\d+$/.test(key) ? `${path}[${key}]` : `${path}.${key}`;
        if (isInterestingKey(key)) {
          hits.push({ path: childPath, value: describe(child) });
          if (hits.length >= maxHits) return { hits, nodes, truncated: true };
        }
        if (depth < maxDepth && typeof child === "object") queue.push([child, childPath, depth + 1]);
      }
    }
    return { hits, nodes, truncated: false };
  }
  function childEntries(obj) {
    if (Array.isArray(obj)) return obj.slice(0, 3).map((v, i) => [String(i), v]);
    if (ArrayBuffer.isView(obj)) return [];
    if (obj instanceof Map) {
      const out = [];
      for (const [k, v] of obj) {
        if (out.length >= 20) break;
        out.push([String(k), v]);
      }
      return out;
    }
    if (typeof obj === "function") return [];
    const descriptors = Object.getOwnPropertyDescriptors(obj);
    return Object.keys(descriptors).map((k) => {
      const d = descriptors[k];
      return [k, "value" in d ? d.value : "(getter)"];
    });
  }
  function wrapMethod(proto, name, hooks) {
    if (!proto || !Object.prototype.hasOwnProperty.call(proto, name)) return;
    const original = proto[name];
    if (typeof original !== "function") return;
    const wrapped = function(...args) {
      try {
        hooks.before?.(this, args);
      } catch {
      }
      const result = original.apply(this, args);
      try {
        hooks.after?.(this, args, result);
      } catch {
      }
      return result;
    };
    Object.defineProperty(proto, name, { ...Object.getOwnPropertyDescriptor(proto, name), value: wrapped });
  }
  function wrapSetter(proto, prop, onSet) {
    const d = proto && Object.getOwnPropertyDescriptor(proto, prop);
    if (!proto || !d?.set) return;
    const set = d.set;
    Object.defineProperty(proto, prop, {
      ...d,
      set(value) {
        try {
          onSet(this, value);
        } catch {
        }
        set.call(this, value);
      }
    });
  }
  function wrapGetter(proto, prop, onGet) {
    const d = proto && Object.getOwnPropertyDescriptor(proto, prop);
    if (!proto || !d?.get) return;
    const get = d.get;
    Object.defineProperty(proto, prop, {
      ...d,
      get() {
        const value = get.call(this);
        try {
          onGet(this, value);
        } catch {
        }
        return value;
      }
    });
  }
  var round = (n, digits = 4) => Math.round(n * 10 ** digits) / 10 ** digits;

  // src/content/ug-main/probe/audio.ts
  var SAMPLE_INTERVAL_MS = 100;
  var SAMPLE_CAP = 18e3;
  function installAudioHooks(state) {
    const contexts = [];
    const media = [];
    const rateParams = /* @__PURE__ */ new WeakSet();
    const audioEvent = (kind, data) => {
      state.counts.audioEvents++;
      state.record(state.audioEvents, kind, data);
    };
    const mediaEvent = (kind, data) => {
      state.counts.mediaEvents++;
      state.record(state.mediaEvents, kind, data);
    };
    const ctxId = (ctx) => {
      let i = contexts.indexOf(ctx);
      if (i < 0) {
        i = contexts.push(ctx) - 1;
        state.counts.audioContexts = contexts.length;
        audioEvent("context.seen", {
          ctx: i,
          type: ctx.constructor.name,
          sampleRate: ctx.sampleRate,
          state: ctx.state,
          baseLatency: ctx.baseLatency,
          outputLatency: ctx.outputLatency
        });
      }
      return i;
    };
    const mediaSummary = (m) => ({
      src: (m.currentSrc || m.src || "").slice(0, 300),
      currentTime: round(m.currentTime),
      paused: m.paused,
      rate: m.playbackRate,
      preservesPitch: m.preservesPitch,
      volume: m.volume,
      muted: m.muted,
      inDom: m.isConnected
    });
    const mediaId = (m) => {
      let i = media.indexOf(m);
      if (i < 0) {
        i = media.push(m) - 1;
        state.counts.mediaElements = media.length;
        mediaEvent("media.seen", { media: i, tag: m.tagName, ...mediaSummary(m) });
        for (const type of ["play", "pause", "seeked", "ratechange", "ended", "volumechange"]) {
          m.addEventListener(type, () => mediaEvent(`media.event.${type}`, { media: i, ...mediaSummary(m) }));
        }
      }
      return i;
    };
    const onSourceStart = (self, args) => {
      const node = self;
      const ctx = node.context;
      const data = { ctx: ctxId(ctx), ctxTime: round(ctx.currentTime), when: args[0], offset: args[1], duration: args[2] };
      if (node instanceof AudioBufferSourceNode) {
        Object.assign(data, {
          bufferDuration: node.buffer ? round(node.buffer.duration) : null,
          bufferChannels: node.buffer?.numberOfChannels ?? null,
          loop: node.loop,
          loopStart: node.loopStart,
          loopEnd: node.loopEnd,
          playbackRate: node.playbackRate.value
        });
      }
      audioEvent(`${node.constructor.name}.start`, data);
    };
    wrapMethod(AudioBufferSourceNode.prototype, "start", { before: onSourceStart });
    wrapMethod(AudioScheduledSourceNode.prototype, "start", { before: onSourceStart });
    const onSourceStop = (self, args) => {
      const node = self;
      audioEvent(`${node.constructor.name}.stop`, { ctx: ctxId(node.context), ctxTime: round(node.context.currentTime), when: args[0] });
    };
    wrapMethod(AudioBufferSourceNode.prototype, "stop", { before: onSourceStop });
    wrapMethod(AudioScheduledSourceNode.prototype, "stop", { before: onSourceStop });
    wrapGetter(AudioBufferSourceNode.prototype, "playbackRate", (_self, param) => rateParams.add(param));
    const onRateParam = (kind) => (self, args) => {
      if (rateParams.has(self)) audioEvent(`bufferSource.playbackRate.${kind}`, { args });
    };
    wrapSetter(AudioParam.prototype, "value", (self, value) => onRateParam("value")(self, [value]));
    for (const method of ["setValueAtTime", "linearRampToValueAtTime", "exponentialRampToValueAtTime", "setTargetAtTime"]) {
      wrapMethod(AudioParam.prototype, method, { before: onRateParam(method) });
    }
    wrapMethod(BaseAudioContext.prototype, "decodeAudioData", {
      after: (self, args, result) => {
        const ctx = self;
        const input = args[0];
        void result?.then?.(
          (buf) => audioEvent("decodeAudioData", { ctx: ctxId(ctx), inputBytes: input?.byteLength, duration: round(buf.duration), channels: buf.numberOfChannels, sampleRate: buf.sampleRate })
        );
      }
    });
    wrapMethod(BaseAudioContext.prototype, "createMediaElementSource", {
      before: (self, args) => audioEvent("createMediaElementSource", { ctx: ctxId(self), media: mediaId(args[0]) })
    });
    wrapMethod(BaseAudioContext.prototype, "createScriptProcessor", {
      before: (self, args) => audioEvent("createScriptProcessor", { ctx: ctxId(self), bufferSize: args[0] })
    });
    for (const method of ["resume", "suspend", "close"]) {
      wrapMethod(AudioContext.prototype, method, {
        before: (self) => {
          const ctx = self;
          audioEvent(`context.${method}`, { ctx: ctxId(ctx), ctxTime: round(ctx.currentTime), state: ctx.state });
        }
      });
    }
    wrapMethod(Worklet.prototype, "addModule", {
      before: (_self, args) => audioEvent("audioWorklet.addModule", { url: String(args[0]).slice(0, 300) })
    });
    for (const method of ["play", "pause", "load", "fastSeek"]) {
      wrapMethod(HTMLMediaElement.prototype, method, {
        before: (self, args) => {
          const m = self;
          mediaEvent(`media.${method}()`, { media: mediaId(m), args, ...mediaSummary(m) });
        }
      });
    }
    for (const prop of ["playbackRate", "defaultPlaybackRate", "currentTime", "src", "preservesPitch", "volume", "muted"]) {
      wrapSetter(HTMLMediaElement.prototype, prop, (self, value) => {
        const m = self;
        mediaEvent(`media.set.${prop}`, { media: mediaId(m), value: typeof value === "string" ? value.slice(0, 300) : value, before: mediaSummary(m) });
      });
    }
    window.setInterval(() => {
      if (contexts.length === 0 && media.length === 0 || state.clockSamples.length >= SAMPLE_CAP) return;
      state.clockSamples.push({
        t: Math.round(performance.timeOrigin + performance.now()),
        ctx: contexts.map((c) => [round(c.currentTime), c.state]),
        media: media.map((m) => [round(m.currentTime), m.paused, m.playbackRate])
      });
    }, SAMPLE_INTERVAL_MS);
    return {
      describe: () => ({
        contexts: contexts.map((c, i) => ({
          ctx: i,
          type: c.constructor.name,
          sampleRate: c.sampleRate,
          state: c.state,
          currentTime: round(c.currentTime),
          baseLatency: c.baseLatency,
          outputLatency: c.outputLatency
        })),
        media: media.map((m, i) => ({ media: i, tag: m.tagName, ...mediaSummary(m) })),
        clockSampleFormat: "ctx: [currentTime, state] per context; media: [currentTime, paused, playbackRate] per element"
      })
    };
  }

  // src/content/ug-main/probe/dom.ts
  var OUR_HOST = "UGPA-ROOT";
  var MUTATION_KEY_CAP = 1500;
  var DomRecorder = class {
    constructor(state) {
      this.state = state;
    }
    state;
    stats = /* @__PURE__ */ new Map();
    perSecond = /* @__PURE__ */ new Map();
    observedFromMs = null;
    /** Starts counting DOM changes. Call once the page has loaded, so start-up noise is skipped. */
    observe() {
      this.observedFromMs = wallMs2();
      new MutationObserver((list) => {
        for (const m of list) this.onMutation(m);
      }).observe(document.documentElement, { subtree: true, attributes: true, childList: true, characterData: true });
    }
    onMutation(m) {
      const target = m.target instanceof Element ? m.target : m.target.parentElement;
      if (!target || target.closest(OUR_HOST.toLowerCase())) return;
      this.state.counts.domChanges++;
      const second = Math.floor((wallMs2() - this.state.startedMs) / 1e3);
      this.perSecond.set(second, (this.perSecond.get(second) ?? 0) + 1);
      const key = `${m.type}${m.attributeName ? `:${m.attributeName}` : ""} @ ${selectorPath(target)}`;
      let stat = this.stats.get(key);
      if (!stat) {
        if (this.stats.size >= MUTATION_KEY_CAP) return;
        stat = { count: 0, firstMs: wallMs2(), lastMs: 0, values: [], target: new WeakRef(target) };
        this.stats.set(key, stat);
      }
      stat.count++;
      stat.lastMs = wallMs2();
      let value = "";
      if (m.type === "attributes" && m.attributeName) value = target.getAttribute(m.attributeName) ?? "";
      else if (m.type === "characterData") value = m.target.textContent ?? "";
      else value = `+${m.addedNodes.length} \u2212${m.removedNodes.length}`;
      value = value.slice(0, 120);
      if (stat.values[stat.values.length - 1] !== value) {
        stat.values.push(value);
        if (stat.values.length > 4) stat.values.shift();
      }
    }
    /** Logs clicks, key presses and control changes on UG's page (not on our own UI). */
    logInteractions() {
      const handler = (e) => {
        try {
          const path = e.composedPath();
          if (path.some((n) => n instanceof Element && n.tagName === OUR_HOST)) return;
          const target = path[0] instanceof Element ? path[0] : null;
          const control = target?.closest("button, [role=button], [role=slider], [role=menuitem], [role=option], a, select, input, label") ?? target;
          this.state.counts.interactions++;
          this.state.record(this.state.interactions, e.type, {
            code: e instanceof KeyboardEvent ? e.code : void 0,
            target: selectorPath(target),
            control: control && control !== target ? selectorPath(control) : void 0,
            text: (control?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60),
            aria: control?.getAttribute("aria-label") ?? void 0,
            title: control?.getAttribute("title") ?? void 0,
            value: control instanceof HTMLInputElement || control instanceof HTMLSelectElement ? control.value : void 0
          });
        } catch {
        }
      };
      for (const type of ["click", "keydown", "change"]) window.addEventListener(type, handler, { capture: true, passive: true });
    }
    /** The most-changed elements: the playback cursor is usually among them. */
    topMutations(limit = 300) {
      return [...this.stats].sort((a, b) => b[1].count - a[1].count).slice(0, limit).map(([change, s]) => ({ change, count: s.count, firstMs: Math.round(s.firstMs), lastMs: Math.round(s.lastMs), lastValues: s.values }));
    }
    topTargets(limit) {
      const out = [];
      for (const [, s] of [...this.stats].sort((a, b) => b[1].count - a[1].count)) {
        const el = s.target?.deref();
        if (el && el.isConnected && !out.includes(el)) out.push(el);
        if (out.length >= limit) break;
      }
      return out;
    }
    summary() {
      return {
        observedFromMs: this.observedFromMs && Math.round(this.observedFromMs),
        perSecondSinceStart: [...this.perSecond].sort((a, b) => a[0] - b[0]),
        mutations: this.topMutations()
      };
    }
  };
  function domInventory() {
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    };
    const svgs = [...document.querySelectorAll("svg")];
    return {
      url: location.href,
      title: document.title,
      htmlClass: document.documentElement.className,
      bodyClass: document.body?.className ?? "",
      canvases: [...document.querySelectorAll("canvas")].slice(0, 30).map((c) => ({ path: selectorPath(c), width: c.width, height: c.height, css: rect(c) })),
      svgCount: svgs.length,
      largestSvgs: svgs.map((s) => ({ el: s, area: rect(s).w * rect(s).h })).sort((a, b) => b.area - a.area).slice(0, 8).map(({ el }) => ({ path: selectorPath(el), css: rect(el), descendants: el.getElementsByTagName("*").length })),
      mediaInDom: [...document.querySelectorAll("audio, video")].map((m) => ({ path: selectorPath(m), src: (m.currentSrc || "").slice(0, 300) })),
      iframes: [...document.querySelectorAll("iframe")].map((f) => f.src.slice(0, 300)),
      scripts: [...document.scripts].map((s) => s.src || `(inline, ${s.text.length} chars)`),
      resources: performance.getEntriesByType("resource").map((r) => {
        const e = r;
        return { name: e.name.slice(0, 300), type: e.initiatorType, kb: Math.round(e.transferSize / 1024), startMs: Math.round(e.startTime), durMs: Math.round(e.duration) };
      }),
      pageStore: readPageStore()
    };
  }
  function readPageStore() {
    const raw = document.querySelector(".js-store")?.getAttribute("data-content");
    if (!raw) return window.UGAPP?.store ?? null;
    try {
      return JSON.parse(raw);
    } catch {
      return { parseError: true, length: raw.length };
    }
  }
  var CONTROL_TEXT_RE = /play|pause|stop|speed|tempo|loop|metronome|count|rewind|forward|mute|volume|backing|lyric/i;
  var PLAYERISH_CLASS_RE = /cursor|player|playback|notation|score|staff|tab-?view|tablature|lyric/i;
  function probeFrameworks(dom) {
    const candidates = /* @__PURE__ */ new Map();
    for (const el of dom.topTargets(15)) candidates.set(el, "frequently changed during playback");
    for (const el of document.querySelectorAll("button, [role=button], [role=slider], select, input[type=range]")) {
      if (candidates.size >= 45) break;
      const label = `${el.textContent ?? ""} ${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("title") ?? ""}`;
      if (CONTROL_TEXT_RE.test(label) && !candidates.has(el)) candidates.set(el, "control");
    }
    for (const el of document.querySelectorAll("[class], [id]")) {
      if (candidates.size >= 70) break;
      if (PLAYERISH_CLASS_RE.test(`${el.getAttribute("class") ?? ""} ${el.id}`) && !candidates.has(el)) candidates.set(el, "player-like class or id");
    }
    const anyEl = document.querySelector("body *");
    const keysOf = (el) => el ? Object.keys(el) : [];
    return {
      detected: {
        react: keysOf(anyEl).some((k) => k.startsWith("__react")) || [...candidates.keys()].some((el) => keysOf(el).some((k) => k.startsWith("__react"))),
        vue2: [...candidates.keys()].some((el) => "__vue__" in el),
        vue3: [...candidates.keys()].some((el) => "__vueParentComponent" in el),
        svelte: [...candidates.keys()].some((el) => "__svelte_meta" in el),
        angular: [...candidates.keys()].some((el) => "__ngContext__" in el)
      },
      elements: [...candidates].map(([el, reason]) => ({
        reason,
        path: selectorPath(el, 8),
        text: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60),
        aria: el.getAttribute("aria-label") ?? void 0,
        react: reactChain(el),
        vue: vueInfo(el)
      }))
    };
  }
  function reactChain(el) {
    const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
    if (!key) return void 0;
    const chain = [];
    let fiber = el[key] ?? null;
    for (let depth = 0; fiber && depth < 40 && chain.length < 20; depth++, fiber = fiber.return) {
      if (typeof fiber.type === "string" || !fiber.type) continue;
      const type = fiber.type;
      const props = fiber.memoizedProps && typeof fiber.memoizedProps === "object" ? fiber.memoizedProps : {};
      const propKeys = Object.keys(props);
      const interesting = {};
      for (const k of propKeys) if (isInterestingKey(k)) interesting[k] = describe(props[k]);
      chain.push({
        depth,
        name: type.displayName || type.name || "(anonymous)",
        propKeys: propKeys.slice(0, 30),
        interestingProps: interesting,
        hooks: hookValues(fiber.memoizedState),
        classState: classState(fiber.stateNode)
      });
    }
    return chain;
  }
  function hookValues(state) {
    const out = [];
    let hook = state;
    if (!hook || typeof hook !== "object" || !("next" in hook)) return void 0;
    for (let i = 0; hook && i < 20; i++, hook = hook.next) out.push(describe(hook.memoizedState, 60));
    return out;
  }
  function classState(stateNode) {
    const state = stateNode?.state;
    if (!state || typeof state !== "object" || stateNode instanceof Element) return void 0;
    const out = {};
    for (const k of Object.keys(state).slice(0, 30)) out[k] = describe(state[k], 60);
    return out;
  }
  function vueInfo(el) {
    const v2 = el.__vue__;
    if (v2) return { version: 2, name: v2.$options?.name, data: Object.keys(v2.$data ?? {}).slice(0, 30), props: Object.keys(v2.$props ?? {}).slice(0, 30) };
    const v3 = el.__vueParentComponent;
    if (v3) return { version: 3, name: v3.type?.name ?? v3.type?.__name, setupState: Object.keys(v3.setupState ?? {}).slice(0, 30), props: Object.keys(v3.props ?? {}).slice(0, 30) };
    return void 0;
  }

  // src/content/ug-main/probe/globals.ts
  var NOISY_GLOBAL_RE = /^(dataLayer|google_tag|googletag|gtag|ga|fbq|_fbq|pbjs|__tcfapi|__cmp|__uspapi|__gpp|OneTrust|Optanon|Sentry|__SENTRY__|amplitude|mixpanel|hj|_hj|webpackChunk|__REACT_DEVTOOLS|__VUE_DEVTOOLS|grecaptcha|apstag|_comscore|COMSCORE|clarity|onesignal)/i;
  function nonStandardGlobals() {
    const frame = document.createElement("iframe");
    frame.style.display = "none";
    document.documentElement.append(frame);
    const standard = new Set(Object.getOwnPropertyNames(frame.contentWindow ?? {}));
    frame.remove();
    return Object.getOwnPropertyNames(window).filter((k) => !standard.has(k));
  }
  function snapshotGlobals() {
    return nonStandardGlobals().map((key) => {
      let value;
      try {
        value = window[key];
      } catch {
        value = "(unreadable)";
      }
      return { key, value: describe(value, 80) };
    });
  }
  var skipDomAndWindows = (v) => v instanceof Node || v === window || v instanceof Window || v instanceof Event;
  function searchGlobals() {
    const hits = [];
    const searched = [];
    const truncated = [];
    for (const key of nonStandardGlobals()) {
      if (NOISY_GLOBAL_RE.test(key)) continue;
      let value;
      try {
        value = window[key];
      } catch {
        continue;
      }
      if (!value || typeof value !== "object" && typeof value !== "function") continue;
      searched.push(key);
      const result = searchObject(value, `window.${key}`, { maxDepth: 5, maxNodes: 15e3, maxHits: 150, skip: skipDomAndWindows });
      hits.push(...result.hits);
      if (result.truncated) truncated.push(key);
      if (hits.length > 1500) break;
    }
    return { hits, searched, truncated };
  }
  function searchPageStore(store) {
    if (!store) return null;
    const { hits, truncated } = searchObject(store, "store", { maxDepth: 9, maxNodes: 6e4, maxHits: 600 });
    return { hits, truncated };
  }

  // src/content/ug-main/probe/misc.ts
  function installMiscHooks(state) {
    for (const name of ["Worker", "SharedWorker"]) {
      const Original = window[name];
      if (!Original) continue;
      window[name] = new Proxy(Original, {
        construct(target, args, newTarget) {
          try {
            state.record(state.misc, `${name}.new`, { url: String(args[0]).slice(0, 300) });
          } catch {
          }
          return Reflect.construct(target, args, newTarget);
        }
      });
    }
    const wasm = WebAssembly;
    for (const method of ["instantiate", "instantiateStreaming", "compile", "compileStreaming"]) {
      const original = wasm[method];
      if (typeof original !== "function") continue;
      wasm[method] = function(...args) {
        try {
          const source = args[0];
          const detail = source instanceof Response ? source.url : ArrayBuffer.isView(source) || source instanceof ArrayBuffer ? `${source.byteLength} bytes` : typeof source;
          state.record(state.misc, `WebAssembly.${method}`, { source: String(detail).slice(0, 300) });
        } catch {
        }
        return original.apply(this, args);
      };
    }
    const onNavigate = (kind) => (_self, args) => {
      state.counts.navigations++;
      state.record(state.navigations, kind, { url: String(args[2] ?? location.href).slice(0, 300) });
    };
    wrapMethod(History.prototype, "pushState", { before: onNavigate("pushState") });
    wrapMethod(History.prototype, "replaceState", { before: onNavigate("replaceState") });
    window.addEventListener("popstate", () => {
      state.counts.navigations++;
      state.record(state.navigations, "popstate", { url: location.href });
    });
    window.addEventListener("error", (e) => {
      state.counts.pageErrors++;
      state.record(state.pageErrors, "error", { message: String(e.message).slice(0, 300), source: `${e.filename}:${e.lineno}` });
    });
    window.addEventListener("unhandledrejection", (e) => {
      state.counts.pageErrors++;
      state.record(state.pageErrors, "unhandledrejection", { reason: String(e.reason).slice(0, 300) });
    });
  }

  // src/content/ug-main/probe/network.ts
  var NETWORK_CAP = 3e3;
  function installNetworkHooks(state) {
    const absolute = (url) => {
      try {
        return new URL(url, location.href).href;
      } catch {
        return url;
      }
    };
    const newEntry = (api, method, url) => {
      const entry = { id: state.counts.requests + 1, api, method: method.toUpperCase(), url: absolute(url), startMs: wallMs2(), stack: shortStack(4) };
      state.counts.requests++;
      if (state.network.length < NETWORK_CAP) state.network.push(entry);
      return entry;
    };
    const keepText = (entry, text) => {
      entry.size = text.length;
      if (text.length > MAX_TEXT_BODY || state.counts.bodyBytes + text.length > MAX_TOTAL_BODY_BYTES) {
        entry.note = "body not kept (size cap)";
        return;
      }
      entry.body = text;
      entry.bodyEncoding = "text";
      state.counts.bodyBytes += text.length;
      state.counts.bodies++;
    };
    const keepBinary = (entry, buffer) => {
      const bytes = new Uint8Array(buffer);
      entry.size = bytes.byteLength;
      entry.head = headOf(bytes);
      const encodedSize = Math.ceil(bytes.byteLength / 3) * 4;
      if (bytes.byteLength > MAX_BINARY_BODY || state.counts.bodyBytes + encodedSize > MAX_TOTAL_BODY_BYTES) {
        entry.note = "body not kept (size cap)";
        return;
      }
      entry.body = bytesToBase64(bytes);
      entry.bodyEncoding = "base64";
      state.counts.bodyBytes += encodedSize;
      state.counts.bodies++;
    };
    const originalFetch = window.fetch;
    window.fetch = function probeFetch(input, init) {
      let entry = null;
      try {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const method = init?.method ?? (input instanceof Request ? input.method : "GET");
        entry = newEntry("fetch", method, url);
      } catch {
      }
      const promise = originalFetch.call(window, input, init);
      if (entry) {
        const e = entry;
        promise.then(
          (res) => {
            try {
              e.endMs = wallMs2();
              e.status = res.status;
              e.contentType = res.headers.get("content-type") ?? "";
              const policy = bodyPolicy(e.url, e.contentType);
              if (policy === "meta-only") {
                const length = res.headers.get("content-length");
                if (length) e.size = Number(length);
                return;
              }
              const copy = res.clone();
              const read = policy === "text" ? copy.text().then((t) => keepText(e, t)) : copy.arrayBuffer().then((b) => keepBinary(e, b));
              read.catch((err) => {
                e.note = `body read failed: ${String(err)}`;
              });
            } catch (err) {
              e.note = `probe error: ${String(err)}`;
            }
          },
          (err) => {
            e.endMs = wallMs2();
            e.note = `request failed: ${String(err)}`;
          }
        );
      }
      return promise;
    };
    const xhrEntries = /* @__PURE__ */ new WeakMap();
    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function probeOpen(...args) {
      try {
        xhrEntries.set(this, newEntry("xhr", String(args[0] ?? "GET"), String(args[1] ?? "")));
      } catch {
      }
      originalOpen.apply(this, args);
    };
    const originalSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function probeSend(body) {
      const e = xhrEntries.get(this);
      if (e) {
        e.startMs = wallMs2();
        this.addEventListener("loadend", () => {
          try {
            e.endMs = wallMs2();
            e.status = this.status;
            e.contentType = this.getResponseHeader("content-type") ?? "";
            if (bodyPolicy(e.url, e.contentType) === "meta-only") return;
            const type = this.responseType;
            if (type === "" || type === "text") keepText(e, this.responseText);
            else if (type === "json") keepText(e, JSON.stringify(this.response));
            else if (type === "arraybuffer" && this.response) keepBinary(e, this.response);
            else if (type === "blob" && this.response) void this.response.arrayBuffer().then((b) => keepBinary(e, b));
          } catch (err) {
            e.note = `body read failed: ${String(err)}`;
          }
        });
      }
      originalSend.call(this, body);
    };
  }

  // src/content/ug-main/probe/state.ts
  var EVENT_CAP = 6e3;
  var DETAIL_PER_KIND = 300;
  var ProbeState = class {
    startedMs = wallMs2();
    counts = emptyCounts();
    network = [];
    audioEvents = [];
    mediaEvents = [];
    /** Totals per event kind, including events beyond the detail cap. */
    kindCounts = {};
    clockSamples = [];
    interactions = [];
    markers = [];
    navigations = [];
    pageErrors = [];
    misc = [];
    /** UG player engine calls and callbacks (see xtz.ts). */
    xtzEvents = [];
    earlyGlobals = null;
    /** Adds an event, keeping at most DETAIL_PER_KIND detailed events per kind. */
    record(list, kind, data = {}) {
      const n = this.kindCounts[kind] = (this.kindCounts[kind] ?? 0) + 1;
      if (n <= DETAIL_PER_KIND && list.length < EVENT_CAP) list.push({ t: wallMs2(), kind, ...data });
    }
  };

  // src/content/ug-main/probe/xtz.ts
  var LOCATE_EVERY_MS = 1e3;
  var LOCATE_GIVE_UP_MS = 5 * 6e4;
  var CLOCK_POLL_MS = 50;
  var TUPLE_CAP = 4e4;
  var SCAN_MAX_STEPS2 = 1500;
  var SCAN_STEP_TIMEOUT_MS2 = 300;
  var NOISY_CALLS = /* @__PURE__ */ new Set(["Render", "Update", "MouseMove", "MouseWheel", "RequestPlaybackSecond", "SetScrollOffset", "ResizeSurface"]);
  var TUPLE_CALLBACKS = /* @__PURE__ */ new Set(["onPlaybackPositionChanged", "onPlaybackSecondResponse"]);
  var sanitize = (args) => args.map((a) => {
    if (typeof a === "number") return round(a, 6);
    if (typeof a === "boolean") return a;
    if (typeof a === "string") return a.length > 500 ? `${a.slice(0, 500)}\u2026(${a.length})` : a;
    return describe(a, 100);
  });
  var sleep2 = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
  var XtzRecorder = class {
    constructor(state) {
      this.state = state;
    }
    state;
    live = { state: "waiting", reason: "starting", playing: null, sec: null, measure: null, speed: null, scan: "" };
    api = null;
    ctx = null;
    located = null;
    locateAttempts = 0;
    problems = [];
    callCounts = {};
    callbackCounts = {};
    positions = [];
    seconds = [];
    positionCount = 0;
    lastPosition = [];
    pendingRequestMs = null;
    inRequest = false;
    pollTick = 0;
    scanning = false;
    scanResult = null;
    start() {
      const startedMs = wallMs2();
      const timer = window.setInterval(() => {
        const timedOut = wallMs2() - startedMs > LOCATE_GIVE_UP_MS;
        if (!document.getElementById("xtz_canvas")) {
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
          this.live.state = "failed";
        }
      }, LOCATE_EVERY_MS);
      window.setInterval(() => this.pollClock(), CLOCK_POLL_MS);
    }
    onFound(api, module) {
      this.api = api;
      const ctx = api._xtzAudioModule?.audioContext;
      this.ctx = ctx instanceof BaseAudioContext ? ctx : null;
      if (!this.ctx) this.problems.push("api._xtzAudioModule.audioContext not found: no ctxTime in samples");
      const proto = Object.getPrototypeOf(api);
      this.located = {
        atMs: round(wallMs2(), 1),
        attempts: this.locateAttempts,
        apiMethods: proto ? Object.getOwnPropertyNames(proto).sort() : [],
        apiOwnKeys: Object.keys(api).sort(),
        moduleCallbacks: Object.keys(module).filter((k) => /^on[A-Z]/.test(k)).sort(),
        audioContext: this.ctx ? { sampleRate: this.ctx.sampleRate, state: this.ctx.state, baseLatency: this.ctx.baseLatency, outputLatency: this.ctx.outputLatency } : null
      };
      this.hookCalls(api);
      this.hookCallbacks(module);
      this.live.state = "found";
      this.live.reason = "";
    }
    ctxTime() {
      return this.ctx ? round(this.ctx.currentTime, 6) : null;
    }
    // --- UI → engine
    hookCalls(api) {
      const original = api._wasmCallSafe;
      if (typeof original !== "function") {
        this.problems.push("api._wasmCallSafe missing: UI \u2192 engine calls not recorded");
        return;
      }
      const onCall = (name, args) => this.onCall(name, args);
      api._wasmCallSafe = function(name, returnType, argTypes, args) {
        try {
          onCall(name, Array.isArray(args) ? args : []);
        } catch {
        }
        return original.call(this, name, returnType, argTypes, args);
      };
    }
    onCall(name, args) {
      this.state.counts.xtzCalls++;
      this.callCounts[name] = (this.callCounts[name] ?? 0) + 1;
      if (name === "SetPlaybackSpeed" && typeof args[0] === "number") this.live.speed = args[0];
      if (NOISY_CALLS.has(name) || this.scanning) return;
      this.state.record(this.state.xtzEvents, `call.${name}`, { args: sanitize(args), ctxTime: this.ctxTime(), sec: this.live.sec });
    }
    // --- engine → UI
    hookCallbacks(module) {
      let hooked = 0;
      for (const key of Object.keys(module)) {
        const original = module[key];
        if (!/^on[A-Z]/.test(key) || typeof original !== "function") continue;
        const onCallback = (args) => this.onCallback(key, args);
        module[key] = function(...args) {
          try {
            onCallback(args);
          } catch {
          }
          return original.apply(this, args);
        };
        hooked++;
      }
      if (!hooked) this.problems.push("no Module.on\u2026 callbacks found: engine \u2192 UI events not recorded");
    }
    onCallback(key, args) {
      this.state.counts.xtzCallbacks++;
      this.callbackCounts[key] = (this.callbackCounts[key] ?? 0) + 1;
      const t = round(wallMs2(), 1);
      if (key === "onPlaybackPositionChanged") {
        this.positionCount++;
        this.lastPosition = args;
        if (typeof args[0] === "number") this.live.sec = round(args[0], 3);
        if (typeof args[3] === "number") this.live.measure = args[3];
        if (this.positions.length < TUPLE_CAP) this.positions.push([t, this.ctxTime(), ...sanitize(args)]);
      } else if (key === "onPlaybackSecondResponse") {
        const ots = this.ctx && "getOutputTimestamp" in this.ctx ? this.ctx.getOutputTimestamp() : null;
        if (this.seconds.length < TUPLE_CAP) {
          this.seconds.push([
            t,
            this.pendingRequestMs === null ? null : round(this.pendingRequestMs, 1),
            this.inRequest ? 1 : 0,
            ...sanitize(args),
            this.ctxTime(),
            ots?.contextTime === void 0 ? null : round(ots.contextTime, 6),
            ots?.performanceTime === void 0 ? null : round(performance.timeOrigin + ots.performanceTime, 1)
          ]);
        }
        this.pendingRequestMs = null;
      } else if (key === "onPlaybackStatusChanged") {
        this.live.playing = args[0] === 0;
      }
      if (!TUPLE_CALLBACKS.has(key) && !this.scanning) {
        this.state.record(this.state.xtzEvents, `cb.${key}`, { args: sanitize(args), ctxTime: this.ctxTime(), sec: this.live.sec });
      }
    }
    // --- The engine's clock, read the way UG's chords mode does (requestPlaybackSecond).
    pollClock() {
      const api = this.api;
      if (!api || this.scanning) return;
      this.pollTick++;
      if (!this.live.playing && this.pollTick % 10 !== 0) return;
      const request = api.requestPlaybackSecond;
      if (typeof request !== "function") return;
      this.pendingRequestMs = wallMs2();
      this.inRequest = true;
      try {
        request.call(api);
      } catch {
      } finally {
        this.inRequest = false;
      }
    }
    // --- Bar scan: rewind, then "next bar" until the end, then back to where it was.
    // Shows whether the engine reports bar start times without playing, and whether it follows repeats.
    async scanBars() {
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
      const methods = ["rewind", "movePlaybackPositionToNextMeasure", "setPlayPositionByTime"];
      const missing = methods.filter((m) => typeof api[m] !== "function");
      if (missing.length) {
        this.live.scan = `Can't scan: missing ${missing.join(", ")}`;
        return;
      }
      const call = (m, ...args) => api[m].apply(api, args);
      this.scanning = true;
      const startSec = this.live.sec;
      const rows = [];
      const step = async (label, action) => {
        const before = this.positionCount;
        const t0 = wallMs2();
        action();
        const immediate = this.positionCount > before;
        while (this.positionCount === before && wallMs2() - t0 < SCAN_STEP_TIMEOUT_MS2) await sleep2(5);
        const got = this.positionCount > before;
        rows.push([label, round(wallMs2() - t0, 1), immediate ? 1 : 0, got ? 1 : 0, ...got ? sanitize(this.lastPosition) : []]);
        if (immediate) await sleep2(0);
        return got ? this.lastPosition : null;
      };
      try {
        this.live.scan = "Scanning\u2026";
        await step("rewind", () => call("rewind"));
        let misses = 0;
        let prev = null;
        for (let i = 0; i < SCAN_MAX_STEPS2 && misses < 3; i++) {
          const pos = await step(i, () => call("movePlaybackPositionToNextMeasure"));
          const same = pos !== null && prev !== null && pos[0] === prev[0] && pos[3] === prev[3];
          misses = pos === null || same ? misses + 1 : 0;
          if (pos) prev = [...pos];
          this.live.scan = `Scanning\u2026 ${i + 1} steps, bar index ${String(pos?.[3] ?? "?")}`;
        }
        if (typeof startSec === "number") await step("restore", () => call("setPlayPositionByTime", startSec));
        this.scanResult = {
          startSec,
          rowFormat: "step, ms until a position event, event was synchronous (1/0), got an event (1/0), then the event args: sec, arg1, pageIndex, measureIndex, eventIndex, staffNumber",
          rows
        };
        this.live.scan = `Done: ${rows.length} steps. You can save the report.`;
      } catch (err) {
        this.scanResult = { startSec, rows, error: String(err) };
        this.live.scan = `Scan failed: ${String(err)}`;
      } finally {
        this.scanning = false;
      }
    }
    report() {
      return {
        live: this.live,
        located: this.located,
        locateAttempts: this.locateAttempts,
        problems: this.problems,
        callCounts: this.callCounts,
        callbackCounts: this.callbackCounts,
        positionFormat: "t (wall ms), ctxTime, then the callback args: sec, arg1, pageIndex, measureIndex, eventIndex, staffNumber",
        positions: this.positions,
        secondsFormat: "t (wall ms), request sent (wall ms), answered during the request call (1/0), sec, ctxTime, outputTimestamp.contextTime, outputTimestamp.performanceTime (wall ms)",
        seconds: this.seconds,
        barScan: this.scanResult,
        store: storeSnapshot()
      };
    }
  };
  function storeSnapshot() {
    try {
      const data = window.UGAPP?.store?.page?.data;
      if (!data || typeof data !== "object") return null;
      const tabView = data.tab_view;
      const tab = data.tab;
      const json = JSON.stringify(tabView?.tabVideoSync ?? null);
      return {
        dataKeys: Object.keys(data),
        tabViewKeys: tabView ? Object.keys(tabView) : null,
        tabVideoSync: json.length > 5e4 ? `${json.slice(0, 5e4)}\u2026` : JSON.parse(json),
        tab: tab ? Object.fromEntries(Object.entries(tab).filter(([, v]) => v === null || typeof v !== "object").map(([k, v]) => [k, typeof v === "string" ? v.slice(0, 200) : v])) : null
      };
    } catch (err) {
      return { error: String(err) };
    }
  }

  // src/content/ug-main/probe/recorder.ts
  function startProbe() {
    const state = new ProbeState();
    installNetworkHooks(state);
    const audio = installAudioHooks(state);
    installMiscHooks(state);
    const dom = new DomRecorder(state);
    dom.logInteractions();
    const xtz = new XtzRecorder(state);
    xtz.start();
    const afterLoad = () => {
      window.setTimeout(() => {
        try {
          state.earlyGlobals = snapshotGlobals();
        } catch {
        }
        dom.observe();
      }, 2e3);
    };
    if (document.readyState === "complete") afterLoad();
    else window.addEventListener("load", afterLoad, { once: true });
    const reply = (message) => window.postMessage(message, "/");
    window.addEventListener("message", (e) => {
      if (e.source !== window || !isProbeCommand(e.data)) return;
      if (e.data.kind === "mark") {
        state.counts.markers++;
        state.record(state.markers, "marker", { label: e.data.label.slice(0, 200) });
      } else if (e.data.kind === "scanBars") {
        void xtz.scanBars();
      } else {
        try {
          const report = buildReport(state, dom, audio.describe(), xtz);
          const tabId = /(\d{3,})(?:[/?#]|$)/.exec(location.pathname)?.[1] ?? "page";
          const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-").slice(0, 19);
          reply({ ugpaProbe: "reply", kind: "report", fileName: `ugpa-probe-${tabId}-${stamp}.json`, json: JSON.stringify(report) });
        } catch (err) {
          reply({ ugpaProbe: "reply", kind: "error", detail: `Building the report failed: ${String(err)}` });
        }
      }
    });
    window.setInterval(() => reply({ ugpaProbe: "reply", kind: "status", sinceMs: state.startedMs, counts: { ...state.counts }, xtz: { ...xtz.live } }), 250);
    console.info("[UG Play-Along] probe is recording on this page");
  }
  function buildReport(state, dom, audio, xtz) {
    const pageStore = readPageStore();
    return {
      probeVersion: PROBE_VERSION,
      url: location.href,
      title: document.title,
      startedAt: new Date(state.startedMs).toISOString(),
      savedAt: (/* @__PURE__ */ new Date()).toISOString(),
      startedMs: Math.round(state.startedMs),
      userAgent: navigator.userAgent,
      counts: state.counts,
      kindCounts: state.kindCounts,
      xtz: { ...xtz.report(), events: state.xtzEvents },
      markers: state.markers,
      interactions: state.interactions,
      navigations: state.navigations,
      pageErrors: state.pageErrors,
      workersAndWasm: state.misc,
      network: state.network,
      audio: { ...audio, events: state.audioEvents, clockSamples: state.clockSamples },
      media: { events: state.mediaEvents },
      dom: { ...dom.summary(), inventory: domInventory() },
      frameworks: probeFrameworks(dom),
      globals: { atLoad: state.earlyGlobals, atSave: snapshotGlobals(), search: searchGlobals() },
      pageStoreSearch: searchPageStore(pageStore)
    };
  }

  // src/content/ug-main/index.ts
  try {
    new UgBridge().start();
  } catch (err) {
    console.warn("[UG Play-Along] UG bridge failed to start", err);
  }
  if (probeArmedAt(localStorage) !== null) {
    try {
      startProbe();
    } catch (err) {
      console.warn("[UG Play-Along] probe failed to start", err);
    }
  }
})();
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vc3JjL2FkYXB0ZXJzL3VnL3Byb3RvY29sLnRzIiwgIi4uL3NyYy9hZGFwdGVycy91Zy9tYWluL3h0ei1sb2NhdGUudHMiLCAiLi4vc3JjL2FkYXB0ZXJzL3VnL21haW4vYnJpZGdlLnRzIiwgIi4uL3NyYy9zaGFyZWQvcHJvYmUudHMiLCAiLi4vc3JjL2NvbnRlbnQvdWctbWFpbi9wcm9iZS91dGlsLnRzIiwgIi4uL3NyYy9jb250ZW50L3VnLW1haW4vcHJvYmUvYXVkaW8udHMiLCAiLi4vc3JjL2NvbnRlbnQvdWctbWFpbi9wcm9iZS9kb20udHMiLCAiLi4vc3JjL2NvbnRlbnQvdWctbWFpbi9wcm9iZS9nbG9iYWxzLnRzIiwgIi4uL3NyYy9jb250ZW50L3VnLW1haW4vcHJvYmUvbWlzYy50cyIsICIuLi9zcmMvY29udGVudC91Zy1tYWluL3Byb2JlL25ldHdvcmsudHMiLCAiLi4vc3JjL2NvbnRlbnQvdWctbWFpbi9wcm9iZS9zdGF0ZS50cyIsICIuLi9zcmMvY29udGVudC91Zy1tYWluL3Byb2JlL3h0ei50cyIsICIuLi9zcmMvY29udGVudC91Zy1tYWluL3Byb2JlL3JlY29yZGVyLnRzIiwgIi4uL3NyYy9jb250ZW50L3VnLW1haW4vaW5kZXgudHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbIi8vIE1lc3NhZ2VzIGJldHdlZW4gdGhlIFVHIGJyaWRnZSAoTUFJTiB3b3JsZCwgc3JjL2FkYXB0ZXJzL3VnL21haW4vYnJpZGdlLnRzKSBhbmQgdGhlIFVHXHJcbi8vIGFkYXB0ZXIgKGlzb2xhdGVkIHdvcmxkLCBzcmMvYWRhcHRlcnMvdWcvYWRhcHRlci50cykuIFRoZSBpc29sYXRlZCBzaWRlIHNlbmRzIG9uZSB0YWdnZWRcclxuLy8gd2luZG93IG1lc3NhZ2UgY2FycnlpbmcgYSBNZXNzYWdlQ2hhbm5lbCBwb3J0OyBldmVyeXRoaW5nIGVsc2UgZ29lcyBvdmVyIHRoYXQgcG9ydCwgc28gVUcnc1xyXG4vLyBvd24gYG1lc3NhZ2VgIGxpc3RlbmVycyBuZXZlciBzZWUgdGhlIDMwLXBlci1zZWNvbmQgY2xvY2sgdHJhZmZpYy5cclxuLy8gRW5naW5lIGZhY3RzIGJlaGluZCB0aGVzZSBtZXNzYWdlczogZG9jcy9JTlZFU1RJR0FUSU9OLm1kIFEyXHUyMDEzUTEwLlxyXG5cclxuaW1wb3J0IHR5cGUgeyBDb250cm9sQWN0aW9uLCBTY2FuS2luZCB9IGZyb20gJy4uL2FkYXB0ZXInO1xyXG5cclxuZXhwb3J0IHR5cGUgeyBDb250cm9sQWN0aW9uLCBTY2FuS2luZCB9O1xyXG5cclxuZXhwb3J0IGNvbnN0IEJSSURHRV9WRVJTSU9OID0gMTtcclxuXHJcbmV4cG9ydCBpbnRlcmZhY2UgQnJpZGdlQ29ubmVjdCB7XHJcbiAgdWdwYUJyaWRnZTogJ2Nvbm5lY3QnO1xyXG4gIHY6IG51bWJlcjtcclxufVxyXG5cclxuZXhwb3J0IGNvbnN0IGlzQnJpZGdlQ29ubmVjdCA9IChkOiB1bmtub3duKTogZCBpcyBCcmlkZ2VDb25uZWN0ID0+XHJcbiAgdHlwZW9mIGQgPT09ICdvYmplY3QnICYmIGQgIT09IG51bGwgJiYgKGQgYXMgeyB1Z3BhQnJpZGdlPzogdW5rbm93biB9KS51Z3BhQnJpZGdlID09PSAnY29ubmVjdCc7XHJcblxyXG4vLyBTY2FuczogJ2Jhcicgc3RlcHMgd2l0aCBtb3ZlUGxheWJhY2tQb3NpdGlvblRvTmV4dE1lYXN1cmUgKGZyb20gdGhlIHNvbmcgc3RhcnQsIHJlYWQgYWZ0ZXIgcmV3aW5kKS5cclxuLy8gTm8gYmVhdCBzY2FuOiBtb3ZlUGxheWJhY2tQb3NpdGlvblRvTmV4dEJpdCBtb3ZlcyBub3RlIGJ5IG5vdGUsIG5vdCBiZWF0IGJ5IGJlYXQgKFBoYXNlIDIgdGVzdCkuXHJcblxyXG5leHBvcnQgaW50ZXJmYWNlIFNjYW5Qb2ludCB7XHJcbiAgc2VjOiBudW1iZXI7XHJcbiAgLyoqIFRoZSBlbmdpbmUncyBkcmF3aW5nIGluZGV4IGZvciB0aGUgYmFyOiBkZXBlbmRzIG9uIHRoZSBzZWxlY3RlZCBwYXJ0IChRMikuIERpYWdub3N0aWNzIG9ubHkuICovXHJcbiAgbWVhc3VyZUluZGV4OiBudW1iZXIgfCBudWxsO1xyXG59XHJcblxyXG5leHBvcnQgaW50ZXJmYWNlIEVuZ2luZUluZm8ge1xyXG4gIHN0YXRlOiAnd2FpdGluZycgfCAnZm91bmQnIHwgJ2ZhaWxlZCc7XHJcbiAgcmVhc29uOiBzdHJpbmc7XHJcbiAgLyoqIGFwaS52ZXJzaW9uLCBlLmcuIHRoZSBlbmdpbmUgYnVpbGQuICovXHJcbiAgdmVyc2lvbjogc3RyaW5nIHwgbnVsbDtcclxuICAvKiogRW5naW5lIG1ldGhvZHMgb3IgY2FsbGJhY2tzIHdlIHJlbHkgb24gdGhhdCBhcmUgbWlzc2luZy4gKi9cclxuICBtaXNzaW5nOiBzdHJpbmdbXTtcclxufVxyXG5cclxuZXhwb3J0IGludGVyZmFjZSBUYWJNZXRhIHtcclxuICBpZDogc3RyaW5nIHwgbnVsbDtcclxuICB0aXRsZTogc3RyaW5nIHwgbnVsbDtcclxuICBhcnRpc3Q6IHN0cmluZyB8IG51bGw7XHJcbiAgdHlwZTogc3RyaW5nIHwgbnVsbDtcclxuICAvKiogVUcncyBvd24gc3luY2VkIHZpZGVvIGZvciB0aGlzIHRhYiwgaWYgaXQgaGFzIG9uZSAoUTE2KS4gKi9cclxuICB1Z1ZpZGVvOiB7IHlvdVR1YmVWaWRlb0lkOiBzdHJpbmc7IHZpZGVvUG9pbnRzVXJsOiBzdHJpbmcgfSB8IG51bGw7XHJcbn1cclxuXHJcbi8qKiBXaGF0IHRoZSBlbmdpbmUgYW5ub3VuY2VkIGluIG9uU2NvcmVMb2FkZWQuIFVuaXRzIGFyZSBhcyB0aGUgZW5naW5lIHNlbmRzIHRoZW0uICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU2NvcmVJbmZvIHtcclxuICBrZXlzOiBzdHJpbmdbXTtcclxuICBkdXJhdGlvblJhdzogbnVtYmVyIHwgbnVsbDtcclxuICBzdGFydFRlbXBvQnBtOiBudW1iZXIgfCBudWxsO1xyXG4gIC8qKiBVRydzIG93biBiYXIgY291bnQgKG9uU2NvcmVMb2FkZWQgYG5tZWFzdXJlc2A7IHNlZW4gMjAyNi0xMi0wNiwgbWVhbmluZyB0byBiZSBjb25maXJtZWQpLiAqL1xyXG4gIG5tZWFzdXJlczogbnVtYmVyIHwgbnVsbDtcclxuICAvKiogb25TY29yZUxvYWRlZCBgaGF2ZUFuYWNydXNpc2A6IHRoZSBzY29yZSBzdGFydHMgd2l0aCBhIHBpY2t1cCBiYXIuICovXHJcbiAgaGF2ZUFuYWNydXNpczogYm9vbGVhbiB8IG51bGw7XHJcbiAgbWFya3M6IHsgbmFtZTogc3RyaW5nOyB0aW1lOiBudW1iZXIgfVtdO1xyXG4gIHBhcnRzOiBzdHJpbmdbXTtcclxuICAvKiogVGhlIHJhdyBKU09OLCB0cnVuY2F0ZWQgZm9yIHZlcnkgbG9uZyBzY29yZXMuIEZvciBkaWFnbm9zdGljcy4gKi9cclxuICBqc29uOiBzdHJpbmc7XHJcbn1cclxuXHJcbi8qKiBCcmlkZ2UgXHUyMTkyIGFkYXB0ZXIuIEV2ZXJ5IHRpbWVzdGFtcCBpcyB3YWxsLWNsb2NrIG1zIHRha2VuIGluIHRoZSBNQUlOIHdvcmxkLiAqL1xyXG5leHBvcnQgdHlwZSBCcmlkZ2VFdmVudCA9XHJcbiAgfCB7IHQ6ICdoZWxsbyc7IHY6IG51bWJlciB9XHJcbiAgfCB7IHQ6ICdlbmdpbmUnOyBpbmZvOiBFbmdpbmVJbmZvIH1cclxuICB8IHsgdDogJ3RhYic7IG1ldGE6IFRhYk1ldGEgfVxyXG4gIC8qKiBUaGUgYGx5cmljc2AgbWFya3VwIGZyb20gVUcncyB0YWIgZGF0YSAoL3YxL3RhYi9wcm8vbWV0YSwgUTMpLCBvciBudWxsIGlmIGl0IGhhcyBub25lLiAqL1xyXG4gIHwgeyB0OiAnbHlyaWNzJzsgdGFiSWQ6IHN0cmluZyB8IG51bGw7IG1hcmt1cDogc3RyaW5nIHwgbnVsbCB9XHJcbiAgfCB7IHQ6ICdzY29yZSc7IHdhbGxNczogbnVtYmVyOyBzY29yZTogU2NvcmVJbmZvIH1cclxuICAvKiogQW4gZW5naW5lIHBvc2l0aW9uIHJlYWRpbmc6IGZyb20gb3VyIGNsb2NrIHBvbGwsIG9yIGEgcGVyLW5vdGUgcG9zaXRpb24gZXZlbnQuICovXHJcbiAgfCB7IHQ6ICdzYW1wbGUnOyB3YWxsTXM6IG51bWJlcjsgc2VjOiBudW1iZXI7IHNyYzogJ3BvbGwnIHwgJ25vdGUnIH1cclxuICAvKiogRW5naW5lIHBsYXkgc3RhdHVzOiAwID0gcGxheWluZywgMSA9IHBhdXNlZCwgMiA9IHN0b3BwZWQvcmVhZHkgKFE2KS4gKi9cclxuICB8IHsgdDogJ3N0YXR1cyc7IHdhbGxNczogbnVtYmVyOyBzdGF0dXM6IG51bWJlciB9XHJcbiAgLyoqIFRoZSBwbGF5IGhlYWQgd2FzIG1vdmVkIChiYXIgY2xpY2ssIGxvb3AganVtcCwgb3IgYSBzZWVrIHRocm91Z2ggdGhlIGFwaSkuICovXHJcbiAgfCB7IHQ6ICdqdW1wJzsgd2FsbE1zOiBudW1iZXI7IHNlYzogbnVtYmVyOyBjYXVzZTogJ3BsYXloZWFkJyB8ICdzZWVrJyB9XHJcbiAgLyoqIFRoZSBlbmdpbmUncyBzcGVlZCBjaGFuZ2VkOiBieSBVRydzIG93biBjb250cm9sLCBvciBieSBvdXIgYXBpIGNhbGwgKG93bjogdHJ1ZSwgdGhlIHNvbmcgc3BlZWQgRjIpLiAqL1xyXG4gIHwgeyB0OiAnc3BlZWQnOyB3YWxsTXM6IG51bWJlcjsgc3BlZWQ6IG51bWJlcjsgb3duOiBib29sZWFuIH1cclxuICB8IHsgdDogJ2xvb3AnOyB3YWxsTXM6IG51bWJlcjsgZW5hYmxlZDogYm9vbGVhbiB9XHJcbiAgfCB7IHQ6ICd2b2x1bWUnOyB2b2x1bWU6IG51bWJlcjsgbXV0ZWQ6IGJvb2xlYW4gfVxyXG4gIHwgeyB0OiAnc2Nhbic7IGtpbmQ6IFNjYW5LaW5kOyBzdGF0ZTogJ3J1bm5pbmcnIHwgJ2RvbmUnIHwgJ2ZhaWxlZCc7IHN0ZXBzOiBudW1iZXI7IGRldGFpbDogc3RyaW5nOyBwb2ludHM/OiBTY2FuUG9pbnRbXSB9XHJcbiAgfCB7IHQ6ICdjb250cm9sJzsgaWQ6IG51bWJlcjsgYWN0aW9uOiBDb250cm9sQWN0aW9uOyBvazogYm9vbGVhbjsgZGV0YWlsOiBzdHJpbmcgfTtcclxuXHJcbi8qKiBBZGFwdGVyIFx1MjE5MiBicmlkZ2UuICovXHJcbmV4cG9ydCB0eXBlIEJyaWRnZUNvbW1hbmQgPVxyXG4gIHwgeyB0OiAnc2Nhbic7IGtpbmQ6IFNjYW5LaW5kIH1cclxuICB8IHsgdDogJ2NvbnRyb2wnOyBpZDogbnVtYmVyOyBhY3Rpb246IENvbnRyb2xBY3Rpb247IHZhbHVlPzogbnVtYmVyIH1cclxuICAvKiogU2VuZCB0aGUgY3VycmVudCBlbmdpbmUsIHRhYiwgc2NvcmUsIHNwZWVkLCBsb29wIGFuZCBzdGF0dXMgYWdhaW4uICovXHJcbiAgfCB7IHQ6ICdyZXNlbmQnIH07XHJcbiIsICIvLyBGaW5kcyBVRydzIHBsYXllciBlbmdpbmUgKFwieHR6XCIpIGZyb20gdGhlIHBhZ2UncyBNQUlOIHdvcmxkLlxuLy9cbi8vIEV2aWRlbmNlIChkb2NzL0lOVkVTVElHQVRJT04ubWQsIGZpbmRpbmdzIFEyL1EzOyBVRyBidW5kbGVzIG9mIDIwMjYtMTItMDUpOlxuLy8gLSBVRydzIGZyb250IGVuZCBpcyB3ZWJwYWNrIDUuIEl0cyBydW50aW1lIHBhdGNoZXMgc2VsZi53ZWJwYWNrQ2h1bmt1Z19yZWFjdF9pMThuX2VzNi5wdXNoOlxuLy8gICBmb3IgYSBwdXNoZWQgW2NodW5rSWRzLCBtb2R1bGVzLCBjYWxsYmFja10gd2hvc2UgY2h1bmsgaWRzIGFyZSBub3QgbG9hZGVkIHlldCwgaXQgY2FsbHNcbi8vICAgY2FsbGJhY2soX193ZWJwYWNrX3JlcXVpcmVfXyksIGFuZCBfX3dlYnBhY2tfcmVxdWlyZV9fLm0gaG9sZHMgZXZlcnkgbG9hZGVkIG1vZHVsZSBmYWN0b3J5LlxuLy8gLSBPbmUgbW9kdWxlIGlzIHRoZSBcIlhUWiBBUEkgc2VydmljZVwiIHsgaW5pdCwgYXBpLCBpc0luaXRpYWxpemVkLCBsaXN0ZW5lcnMsIHNldExpc3RlbmVycyxcbi8vICAgY2xlYXJMaXN0ZW5lcnMgfS4gSXRzIGZhY3RvcnkgY29udGFpbnMgWFRaX1NFUlZJQ0VfTUFSS0VSIChhIGxvZyB0ZXh0LCBzdXJ2aXZlcyBtaW5pZnlpbmcpLFxuLy8gICBzbyB3ZSBuZXZlciBkZXBlbmQgb24gd2VicGFjaydzIG51bWVyaWMgbW9kdWxlIGlkcyBvciBtaW5pZmllZCBleHBvcnQgbmFtZXMuXG4vLyAtIHNlcnZpY2UuYXBpIHdyYXBzIHRoZSBXQVNNIGVuZ2luZTogcGxheShjb3VudGRvd24pLCBwYXVzZSgpLCBzZXRQbGF5UG9zaXRpb25CeVRpbWUoc2VjKSxcbi8vICAgcmVxdWVzdFBsYXliYWNrU2Vjb25kKCksIHNldFBsYXliYWNrU3BlZWQoeCksIFx1MjAyNiBlYWNoIGNhbGxpbmcgX3dhc21DYWxsU2FmZShuYW1lLCBcdTIwMjYpLlxuLy8gLSBhcGkuX3h0ek1haW5XYXNtTW9kdWxlIGlzIHRoZSBFbXNjcmlwdGVuIE1vZHVsZS4gVGhlIGVuZ2luZSBjYWxscyBiYWNrIGludG8gSlMgdGhyb3VnaCBpdHNcbi8vICAgcHJvcGVydGllcywgbG9va2VkIHVwIGF0IGNhbGwgdGltZTogb25QbGF5YmFja1Bvc2l0aW9uQ2hhbmdlZChzZWMsID8sIHBhZ2UsIG1lYXN1cmUsIGV2ZW50LFxuLy8gICBzdGFmZiksIG9uUGxheWJhY2tTZWNvbmRSZXNwb25zZShzZWMpLCBvblBsYXliYWNrU3RhdHVzQ2hhbmdlZChzdGF0dXM7IDAgPSBwbGF5aW5nKSwgXHUyMDI2XG5cbmV4cG9ydCBjb25zdCBVR19DSFVOS19HTE9CQUwgPSAnd2VicGFja0NodW5rdWdfcmVhY3RfaTE4bl9lczYnO1xuZXhwb3J0IGNvbnN0IFhUWl9TRVJWSUNFX01BUktFUiA9ICdYVFogQVBJIHNlcnZpY2UgaXMgYWxyZWFkeSBpbml0aWFsaXplZCc7XG5cbmV4cG9ydCBpbnRlcmZhY2UgV2VicGFja1JlcXVpcmUge1xuICAoaWQ6IHN0cmluZyk6IHVua25vd247XG4gIG06IFJlY29yZDxzdHJpbmcsIHVua25vd24+O1xufVxuXG5leHBvcnQgdHlwZSBYdHpNb2R1bGUgPSBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPjtcblxuLyoqIFRoZSBwbGF5ZXIgd3JhcHBlci4gTWV0aG9kcyBhcmUgY2hlY2tlZCBhdCBydW50aW1lIGJlZm9yZSB1c2U6IFVHIGNhbiBjaGFuZ2UgdGhlbS4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgWHR6QXBpIHtcbiAgX3dhc21DYWxsU2FmZT86IChuYW1lOiBzdHJpbmcsIHJldHVyblR5cGU6IHN0cmluZywgYXJnVHlwZXM6IHN0cmluZ1tdLCBhcmdzOiB1bmtub3duW10pID0+IHVua25vd247XG4gIF94dHpNYWluV2FzbU1vZHVsZT86IFh0ek1vZHVsZSB8IG51bGw7XG4gIF94dHpBdWRpb01vZHVsZT86IHsgYXVkaW9Db250ZXh0PzogdW5rbm93biB9IHwgbnVsbDtcbiAgW21ldGhvZDogc3RyaW5nXTogdW5rbm93bjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBYdHpTZXJ2aWNlIHtcbiAgYXBpOiBYdHpBcGkgfCBudWxsO1xuICBpc0luaXRpYWxpemVkOiBib29sZWFuO1xuICBsaXN0ZW5lcnM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+O1xuICBzZXRMaXN0ZW5lcnM6ICguLi5hcmdzOiB1bmtub3duW10pID0+IHZvaWQ7XG59XG5cbmV4cG9ydCB0eXBlIFh0ekxvY2F0ZVJlc3VsdCA9XG4gIHwgeyBvazogdHJ1ZTsgc2VydmljZTogWHR6U2VydmljZTsgYXBpOiBYdHpBcGk7IG1vZHVsZTogWHR6TW9kdWxlIH1cbiAgfCB7IG9rOiBmYWxzZTsgcmVhc29uOiBzdHJpbmcgfTtcblxuZXhwb3J0IGZ1bmN0aW9uIGlzWHR6U2VydmljZSh2YWx1ZTogdW5rbm93bik6IHZhbHVlIGlzIFh0elNlcnZpY2Uge1xuICBpZiAodHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JyB8fCB2YWx1ZSA9PT0gbnVsbCkgcmV0dXJuIGZhbHNlO1xuICBjb25zdCBzID0gdmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj47XG4gIHJldHVybiB0eXBlb2Ygcy5zZXRMaXN0ZW5lcnMgPT09ICdmdW5jdGlvbicgJiYgdHlwZW9mIHMubGlzdGVuZXJzID09PSAnb2JqZWN0JyAmJiAnYXBpJyBpbiBzICYmICdpc0luaXRpYWxpemVkJyBpbiBzO1xufVxuXG4vKiogQm9ycm93cyB3ZWJwYWNrJ3MgcmVxdWlyZSBmdW5jdGlvbiB0aHJvdWdoIHRoZSBjaHVuayBhcnJheSwgb3IgbnVsbCBpZiB0aGUgcnVudGltZSBpc24ndCB0aGVyZSB5ZXQuICovXG5leHBvcnQgZnVuY3Rpb24gZ2V0V2VicGFja1JlcXVpcmUod2luOiBvYmplY3QpOiBXZWJwYWNrUmVxdWlyZSB8IG51bGwge1xuICBjb25zdCBjaHVua3MgPSAod2luIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KVtVR19DSFVOS19HTE9CQUxdO1xuICAvLyBCZWZvcmUgdGhlIHJ1bnRpbWUgbG9hZHMsIHB1c2ggaXMgdGhlIHBsYWluIEFycmF5IG9uZSwgYW5kIG91ciBlbnRyeSB3b3VsZCBzaXQgaW4gdGhlIHF1ZXVlLlxuICBpZiAoIUFycmF5LmlzQXJyYXkoY2h1bmtzKSB8fCBjaHVua3MucHVzaCA9PT0gQXJyYXkucHJvdG90eXBlLnB1c2gpIHJldHVybiBudWxsO1xuICBjb25zdCBib3g6IHsgcmVxOiBXZWJwYWNrUmVxdWlyZSB8IG51bGwgfSA9IHsgcmVxOiBudWxsIH07XG4gIC8vIEEgY2h1bmsgaWQgdGhhdCBpcyBuZXZlciByZWFsLCBzbyB0aGUgcnVudGltZSBhbHdheXMgcnVucyB0aGUgY2FsbGJhY2suXG4gIGNodW5rcy5wdXNoKFtbYHVncGEtJHtEYXRlLm5vdygpfS0ke01hdGgucmFuZG9tKCl9YF0sIHt9LCAocmVxOiB1bmtub3duKSA9PiB7XG4gICAgaWYgKHR5cGVvZiByZXEgPT09ICdmdW5jdGlvbicgJiYgdHlwZW9mIChyZXEgYXMgeyBtPzogdW5rbm93biB9KS5tID09PSAnb2JqZWN0JykgYm94LnJlcSA9IHJlcSBhcyBXZWJwYWNrUmVxdWlyZTtcbiAgfV0pO1xuICByZXR1cm4gYm94LnJlcTtcbn1cblxuLyoqXG4gKiBUaGUgaWQgb2YgdGhlIG1vZHVsZSB3aG9zZSBmYWN0b3J5IGNvbnRhaW5zIGBtYXJrZXJgLCBvciBudWxsLiBSZWFkcyBmYWN0b3J5IHNvdXJjZSBvbmx5LlxuICogV2l0aCBgc2tpcGAsIGlkcyBhbHJlYWR5IGluIGl0IGFyZSBub3QgcmVhZCBhZ2FpbiBhbmQgZXZlcnkgaWQgcmVhZCBpcyBhZGRlZCAoZm9yIHBvbGxpbmcpLlxuICovXG5leHBvcnQgZnVuY3Rpb24gZmluZE1vZHVsZUlkKHJlcTogV2VicGFja1JlcXVpcmUsIG1hcmtlcjogc3RyaW5nLCBza2lwPzogU2V0PHN0cmluZz4pOiBzdHJpbmcgfCBudWxsIHtcbiAgZm9yIChjb25zdCBpZCBvZiBPYmplY3Qua2V5cyhyZXEubSkpIHtcbiAgICBpZiAoc2tpcD8uaGFzKGlkKSkgY29udGludWU7XG4gICAgc2tpcD8uYWRkKGlkKTtcbiAgICBjb25zdCBmYWN0b3J5ID0gcmVxLm1baWRdO1xuICAgIGlmICh0eXBlb2YgZmFjdG9yeSAhPT0gJ2Z1bmN0aW9uJykgY29udGludWU7XG4gICAgbGV0IHNvdXJjZTogc3RyaW5nO1xuICAgIHRyeSB7XG4gICAgICBzb3VyY2UgPSBGdW5jdGlvbi5wcm90b3R5cGUudG9TdHJpbmcuY2FsbChmYWN0b3J5KTtcbiAgICB9IGNhdGNoIHtcbiAgICAgIGNvbnRpbnVlO1xuICAgIH1cbiAgICBpZiAoc291cmNlLmluY2x1ZGVzKG1hcmtlcikpIHJldHVybiBpZDtcbiAgfVxuICByZXR1cm4gbnVsbDtcbn1cblxubGV0IGNhY2hlZFJlcXVpcmU6IFdlYnBhY2tSZXF1aXJlIHwgbnVsbCA9IG51bGw7XG5sZXQgc2VydmljZU1vZHVsZUlkOiBzdHJpbmcgfCBudWxsID0gbnVsbDtcbi8qKiBNb2R1bGUgaWRzIGFscmVhZHkgc2VhcmNoZWQgZm9yIHRoZSBtYXJrZXIgKGZhY3RvcmllcyBkb24ndCBjaGFuZ2Ugb25jZSByZWdpc3RlcmVkKS4gKi9cbmxldCBzZWFyY2hlZElkcyA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuXG4vKipcbiAqIExvY2F0ZXMgdGhlIFhUWiBzZXJ2aWNlLCBpdHMgYXBpIGFuZCB0aGUgRW1zY3JpcHRlbiBNb2R1bGUuIENhbGwgaXQgb25seSBvbmNlIFVHJ3MgcGxheWVyXG4gKiBleGlzdHMgKGNhbnZhcyN4dHpfY2FudmFzKSwgc28gdGhlIHNlcnZpY2UgbW9kdWxlIGhhcyBhbHJlYWR5IHJ1biBhbmQgcmVxdWlyZSgpIGp1c3RcbiAqIHJldHVybnMgaXRzIGV4cG9ydHMuIEZhaWx1cmVzIGNhcnJ5IGEgcmVhc29uIGZvciB0aGUgZGlhZ25vc3RpY3Mgb3ZlcmxheS5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGxvY2F0ZVh0eih3aW46IG9iamVjdCk6IFh0ekxvY2F0ZVJlc3VsdCB7XG4gIC8vIENhY2hlZDogZXZlcnkgZ2V0V2VicGFja1JlcXVpcmUoKSBjYWxsIGxlYXZlcyBhbiBlbnRyeSBpbiBVRydzIGNodW5rIGFycmF5LlxuICBjb25zdCByZXEgPSAoY2FjaGVkUmVxdWlyZSA/Pz0gZ2V0V2VicGFja1JlcXVpcmUod2luKSk7XG4gIGlmICghcmVxKSByZXR1cm4geyBvazogZmFsc2UsIHJlYXNvbjogYHdlYnBhY2sgcnVudGltZSBub3QgZm91bmQgKCR7VUdfQ0hVTktfR0xPQkFMfSlgIH07XG4gIHNlcnZpY2VNb2R1bGVJZCA/Pz0gZmluZE1vZHVsZUlkKHJlcSwgWFRaX1NFUlZJQ0VfTUFSS0VSLCBzZWFyY2hlZElkcyk7XG4gIGlmIChzZXJ2aWNlTW9kdWxlSWQgPT09IG51bGwpIHJldHVybiB7IG9rOiBmYWxzZSwgcmVhc29uOiAnWFRaIHNlcnZpY2UgbW9kdWxlIG5vdCBsb2FkZWQgKHlldD8pJyB9O1xuICBsZXQgZXhwb3J0czogdW5rbm93bjtcbiAgdHJ5IHtcbiAgICBleHBvcnRzID0gcmVxKHNlcnZpY2VNb2R1bGVJZCk7XG4gIH0gY2F0Y2ggKGVycikge1xuICAgIHJldHVybiB7IG9rOiBmYWxzZSwgcmVhc29uOiBgcmVxdWlyZSgke3NlcnZpY2VNb2R1bGVJZH0pIHRocmV3OiAke1N0cmluZyhlcnIpfWAgfTtcbiAgfVxuICBpZiAodHlwZW9mIGV4cG9ydHMgIT09ICdvYmplY3QnIHx8IGV4cG9ydHMgPT09IG51bGwpIHJldHVybiB7IG9rOiBmYWxzZSwgcmVhc29uOiAnWFRaIHNlcnZpY2UgbW9kdWxlIGhhcyBubyBleHBvcnRzJyB9O1xuICBjb25zdCBzZXJ2aWNlID0gT2JqZWN0LnZhbHVlcyhleHBvcnRzKS5maW5kKGlzWHR6U2VydmljZSk7XG4gIGlmICghc2VydmljZSkgcmV0dXJuIHsgb2s6IGZhbHNlLCByZWFzb246ICdYVFogc2VydmljZSBvYmplY3Qgbm90IGZvdW5kIGluIGl0cyBtb2R1bGUgKHNoYXBlIGNoYW5nZWQ/KScgfTtcbiAgaWYgKCFzZXJ2aWNlLmlzSW5pdGlhbGl6ZWQgfHwgIXNlcnZpY2UuYXBpKSByZXR1cm4geyBvazogZmFsc2UsIHJlYXNvbjogJ1hUWiBzZXJ2aWNlIG5vdCBpbml0aWFsaXplZCB5ZXQnIH07XG4gIGNvbnN0IG1vZHVsZSA9IHNlcnZpY2UuYXBpLl94dHpNYWluV2FzbU1vZHVsZTtcbiAgaWYgKHR5cGVvZiBtb2R1bGUgIT09ICdvYmplY3QnIHx8IG1vZHVsZSA9PT0gbnVsbCkgcmV0dXJuIHsgb2s6IGZhbHNlLCByZWFzb246ICdhcGkuX3h0ek1haW5XYXNtTW9kdWxlIG1pc3NpbmcnIH07XG4gIHJldHVybiB7IG9rOiB0cnVlLCBzZXJ2aWNlLCBhcGk6IHNlcnZpY2UuYXBpLCBtb2R1bGUgfTtcbn1cblxuLyoqIEZvciB0ZXN0czogZm9yZ2V0IHRoZSBjYWNoZWQgbW9kdWxlIGlkLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHJlc2V0WHR6TG9jYXRlQ2FjaGUoKTogdm9pZCB7XG4gIGNhY2hlZFJlcXVpcmUgPSBudWxsO1xuICBzZXJ2aWNlTW9kdWxlSWQgPSBudWxsO1xuICBzZWFyY2hlZElkcyA9IG5ldyBTZXQoKTtcbn1cbiIsICIvLyBVRyBicmlkZ2UgKE1BSU4gd29ybGQpOiBmaW5kcyBVRydzIHBsYXllciBlbmdpbmUsIGhvb2tzIGl0LCBhbmQgcmVsYXlzIHdoYXQgaXQgc2F5cyB0byB0aGVcclxuLy8gaXNvbGF0ZWQtd29ybGQgYWRhcHRlci4gSG9va3MgYW5kIHJlbGF5cyBvbmx5OyBhbGwgbG9naWMgbGl2ZXMgaW4gdGhlIGFkYXB0ZXIgYW5kIGNvcmUuXHJcbi8vIEV2aWRlbmNlIGZvciBldmVyeSBob29rOiBkb2NzL0lOVkVTVElHQVRJT04ubWQgUTJcdTIwMTNRMTAgKHByb2JlIHYyLCAyMDI2LTEyLTA1KS5cclxuLy9cclxuLy8gLSBDbG9jazogcG9sbHMgYXBpLnJlcXVlc3RQbGF5YmFja1NlY29uZCgpIChhbnN3ZXJlZCBzeW5jaHJvbm91c2x5KSBhdCB+MzAgSHogd2hpbGUgcGxheWluZy5cclxuLy8gICBUaGUgYW5zd2VycyB0byBvdXIgb3duIHJlcXVlc3RzIGFyZSBub3QgcGFzc2VkIG9uIHRvIFVHLCB3aG9zZSBoYW5kbGVyIHdvdWxkIG90aGVyd2lzZVxyXG4vLyAgIGRpc3BhdGNoIGEgUmVkdXggdXBkYXRlIGZvciBlYWNoIG9uZS5cclxuLy8gLSBFdmVudHM6IHBsYXkgc3RhdHVzLCBwbGF5LWhlYWQganVtcHMsIGxvb3AsIHNwZWVkIChzZWVuIGluIFVHJ3MgU2V0UGxheWJhY2tTcGVlZCBjYWxscyksXHJcbi8vICAgdm9sdW1lLCBhbmQgdGhlIHNjb3JlIHN1bW1hcnkgZnJvbSBvblNjb3JlTG9hZGVkLlxyXG4vLyAtIEJhciBzY2FuOiByZXdpbmQsIHJlYWQgdGhlIGNsb2NrICh0aGUgc29uZyBzdGFydDogcmV3aW5kIGZpcmVzIG5vIHBvc2l0aW9uIGV2ZW50KSwgdGhlbiBzdGVwXHJcbi8vICAgYmFyIGJ5IGJhcjsgYWZ0ZXJ3YXJkcyB0aGUgcG9zaXRpb24gaXMgcmVzdG9yZWQuIFRoZSBzdGVwIHNraXBzIGJhcnMgd2l0aCBubyBub3Rlcy5cclxuLy8gLSBDb250cm9sIHRlc3RzOiBwbGF5LCBwYXVzZSwgc2Vlaywgc3BlZWQsIHZvbHVtZSB0aHJvdWdoIHRoZSBhcGksIGZvciBQaGFzZSAyJ3MgcmVwb3J0LlxyXG4vLyAtIEx5cmljczogVUcgZmV0Y2hlcyB0aGUgdGFiIGRhdGEgKC92MS90YWIvcHJvL21ldGE/aWQ9XHUyMDI2LCBRMS9RMykgd2l0aCBmZXRjaCgpOyBhIGNvcHkgb2YgdGhlXHJcbi8vICAgcmVzcG9uc2UncyBgbHlyaWNzYCBtYXJrdXAgaXMgcGFzc2VkIG9uLiBUaGUgcmVzcG9uc2UgaXRzZWxmIGdvZXMgdG8gVUcgdW50b3VjaGVkLlxyXG5cclxuaW1wb3J0IHsgQlJJREdFX1ZFUlNJT04sIGlzQnJpZGdlQ29ubmVjdCwgdHlwZSBCcmlkZ2VDb21tYW5kLCB0eXBlIEJyaWRnZUV2ZW50LCB0eXBlIENvbnRyb2xBY3Rpb24sIHR5cGUgRW5naW5lSW5mbywgdHlwZSBTY2FuS2luZCwgdHlwZSBTY2FuUG9pbnQsIHR5cGUgU2NvcmVJbmZvLCB0eXBlIFRhYk1ldGEgfSBmcm9tICcuLi9wcm90b2NvbCc7XHJcbmltcG9ydCB7IGxvY2F0ZVh0eiwgdHlwZSBYdHpBcGksIHR5cGUgWHR6TW9kdWxlIH0gZnJvbSAnLi94dHotbG9jYXRlJztcclxuXHJcbnR5cGUgRm4gPSAoLi4uYXJnczogdW5rbm93bltdKSA9PiB1bmtub3duO1xyXG5cclxuY29uc3Qgd2FsbE1zID0gKCk6IG51bWJlciA9PiBwZXJmb3JtYW5jZS50aW1lT3JpZ2luICsgcGVyZm9ybWFuY2Uubm93KCk7XHJcbmNvbnN0IHNsZWVwID0gKG1zOiBudW1iZXIpOiBQcm9taXNlPHZvaWQ+ID0+IG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB3aW5kb3cuc2V0VGltZW91dChyZXNvbHZlLCBtcykpO1xyXG5jb25zdCBudW0gPSAodjogdW5rbm93bik6IG51bWJlciB8IG51bGwgPT4gKHR5cGVvZiB2ID09PSAnbnVtYmVyJyAmJiBOdW1iZXIuaXNGaW5pdGUodikgPyB2IDogbnVsbCk7XHJcblxyXG5jb25zdCBQT0xMX01TID0gMzM7XHJcbmNvbnN0IFBBVVNFRF9QT0xMX0VWRVJZID0gODsgLy8gfjQgSHogd2hpbGUgbm90IHBsYXlpbmdcclxuLy8gTG9vayBmb3IgdGhlIHBsYXllciBvZnRlbiB3aGlsZSB0aGUgcGFnZSBsb2FkczogVUcgbG9hZHMgdGhlIHNjb3JlIHJpZ2h0IGFmdGVyIGNyZWF0aW5nIGl0c1xyXG4vLyBwbGF5ZXIsIGFuZCB0aGUgc2NvcmUgc3VtbWFyeSAob25TY29yZUxvYWRlZCkgaXMgc2VudCBvbmx5IG9uY2UuIENoZWNraW5nIG9uY2UgYSBzZWNvbmQgbWlzc2VkIGl0LlxyXG5jb25zdCBMT0NBVEVfRkFTVF9NUyA9IDUwO1xyXG5jb25zdCBMT0NBVEVfU0xPV19NUyA9IDEwMDA7XHJcbi8qKiBLZWVwIGNoZWNraW5nIGZhc3QgdGhpcyBsb25nIGFmdGVyIHN0YXJ0IGV2ZW4gd2l0aCBubyBwbGF5ZXIgeWV0IChVRyBidWlsZHMgaXQgYWZ0ZXIgcGFnZSBsb2FkKS4gKi9cclxuY29uc3QgTE9DQVRFX0ZBU1RfRk9SX01TID0gMTIwXzAwMDtcclxuY29uc3QgTE9DQVRFX0ZBSUxfQUZURVJfTVMgPSA2MF8wMDA7XHJcbmNvbnN0IFdBVENIRE9HX01TID0gMjAwMDtcclxuY29uc3QgU0NBTl9TVEVQX1RJTUVPVVRfTVMgPSAzMDA7XHJcbmNvbnN0IFNDQU5fTUFYX1NURVBTID0gMjAwMDtcclxuY29uc3QgU0NPUkVfSlNPTl9DQVAgPSAzMDBfMDAwO1xyXG5cclxuY29uc3QgUkVRVUlSRURfTUVUSE9EUyA9IFtcclxuICAnX3dhc21DYWxsU2FmZScsICdwbGF5JywgJ3BhdXNlJywgJ3Jld2luZCcsICdyZXF1ZXN0UGxheWJhY2tTZWNvbmQnLCAnc2V0UGxheVBvc2l0aW9uQnlUaW1lJywgJ3NldFBsYXliYWNrU3BlZWQnLFxyXG4gICdzZXRHZW5lcmFsVm9sdW1lJywgJ21vdmVQbGF5YmFja1Bvc2l0aW9uVG9OZXh0TWVhc3VyZScsXHJcbl07XHJcbmNvbnN0IFJFUVVJUkVEX0NBTExCQUNLUyA9IFtcclxuICAnb25QbGF5YmFja1NlY29uZFJlc3BvbnNlJywgJ29uUGxheWJhY2tQb3NpdGlvbkNoYW5nZWQnLCAnb25QbGF5YmFja1N0YXR1c0NoYW5nZWQnLCAnb25QbGF5SGVhZFBvc2l0aW9uU2V0JyxcclxuICAnb25Mb29wRW5hYmxlZENoYW5nZWQnLCAnb25TY29yZUxvYWRlZCcsICdvbkdlbmVyYWxBdWRpb1N0YXRlQ2hhbmdlZCcsXHJcbl07XHJcbmNvbnN0IEhPT0tFRCA9IFN5bWJvbCgndWdwYUhvb2tlZCcpO1xyXG5jb25zdCBUQUJfTUVUQV9SRSA9IC9cXC92MVxcL3RhYlxcL3Byb1xcL21ldGFcXD8oPzouKiYpP2lkPShcXGQrKS87XHJcblxyXG5leHBvcnQgY2xhc3MgVWdCcmlkZ2Uge1xyXG4gIHByaXZhdGUgcG9ydDogTWVzc2FnZVBvcnQgfCBudWxsID0gbnVsbDtcclxuICBwcml2YXRlIGVuZ2luZTogRW5naW5lSW5mbyA9IHsgc3RhdGU6ICd3YWl0aW5nJywgcmVhc29uOiAnc3RhcnRpbmcnLCB2ZXJzaW9uOiBudWxsLCBtaXNzaW5nOiBbXSB9O1xyXG4gIHByaXZhdGUgYXBpOiBYdHpBcGkgfCBudWxsID0gbnVsbDtcclxuICBwcml2YXRlIG1vZHVsZTogWHR6TW9kdWxlIHwgbnVsbCA9IG51bGw7XHJcbiAgcHJpdmF0ZSBjYW52YXNTaW5jZU1zOiBudW1iZXIgfCBudWxsID0gbnVsbDtcclxuICBwcml2YXRlIHN0YXR1czogbnVtYmVyIHwgbnVsbCA9IG51bGw7XHJcbiAgcHJpdmF0ZSBzcGVlZDogbnVtYmVyIHwgbnVsbCA9IG51bGw7XHJcbiAgLyoqIFRoZSBzcGVlZCBVRydzIG93biBjb250cm9sIGxhc3Qgc2V0IChvdXJzIG1heSBkaWZmZXI6IHRoZSBzb25nIHNwZWVkLCBGMikuICovXHJcbiAgcHJpdmF0ZSB1aVNwZWVkOiBudW1iZXIgfCBudWxsID0gbnVsbDtcclxuICBwcml2YXRlIG93blNwZWVkQ2FsbCA9IGZhbHNlO1xyXG4gIHByaXZhdGUgbG9vcDogYm9vbGVhbiB8IG51bGwgPSBudWxsO1xyXG4gIHByaXZhdGUgc2NvcmU6IFNjb3JlSW5mbyB8IG51bGwgPSBudWxsO1xyXG4gIHByaXZhdGUgbGFzdFNlYzogbnVtYmVyIHwgbnVsbCA9IG51bGw7XHJcbiAgcHJpdmF0ZSBvd25SZXF1ZXN0ID0gZmFsc2U7XHJcbiAgcHJpdmF0ZSBzY2FubmluZyA9IGZhbHNlO1xyXG4gIHByaXZhdGUgcG9zaXRpb25Db3VudCA9IDA7XHJcbiAgcHJpdmF0ZSBsYXN0UG9zaXRpb246IHVua25vd25bXSA9IFtdO1xyXG4gIHByaXZhdGUgcG9sbFRpY2sgPSAwO1xyXG4gIHByaXZhdGUgcmVhZG9ubHkgc3RhcnRlZE1zID0gcGVyZm9ybWFuY2Uubm93KCk7XHJcbiAgcHJpdmF0ZSBseXJpY3M6IEV4dHJhY3Q8QnJpZGdlRXZlbnQsIHsgdDogJ2x5cmljcycgfT4gfCBudWxsID0gbnVsbDtcclxuXHJcbiAgc3RhcnQoKTogdm9pZCB7XHJcbiAgICB0aGlzLmhvb2tGZXRjaCgpO1xyXG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ21lc3NhZ2UnLCAoZSkgPT4ge1xyXG4gICAgICBpZiAoZS5zb3VyY2UgIT09IHdpbmRvdyB8fCAhaXNCcmlkZ2VDb25uZWN0KGUuZGF0YSkgfHwgIWUucG9ydHNbMF0pIHJldHVybjtcclxuICAgICAgdGhpcy5wb3J0Py5jbG9zZSgpO1xyXG4gICAgICB0aGlzLnBvcnQgPSBlLnBvcnRzWzBdO1xyXG4gICAgICB0aGlzLnBvcnQub25tZXNzYWdlID0gKG06IE1lc3NhZ2VFdmVudCkgPT4gdGhpcy5vbkNvbW1hbmQobS5kYXRhIGFzIEJyaWRnZUNvbW1hbmQpO1xyXG4gICAgICB0aGlzLnNlbmQoeyB0OiAnaGVsbG8nLCB2OiBCUklER0VfVkVSU0lPTiB9KTtcclxuICAgICAgdGhpcy5yZXNlbmQoKTtcclxuICAgIH0pO1xyXG4gICAgdGhpcy5sb2NhdGVMb29wKCk7XHJcbiAgICB3aW5kb3cuc2V0SW50ZXJ2YWwoKCkgPT4gdGhpcy5wb2xsKCksIFBPTExfTVMpO1xyXG4gICAgd2luZG93LnNldEludGVydmFsKCgpID0+IHRoaXMud2F0Y2hkb2coKSwgV0FUQ0hET0dfTVMpO1xyXG4gIH1cclxuXHJcbiAgcHJpdmF0ZSBzZW5kKGV2ZW50OiBCcmlkZ2VFdmVudCk6IHZvaWQge1xyXG4gICAgdHJ5IHtcclxuICAgICAgdGhpcy5wb3J0Py5wb3N0TWVzc2FnZShldmVudCk7XHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLyogdGhlIGFkYXB0ZXIgd2VudCBhd2F5IChleHRlbnNpb24gcmVsb2FkZWQpICovXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICBwcml2YXRlIHJlc2VuZCgpOiB2b2lkIHtcclxuICAgIHRoaXMuc2VuZCh7IHQ6ICdlbmdpbmUnLCBpbmZvOiB0aGlzLmVuZ2luZSB9KTtcclxuICAgIGlmICh0aGlzLmx5cmljcykgdGhpcy5zZW5kKHRoaXMubHlyaWNzKTtcclxuICAgIGlmICghdGhpcy5hcGkpIHJldHVybjtcclxuICAgIHRoaXMuc2VuZCh7IHQ6ICd0YWInLCBtZXRhOiByZWFkVGFiTWV0YSgpIH0pO1xyXG4gICAgaWYgKHRoaXMuc2NvcmUpIHRoaXMuc2VuZCh7IHQ6ICdzY29yZScsIHdhbGxNczogd2FsbE1zKCksIHNjb3JlOiB0aGlzLnNjb3JlIH0pO1xyXG4gICAgaWYgKHRoaXMudWlTcGVlZCAhPT0gbnVsbCkgdGhpcy5zZW5kKHsgdDogJ3NwZWVkJywgd2FsbE1zOiB3YWxsTXMoKSwgc3BlZWQ6IHRoaXMudWlTcGVlZCwgb3duOiBmYWxzZSB9KTtcclxuICAgIGlmICh0aGlzLnNwZWVkICE9PSBudWxsICYmIHRoaXMuc3BlZWQgIT09IHRoaXMudWlTcGVlZCkgdGhpcy5zZW5kKHsgdDogJ3NwZWVkJywgd2FsbE1zOiB3YWxsTXMoKSwgc3BlZWQ6IHRoaXMuc3BlZWQsIG93bjogdHJ1ZSB9KTtcclxuICAgIGlmICh0aGlzLmxvb3AgIT09IG51bGwpIHRoaXMuc2VuZCh7IHQ6ICdsb29wJywgd2FsbE1zOiB3YWxsTXMoKSwgZW5hYmxlZDogdGhpcy5sb29wIH0pO1xyXG4gICAgaWYgKHRoaXMuc3RhdHVzICE9PSBudWxsKSB0aGlzLnNlbmQoeyB0OiAnc3RhdHVzJywgd2FsbE1zOiB3YWxsTXMoKSwgc3RhdHVzOiB0aGlzLnN0YXR1cyB9KTtcclxuICAgIHRoaXMucmVxdWVzdFNlY29uZCgpO1xyXG4gIH1cclxuXHJcbiAgLyoqIENvcGllcyB0aGUgbHlyaWNzIG91dCBvZiBVRydzIHRhYi1kYXRhIHJlc3BvbnNlIChydW5zIGF0IGRvY3VtZW50X3N0YXJ0LCBiZWZvcmUgVUcncyBmZXRjaCkuICovXHJcbiAgcHJpdmF0ZSBob29rRmV0Y2goKTogdm9pZCB7XHJcbiAgICBjb25zdCBvcmlnaW5hbCA9IHdpbmRvdy5mZXRjaDtcclxuICAgIGlmICh0eXBlb2Ygb3JpZ2luYWwgIT09ICdmdW5jdGlvbicpIHJldHVybjtcclxuICAgIGNvbnN0IGJyaWRnZSA9IHRoaXM7XHJcbiAgICB3aW5kb3cuZmV0Y2ggPSBmdW5jdGlvbiB1Z3BhRmV0Y2godGhpczogdW5rbm93biwgLi4uYXJnczogUGFyYW1ldGVyczx0eXBlb2YgZmV0Y2g+KTogUHJvbWlzZTxSZXNwb25zZT4ge1xyXG4gICAgICBjb25zdCByZXN1bHQgPSBvcmlnaW5hbC5hcHBseSh0aGlzLCBhcmdzKTtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjb25zdCBpbnB1dCA9IGFyZ3NbMF07XHJcbiAgICAgICAgY29uc3QgdXJsID0gdHlwZW9mIGlucHV0ID09PSAnc3RyaW5nJyA/IGlucHV0IDogaW5wdXQgaW5zdGFuY2VvZiBVUkwgPyBpbnB1dC5ocmVmIDogaW5wdXQgaW5zdGFuY2VvZiBSZXF1ZXN0ID8gaW5wdXQudXJsIDogJyc7XHJcbiAgICAgICAgY29uc3QgbSA9IFRBQl9NRVRBX1JFLmV4ZWModXJsKTtcclxuICAgICAgICBpZiAobSkge1xyXG4gICAgICAgICAgcmVzdWx0XHJcbiAgICAgICAgICAgIC50aGVuKChyZXMpID0+IChyZXMub2sgPyByZXMuY2xvbmUoKS5qc29uKCkgOiBudWxsKSlcclxuICAgICAgICAgICAgLnRoZW4oKGJvZHk6IHVua25vd24pID0+IHtcclxuICAgICAgICAgICAgICBjb25zdCBtYXJrdXAgPSAoYm9keSBhcyB7IGx5cmljcz86IHVua25vd24gfSB8IG51bGwpPy5seXJpY3M7XHJcbiAgICAgICAgICAgICAgYnJpZGdlLmx5cmljcyA9IHsgdDogJ2x5cmljcycsIHRhYklkOiBtWzFdISwgbWFya3VwOiB0eXBlb2YgbWFya3VwID09PSAnc3RyaW5nJyAmJiBtYXJrdXAudHJpbSgpID8gbWFya3VwIDogbnVsbCB9O1xyXG4gICAgICAgICAgICAgIGJyaWRnZS5zZW5kKGJyaWRnZS5seXJpY3MpO1xyXG4gICAgICAgICAgICB9KVxyXG4gICAgICAgICAgICAuY2F0Y2goKCkgPT4gdW5kZWZpbmVkKTtcclxuICAgICAgICB9XHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8qIG5ldmVyIGdldCBpbiBVRydzIHdheSAqL1xyXG4gICAgICB9XHJcbiAgICAgIHJldHVybiByZXN1bHQ7XHJcbiAgICB9IGFzIHR5cGVvZiBmZXRjaDtcclxuICB9XHJcblxyXG4gIHByaXZhdGUgc2V0RW5naW5lKHN0YXRlOiBFbmdpbmVJbmZvWydzdGF0ZSddLCByZWFzb246IHN0cmluZyk6IHZvaWQge1xyXG4gICAgaWYgKHRoaXMuZW5naW5lLnN0YXRlID09PSBzdGF0ZSAmJiB0aGlzLmVuZ2luZS5yZWFzb24gPT09IHJlYXNvbikgcmV0dXJuO1xyXG4gICAgdGhpcy5lbmdpbmUgPSB7IC4uLnRoaXMuZW5naW5lLCBzdGF0ZSwgcmVhc29uIH07XHJcbiAgICB0aGlzLnNlbmQoeyB0OiAnZW5naW5lJywgaW5mbzogdGhpcy5lbmdpbmUgfSk7XHJcbiAgfVxyXG5cclxuICAvLyAtLS0gRmluZGluZyB0aGUgZW5naW5lXHJcbiAgcHJpdmF0ZSBsb2NhdGVMb29wKCk6IHZvaWQge1xyXG4gICAgaWYgKHRoaXMuYXBpKSByZXR1cm47XHJcbiAgICBpZiAoIWRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCd4dHpfY2FudmFzJykpIHtcclxuICAgICAgdGhpcy5jYW52YXNTaW5jZU1zID0gbnVsbDtcclxuICAgICAgdGhpcy5zZXRFbmdpbmUoJ3dhaXRpbmcnLCBcIm5vIFVHIHBsYXllciBvbiB0aGlzIHBhZ2UgKHlldClcIik7XHJcbiAgICAgIGNvbnN0IGVhcmx5ID0gcGVyZm9ybWFuY2Uubm93KCkgLSB0aGlzLnN0YXJ0ZWRNcyA8IExPQ0FURV9GQVNUX0ZPUl9NUztcclxuICAgICAgd2luZG93LnNldFRpbWVvdXQoKCkgPT4gdGhpcy5sb2NhdGVMb29wKCksIGVhcmx5ID8gTE9DQVRFX0ZBU1RfTVMgOiBMT0NBVEVfU0xPV19NUyk7XHJcbiAgICAgIHJldHVybjtcclxuICAgIH1cclxuICAgIHRoaXMuY2FudmFzU2luY2VNcyA/Pz0gd2FsbE1zKCk7XHJcbiAgICBjb25zdCByID0gbG9jYXRlWHR6KHdpbmRvdyk7XHJcbiAgICBpZiAoci5vaykge1xyXG4gICAgICB0aGlzLmF0dGFjaChyLmFwaSwgci5tb2R1bGUpO1xyXG4gICAgICByZXR1cm47XHJcbiAgICB9XHJcbiAgICBjb25zdCBmYWlsZWQgPSB3YWxsTXMoKSAtIHRoaXMuY2FudmFzU2luY2VNcyA+IExPQ0FURV9GQUlMX0FGVEVSX01TO1xyXG4gICAgdGhpcy5zZXRFbmdpbmUoZmFpbGVkID8gJ2ZhaWxlZCcgOiAnd2FpdGluZycsIHIucmVhc29uKTtcclxuICAgIHdpbmRvdy5zZXRUaW1lb3V0KCgpID0+IHRoaXMubG9jYXRlTG9vcCgpLCBmYWlsZWQgPyBMT0NBVEVfU0xPV19NUyA6IExPQ0FURV9GQVNUX01TKTtcclxuICB9XHJcblxyXG4gIC8qKiBVRyBtYXkgcmVwbGFjZSB0aGUgZW5naW5lIG9iamVjdHMgKGUuZy4gYSBuZXcgdGFiIHdpdGhvdXQgYSBwYWdlIHJlbG9hZCk6IHJlLWF0dGFjaC4gKi9cclxuICBwcml2YXRlIHdhdGNoZG9nKCk6IHZvaWQge1xyXG4gICAgaWYgKCF0aGlzLmFwaSkgcmV0dXJuO1xyXG4gICAgY29uc3QgciA9IGxvY2F0ZVh0eih3aW5kb3cpO1xyXG4gICAgaWYgKCFyLm9rKSByZXR1cm47XHJcbiAgICBjb25zdCBjYWxsYmFjayA9IHIubW9kdWxlLm9uUGxheWJhY2tTZWNvbmRSZXNwb25zZSBhcyB7IFtIT09LRURdPzogYm9vbGVhbiB9IHwgdW5kZWZpbmVkO1xyXG4gICAgaWYgKHIuYXBpICE9PSB0aGlzLmFwaSB8fCByLm1vZHVsZSAhPT0gdGhpcy5tb2R1bGUgfHwgIWNhbGxiYWNrPy5bSE9PS0VEXSkgdGhpcy5hdHRhY2goci5hcGksIHIubW9kdWxlKTtcclxuICB9XHJcblxyXG4gIHByaXZhdGUgYXR0YWNoKGFwaTogWHR6QXBpLCBtb2R1bGU6IFh0ek1vZHVsZSk6IHZvaWQge1xyXG4gICAgdGhpcy5hcGkgPSBhcGk7XHJcbiAgICB0aGlzLm1vZHVsZSA9IG1vZHVsZTtcclxuICAgIGNvbnN0IG1pc3NpbmcgPSBbXHJcbiAgICAgIC4uLlJFUVVJUkVEX01FVEhPRFMuZmlsdGVyKChtKSA9PiB0eXBlb2YgYXBpW21dICE9PSAnZnVuY3Rpb24nKS5tYXAoKG0pID0+IGBhcGkuJHttfWApLFxyXG4gICAgICAuLi5SRVFVSVJFRF9DQUxMQkFDS1MuZmlsdGVyKChjKSA9PiB0eXBlb2YgbW9kdWxlW2NdICE9PSAnZnVuY3Rpb24nKS5tYXAoKGMpID0+IGBNb2R1bGUuJHtjfWApLFxyXG4gICAgXTtcclxuICAgIHRoaXMuaG9va0NhbGxzKGFwaSk7XHJcbiAgICB0aGlzLmhvb2tDYWxsYmFja3MobW9kdWxlKTtcclxuICAgIHRoaXMuZW5naW5lID0geyBzdGF0ZTogJ2ZvdW5kJywgcmVhc29uOiAnJywgdmVyc2lvbjogdHlwZW9mIGFwaS52ZXJzaW9uID09PSAnc3RyaW5nJyA/IGFwaS52ZXJzaW9uIDogbnVsbCwgbWlzc2luZyB9O1xyXG4gICAgdGhpcy5yZXNlbmQoKTtcclxuICB9XHJcblxyXG4gIC8vIC0tLSBIb29rcyAodGhleSBuZXZlciB0aHJvdyBpbnRvIFVHIGFuZCBhbHdheXMgY2FsbCB0aGUgb3JpZ2luYWwpXHJcbiAgcHJpdmF0ZSBob29rQ2FsbHMoYXBpOiBYdHpBcGkpOiB2b2lkIHtcclxuICAgIGNvbnN0IG9yaWdpbmFsID0gYXBpLl93YXNtQ2FsbFNhZmUgYXMgKEZuICYgeyBbSE9PS0VEXT86IGJvb2xlYW4gfSkgfCB1bmRlZmluZWQ7XHJcbiAgICBpZiAodHlwZW9mIG9yaWdpbmFsICE9PSAnZnVuY3Rpb24nIHx8IG9yaWdpbmFsW0hPT0tFRF0pIHJldHVybjtcclxuICAgIGNvbnN0IHNlbGYgPSB0aGlzO1xyXG4gICAgY29uc3Qgd3JhcHBlZCA9IGZ1bmN0aW9uICh0aGlzOiB1bmtub3duLCBuYW1lOiBzdHJpbmcsIC4uLnJlc3Q6IHVua25vd25bXSk6IHVua25vd24ge1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHNlbGYub25DYWxsKG5hbWUsIHJlc3RbMl0pO1xyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvKiBpZ25vcmUgKi9cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gb3JpZ2luYWwuY2FsbCh0aGlzLCBuYW1lLCAuLi5yZXN0KTtcclxuICAgIH07XHJcbiAgICAod3JhcHBlZCBhcyB7IFtIT09LRURdPzogYm9vbGVhbiB9KVtIT09LRURdID0gdHJ1ZTtcclxuICAgIGFwaS5fd2FzbUNhbGxTYWZlID0gd3JhcHBlZDtcclxuICB9XHJcblxyXG4gIHByaXZhdGUgb25DYWxsKG5hbWU6IHN0cmluZywgYXJnczogdW5rbm93bik6IHZvaWQge1xyXG4gICAgY29uc3QgZmlyc3QgPSBBcnJheS5pc0FycmF5KGFyZ3MpID8gbnVtKGFyZ3NbMF0pIDogbnVsbDtcclxuICAgIGlmIChuYW1lID09PSAnU2V0UGxheWJhY2tTcGVlZCcgJiYgZmlyc3QgIT09IG51bGwpIHtcclxuICAgICAgdGhpcy5zcGVlZCA9IGZpcnN0O1xyXG4gICAgICBpZiAoIXRoaXMub3duU3BlZWRDYWxsKSB0aGlzLnVpU3BlZWQgPSBmaXJzdDtcclxuICAgICAgdGhpcy5zZW5kKHsgdDogJ3NwZWVkJywgd2FsbE1zOiB3YWxsTXMoKSwgc3BlZWQ6IGZpcnN0LCBvd246IHRoaXMub3duU3BlZWRDYWxsIH0pO1xyXG4gICAgfSBlbHNlIGlmIChuYW1lID09PSAnU2V0UGxheVBvc2l0aW9uQnlUaW1lJyAmJiBmaXJzdCAhPT0gbnVsbCAmJiAhdGhpcy5zY2FubmluZykge1xyXG4gICAgICB0aGlzLnNlbmQoeyB0OiAnanVtcCcsIHdhbGxNczogd2FsbE1zKCksIHNlYzogZmlyc3QsIGNhdXNlOiAnc2VlaycgfSk7XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICBwcml2YXRlIGhvb2tDYWxsYmFja3MobW9kdWxlOiBYdHpNb2R1bGUpOiB2b2lkIHtcclxuICAgIGNvbnN0IGhhbmRsZXJzOiBSZWNvcmQ8c3RyaW5nLCAoYXJnczogdW5rbm93bltdKSA9PiBib29sZWFuIHwgdm9pZD4gPSB7XHJcbiAgICAgIC8vIFJldHVybmluZyB0cnVlIHN3YWxsb3dzIHRoZSBjYWxsIChvbmx5IGZvciBhbnN3ZXJzIHRvIG91ciBvd24gY2xvY2sgcmVxdWVzdHMpLlxyXG4gICAgICBvblBsYXliYWNrU2Vjb25kUmVzcG9uc2U6IChhKSA9PiB7XHJcbiAgICAgICAgY29uc3Qgc2VjID0gbnVtKGFbMF0pO1xyXG4gICAgICAgIGlmIChzZWMgIT09IG51bGwpIHtcclxuICAgICAgICAgIHRoaXMubGFzdFNlYyA9IHNlYztcclxuICAgICAgICAgIGlmICghdGhpcy5zY2FubmluZykgdGhpcy5zZW5kKHsgdDogJ3NhbXBsZScsIHdhbGxNczogd2FsbE1zKCksIHNlYywgc3JjOiAncG9sbCcgfSk7XHJcbiAgICAgICAgfVxyXG4gICAgICAgIHJldHVybiB0aGlzLm93blJlcXVlc3Q7XHJcbiAgICAgIH0sXHJcbiAgICAgIG9uUGxheWJhY2tQb3NpdGlvbkNoYW5nZWQ6IChhKSA9PiB7XHJcbiAgICAgICAgdGhpcy5wb3NpdGlvbkNvdW50Kys7XHJcbiAgICAgICAgdGhpcy5sYXN0UG9zaXRpb24gPSBhO1xyXG4gICAgICAgIGNvbnN0IHNlYyA9IG51bShhWzBdKTtcclxuICAgICAgICBpZiAoc2VjICE9PSBudWxsICYmICF0aGlzLnNjYW5uaW5nKSB0aGlzLnNlbmQoeyB0OiAnc2FtcGxlJywgd2FsbE1zOiB3YWxsTXMoKSwgc2VjLCBzcmM6ICdub3RlJyB9KTtcclxuICAgICAgfSxcclxuICAgICAgb25QbGF5YmFja1N0YXR1c0NoYW5nZWQ6IChhKSA9PiB7XHJcbiAgICAgICAgY29uc3Qgc3RhdHVzID0gbnVtKGFbMF0pO1xyXG4gICAgICAgIGlmIChzdGF0dXMgPT09IG51bGwpIHJldHVybjtcclxuICAgICAgICB0aGlzLnN0YXR1cyA9IHN0YXR1cztcclxuICAgICAgICB0aGlzLnNlbmQoeyB0OiAnc3RhdHVzJywgd2FsbE1zOiB3YWxsTXMoKSwgc3RhdHVzIH0pO1xyXG4gICAgICB9LFxyXG4gICAgICBvblBsYXlIZWFkUG9zaXRpb25TZXQ6IChhKSA9PiB7XHJcbiAgICAgICAgY29uc3Qgc2VjID0gbnVtKGFbMV0pO1xyXG4gICAgICAgIGlmIChzZWMgIT09IG51bGwgJiYgIXRoaXMuc2Nhbm5pbmcpIHRoaXMuc2VuZCh7IHQ6ICdqdW1wJywgd2FsbE1zOiB3YWxsTXMoKSwgc2VjLCBjYXVzZTogJ3BsYXloZWFkJyB9KTtcclxuICAgICAgfSxcclxuICAgICAgb25Mb29wRW5hYmxlZENoYW5nZWQ6IChhKSA9PiB7XHJcbiAgICAgICAgdGhpcy5sb29wID0gQm9vbGVhbihhWzBdKTtcclxuICAgICAgICB0aGlzLnNlbmQoeyB0OiAnbG9vcCcsIHdhbGxNczogd2FsbE1zKCksIGVuYWJsZWQ6IHRoaXMubG9vcCB9KTtcclxuICAgICAgfSxcclxuICAgICAgb25TY29yZUxvYWRlZDogKGEpID0+IHtcclxuICAgICAgICB0aGlzLnNjb3JlID0gc3VtbWFyaXplU2NvcmUoYVsxXSk7XHJcbiAgICAgICAgdGhpcy5zZW5kKHsgdDogJ3Njb3JlJywgd2FsbE1zOiB3YWxsTXMoKSwgc2NvcmU6IHRoaXMuc2NvcmUgfSk7XHJcbiAgICAgIH0sXHJcbiAgICAgIG9uR2VuZXJhbEF1ZGlvU3RhdGVDaGFuZ2VkOiAoYSkgPT4ge1xyXG4gICAgICAgIGNvbnN0IHZvbHVtZSA9IG51bShhWzBdKTtcclxuICAgICAgICBpZiAodm9sdW1lICE9PSBudWxsKSB0aGlzLnNlbmQoeyB0OiAndm9sdW1lJywgdm9sdW1lLCBtdXRlZDogQm9vbGVhbihhWzJdKSB9KTtcclxuICAgICAgfSxcclxuICAgIH07XHJcbiAgICBmb3IgKGNvbnN0IFtrZXksIGhhbmRsZV0gb2YgT2JqZWN0LmVudHJpZXMoaGFuZGxlcnMpKSB7XHJcbiAgICAgIGNvbnN0IG9yaWdpbmFsID0gbW9kdWxlW2tleV0gYXMgKEZuICYgeyBbSE9PS0VEXT86IGJvb2xlYW4gfSkgfCB1bmRlZmluZWQ7XHJcbiAgICAgIGlmICh0eXBlb2Ygb3JpZ2luYWwgIT09ICdmdW5jdGlvbicgfHwgb3JpZ2luYWxbSE9PS0VEXSkgY29udGludWU7XHJcbiAgICAgIGNvbnN0IHdyYXBwZWQgPSBmdW5jdGlvbiAodGhpczogdW5rbm93biwgLi4uYXJnczogdW5rbm93bltdKTogdW5rbm93biB7XHJcbiAgICAgICAgbGV0IHN3YWxsb3c6IGJvb2xlYW4gfCB2b2lkID0gZmFsc2U7XHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHN3YWxsb3cgPSBoYW5kbGUoYXJncyk7XHJcbiAgICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgICAvKiBpZ25vcmUgKi9cclxuICAgICAgICB9XHJcbiAgICAgICAgcmV0dXJuIHN3YWxsb3cgPyB1bmRlZmluZWQgOiBvcmlnaW5hbC5hcHBseSh0aGlzLCBhcmdzKTtcclxuICAgICAgfTtcclxuICAgICAgKHdyYXBwZWQgYXMgeyBbSE9PS0VEXT86IGJvb2xlYW4gfSlbSE9PS0VEXSA9IHRydWU7XHJcbiAgICAgIG1vZHVsZVtrZXldID0gd3JhcHBlZDtcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8vIC0tLSBDbG9ja1xyXG4gIHByaXZhdGUgcmVxdWVzdFNlY29uZCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IHJlcXVlc3QgPSB0aGlzLmFwaT8ucmVxdWVzdFBsYXliYWNrU2Vjb25kO1xyXG4gICAgaWYgKHR5cGVvZiByZXF1ZXN0ICE9PSAnZnVuY3Rpb24nKSByZXR1cm47XHJcbiAgICB0aGlzLm93blJlcXVlc3QgPSB0cnVlO1xyXG4gICAgdHJ5IHtcclxuICAgICAgKHJlcXVlc3QgYXMgRm4pLmNhbGwodGhpcy5hcGkpO1xyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8qIGVuZ2luZSBub3QgcmVhZHkgKi9cclxuICAgIH0gZmluYWxseSB7XHJcbiAgICAgIHRoaXMub3duUmVxdWVzdCA9IGZhbHNlO1xyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcHJpdmF0ZSBwb2xsKCk6IHZvaWQge1xyXG4gICAgaWYgKCF0aGlzLmFwaSB8fCB0aGlzLnNjYW5uaW5nKSByZXR1cm47XHJcbiAgICB0aGlzLnBvbGxUaWNrKys7XHJcbiAgICBpZiAodGhpcy5zdGF0dXMgIT09IDAgJiYgdGhpcy5wb2xsVGljayAlIFBBVVNFRF9QT0xMX0VWRVJZICE9PSAwKSByZXR1cm47XHJcbiAgICB0aGlzLnJlcXVlc3RTZWNvbmQoKTtcclxuICB9XHJcblxyXG4gIC8vIC0tLSBDb21tYW5kc1xyXG4gIHByaXZhdGUgb25Db21tYW5kKGNtZDogQnJpZGdlQ29tbWFuZCk6IHZvaWQge1xyXG4gICAgaWYgKGNtZC50ID09PSAncmVzZW5kJykgdGhpcy5yZXNlbmQoKTtcclxuICAgIGVsc2UgaWYgKGNtZC50ID09PSAnc2NhbicpIHZvaWQgdGhpcy5zY2FuKGNtZC5raW5kKTtcclxuICAgIGVsc2UgaWYgKGNtZC50ID09PSAnY29udHJvbCcpIHRoaXMuY29udHJvbChjbWQuaWQsIGNtZC5hY3Rpb24sIGNtZC52YWx1ZSk7XHJcbiAgfVxyXG5cclxuICBwcml2YXRlIGNvbnRyb2woaWQ6IG51bWJlciwgYWN0aW9uOiBDb250cm9sQWN0aW9uLCB2YWx1ZT86IG51bWJlcik6IHZvaWQge1xyXG4gICAgY29uc3QgYXBpID0gdGhpcy5hcGk7XHJcbiAgICBjb25zdCByZXBseSA9IChvazogYm9vbGVhbiwgZGV0YWlsOiBzdHJpbmcpOiB2b2lkID0+IHRoaXMuc2VuZCh7IHQ6ICdjb250cm9sJywgaWQsIGFjdGlvbiwgb2ssIGRldGFpbCB9KTtcclxuICAgIGlmICghYXBpKSByZXR1cm4gcmVwbHkoZmFsc2UsIFwiVUcncyBwbGF5ZXIgaXNuJ3QgY29ubmVjdGVkLlwiKTtcclxuICAgIGNvbnN0IG1ldGhvZCA9IHsgcGxheTogJ3BsYXknLCBwYXVzZTogJ3BhdXNlJywgc2VlazogJ3NldFBsYXlQb3NpdGlvbkJ5VGltZScsIHNwZWVkOiAnc2V0UGxheWJhY2tTcGVlZCcsIHZvbHVtZTogJ3NldEdlbmVyYWxWb2x1bWUnIH1bYWN0aW9uXTtcclxuICAgIGNvbnN0IGZuID0gYXBpW21ldGhvZF07XHJcbiAgICBpZiAodHlwZW9mIGZuICE9PSAnZnVuY3Rpb24nKSByZXR1cm4gcmVwbHkoZmFsc2UsIGBhcGkuJHttZXRob2R9IGlzIG1pc3NpbmcuYCk7XHJcbiAgICBjb25zdCBhcmdzID0gYWN0aW9uID09PSAncGxheScgPyBbZmFsc2VdIDogYWN0aW9uID09PSAncGF1c2UnID8gW10gOiBbdmFsdWVdO1xyXG4gICAgaWYgKGFjdGlvbiAhPT0gJ3BsYXknICYmIGFjdGlvbiAhPT0gJ3BhdXNlJyAmJiBudW0odmFsdWUpID09PSBudWxsKSByZXR1cm4gcmVwbHkoZmFsc2UsICdObyB2YWx1ZSBnaXZlbi4nKTtcclxuICAgIHRyeSB7XHJcbiAgICAgIHRoaXMub3duU3BlZWRDYWxsID0gYWN0aW9uID09PSAnc3BlZWQnO1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIChmbiBhcyBGbikuYXBwbHkoYXBpLCBhcmdzKTtcclxuICAgICAgfSBmaW5hbGx5IHtcclxuICAgICAgICB0aGlzLm93blNwZWVkQ2FsbCA9IGZhbHNlO1xyXG4gICAgICB9XHJcbiAgICAgIHJlcGx5KHRydWUsIGBhcGkuJHttZXRob2R9KCR7YXJncy5tYXAoU3RyaW5nKS5qb2luKCcsICcpfSkgY2FsbGVkLmApO1xyXG4gICAgfSBjYXRjaCAoZXJyKSB7XHJcbiAgICAgIHJlcGx5KGZhbHNlLCBgYXBpLiR7bWV0aG9kfSB0aHJldzogJHtTdHJpbmcoZXJyKX1gKTtcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKiBTdGVwcyB0aGUgZW5naW5lIGJhciBieSBiYXIgZnJvbSB0aGUgc29uZyBzdGFydCwgdGhlbiByZXN0b3JlcyB0aGUgcG9zaXRpb24uICovXHJcbiAgcHJpdmF0ZSBhc3luYyBzY2FuKGtpbmQ6IFNjYW5LaW5kKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBjb25zdCBhcGkgPSB0aGlzLmFwaTtcclxuICAgIGNvbnN0IGZhaWwgPSAoZGV0YWlsOiBzdHJpbmcpOiB2b2lkID0+IHRoaXMuc2VuZCh7IHQ6ICdzY2FuJywga2luZCwgc3RhdGU6ICdmYWlsZWQnLCBzdGVwczogMCwgZGV0YWlsIH0pO1xyXG4gICAgaWYgKCFhcGkpIHJldHVybiBmYWlsKFwiVUcncyBwbGF5ZXIgaXNuJ3QgY29ubmVjdGVkLlwiKTtcclxuICAgIGlmICh0aGlzLnNjYW5uaW5nKSByZXR1cm4gZmFpbCgnQSBzY2FuIGlzIGFscmVhZHkgcnVubmluZy4nKTtcclxuICAgIGlmICh0aGlzLnN0YXR1cyA9PT0gMCkgcmV0dXJuIGZhaWwoXCJQYXVzZSBVRydzIHBsYXllciBmaXJzdC5cIik7XHJcbiAgICBpZiAodGhpcy5sb29wID09PSB0cnVlKSByZXR1cm4gZmFpbChcIlR1cm4gb2ZmIFVHJ3MgbG9vcCBmaXJzdDogaXQgbGltaXRzIHRoZSBzY2FuIHRvIHRoZSBsb29wLlwiKTtcclxuICAgIGNvbnN0IHN0ZXBNZXRob2QgPSAnbW92ZVBsYXliYWNrUG9zaXRpb25Ub05leHRNZWFzdXJlJztcclxuICAgIGZvciAoY29uc3QgbSBvZiBbJ3Jld2luZCcsIHN0ZXBNZXRob2QsICdzZXRQbGF5UG9zaXRpb25CeVRpbWUnXSkge1xyXG4gICAgICBpZiAodHlwZW9mIGFwaVttXSAhPT0gJ2Z1bmN0aW9uJykgcmV0dXJuIGZhaWwoYGFwaS4ke219IGlzIG1pc3NpbmcuYCk7XHJcbiAgICB9XHJcbiAgICB0aGlzLnJlcXVlc3RTZWNvbmQoKTtcclxuICAgIGNvbnN0IHN0YXJ0U2VjID0gdGhpcy5sYXN0U2VjO1xyXG4gICAgdGhpcy5zY2FubmluZyA9IHRydWU7XHJcbiAgICBjb25zdCBwb2ludHM6IFNjYW5Qb2ludFtdID0gW107XHJcbiAgICAvLyBPbmUgZW5naW5lIGFjdGlvbiwgdGhlbiB3YWl0IGZvciBpdHMgcG9zaXRpb24gZXZlbnQgKHRoZXkgYXJyaXZlIG9uIHRoZSBuZXh0IGZyYW1lLCB+MTYgbXMpLlxyXG4gICAgY29uc3Qgc3RlcCA9IGFzeW5jIChtZXRob2Q6IHN0cmluZyk6IFByb21pc2U8Ym9vbGVhbj4gPT4ge1xyXG4gICAgICBjb25zdCBiZWZvcmUgPSB0aGlzLnBvc2l0aW9uQ291bnQ7XHJcbiAgICAgIGNvbnN0IHQwID0gd2FsbE1zKCk7XHJcbiAgICAgIChhcGlbbWV0aG9kXSBhcyBGbikuY2FsbChhcGkpO1xyXG4gICAgICB3aGlsZSAodGhpcy5wb3NpdGlvbkNvdW50ID09PSBiZWZvcmUgJiYgd2FsbE1zKCkgLSB0MCA8IFNDQU5fU1RFUF9USU1FT1VUX01TKSBhd2FpdCBzbGVlcCg0KTtcclxuICAgICAgaWYgKHRoaXMucG9zaXRpb25Db3VudCA9PT0gYmVmb3JlKSByZXR1cm4gZmFsc2U7XHJcbiAgICAgIGNvbnN0IHNlYyA9IG51bSh0aGlzLmxhc3RQb3NpdGlvblswXSk7XHJcbiAgICAgIGNvbnN0IHByZXYgPSBwb2ludHNbcG9pbnRzLmxlbmd0aCAtIDFdO1xyXG4gICAgICBpZiAoc2VjID09PSBudWxsIHx8IChwcmV2ICYmIE1hdGguYWJzKHNlYyAtIHByZXYuc2VjKSA8IDFlLTYpKSByZXR1cm4gZmFsc2U7XHJcbiAgICAgIHBvaW50cy5wdXNoKHsgc2VjLCBtZWFzdXJlSW5kZXg6IG51bSh0aGlzLmxhc3RQb3NpdGlvblszXSkgfSk7XHJcbiAgICAgIHJldHVybiB0cnVlO1xyXG4gICAgfTtcclxuICAgIHRyeSB7XHJcbiAgICAgIGF3YWl0IHN0ZXAoJ3Jld2luZCcpO1xyXG4gICAgICBpZiAocG9pbnRzLmxlbmd0aCA9PT0gMCkge1xyXG4gICAgICAgIC8vIFJld2luZCBmaXJlZCBubyBwb3NpdGlvbiBldmVudCAoUGhhc2UgMiB0ZXN0KTogcmVhZCB3aGVyZSBpdCB3ZW50LlxyXG4gICAgICAgIHRoaXMucmVxdWVzdFNlY29uZCgpO1xyXG4gICAgICAgIGlmICh0aGlzLmxhc3RTZWMgIT09IG51bGwpIHBvaW50cy5wdXNoKHsgc2VjOiB0aGlzLmxhc3RTZWMsIG1lYXN1cmVJbmRleDogbnVsbCB9KTtcclxuICAgICAgfVxyXG4gICAgICBsZXQgbWlzc2VzID0gMDtcclxuICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBTQ0FOX01BWF9TVEVQUyAmJiBtaXNzZXMgPCAzOyBpKyspIHtcclxuICAgICAgICBtaXNzZXMgPSAoYXdhaXQgc3RlcChzdGVwTWV0aG9kKSkgPyAwIDogbWlzc2VzICsgMTtcclxuICAgICAgICBpZiAoaSAlIDIwID09PSAwKSB0aGlzLnNlbmQoeyB0OiAnc2NhbicsIGtpbmQsIHN0YXRlOiAncnVubmluZycsIHN0ZXBzOiBwb2ludHMubGVuZ3RoLCBkZXRhaWw6ICcnIH0pO1xyXG4gICAgICB9XHJcbiAgICAgIGlmIChzdGFydFNlYyAhPT0gbnVsbCkgKGFwaS5zZXRQbGF5UG9zaXRpb25CeVRpbWUgYXMgRm4pLmNhbGwoYXBpLCBzdGFydFNlYyk7XHJcbiAgICAgIHRoaXMuc2VuZCh7IHQ6ICdzY2FuJywga2luZCwgc3RhdGU6ICdkb25lJywgc3RlcHM6IHBvaW50cy5sZW5ndGgsIGRldGFpbDogYCR7cG9pbnRzLmxlbmd0aH0gJHtraW5kfXNgLCBwb2ludHMgfSk7XHJcbiAgICB9IGNhdGNoIChlcnIpIHtcclxuICAgICAgdGhpcy5zZW5kKHsgdDogJ3NjYW4nLCBraW5kLCBzdGF0ZTogJ2ZhaWxlZCcsIHN0ZXBzOiBwb2ludHMubGVuZ3RoLCBkZXRhaWw6IGBTY2FuIGZhaWxlZDogJHtTdHJpbmcoZXJyKX1gIH0pO1xyXG4gICAgfSBmaW5hbGx5IHtcclxuICAgICAgdGhpcy5zY2FubmluZyA9IGZhbHNlO1xyXG4gICAgICB0aGlzLnJlcXVlc3RTZWNvbmQoKTtcclxuICAgIH1cclxuICB9XHJcbn1cclxuXHJcbmZ1bmN0aW9uIHJlYWRUYWJNZXRhKCk6IFRhYk1ldGEge1xyXG4gIGNvbnN0IGVtcHR5OiBUYWJNZXRhID0geyBpZDogbnVsbCwgdGl0bGU6IG51bGwsIGFydGlzdDogbnVsbCwgdHlwZTogbnVsbCwgdWdWaWRlbzogbnVsbCB9O1xyXG4gIHRyeSB7XHJcbiAgICBjb25zdCBkYXRhID0gKHdpbmRvdyBhcyB1bmtub3duIGFzIHsgVUdBUFA/OiB7IHN0b3JlPzogeyBwYWdlPzogeyBkYXRhPzogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfSB9IH0gfSkuVUdBUFA/LnN0b3JlPy5wYWdlPy5kYXRhO1xyXG4gICAgY29uc3QgdGFiID0gZGF0YT8udGFiIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgdW5kZWZpbmVkO1xyXG4gICAgY29uc3QgdmlkZW8gPSAoZGF0YT8udGFiX3ZpZXcgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCB1bmRlZmluZWQpPy50YWJWaWRlb1N5bmMgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsIHwgdW5kZWZpbmVkO1xyXG4gICAgY29uc3Qgc3RyID0gKHY6IHVua25vd24pOiBzdHJpbmcgfCBudWxsID0+ICh0eXBlb2YgdiA9PT0gJ3N0cmluZycgfHwgdHlwZW9mIHYgPT09ICdudW1iZXInID8gU3RyaW5nKHYpIDogbnVsbCk7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBpZDogc3RyKHRhYj8uaWQpLFxyXG4gICAgICB0aXRsZTogc3RyKHRhYj8uc29uZ19uYW1lKSxcclxuICAgICAgYXJ0aXN0OiBzdHIodGFiPy5hcnRpc3RfbmFtZSksXHJcbiAgICAgIHR5cGU6IHN0cih0YWI/LnR5cGUpLFxyXG4gICAgICB1Z1ZpZGVvOiB2aWRlbyAmJiB0eXBlb2YgdmlkZW8ueW91VHViZVZpZGVvSWQgPT09ICdzdHJpbmcnID8geyB5b3VUdWJlVmlkZW9JZDogdmlkZW8ueW91VHViZVZpZGVvSWQsIHZpZGVvUG9pbnRzVXJsOiBzdHIodmlkZW8udmlkZW9Qb2ludHNVcmwpID8/ICcnIH0gOiBudWxsLFxyXG4gICAgfTtcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBlbXB0eTtcclxuICB9XHJcbn1cclxuXHJcbmZ1bmN0aW9uIHN1bW1hcml6ZVNjb3JlKHJhdzogdW5rbm93bik6IFNjb3JlSW5mbyB7XHJcbiAgY29uc3QganNvbiA9IHR5cGVvZiByYXcgPT09ICdzdHJpbmcnID8gcmF3IDogJyc7XHJcbiAgbGV0IHBhcnNlZDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gPSB7fTtcclxuICB0cnkge1xyXG4gICAgcGFyc2VkID0gSlNPTi5wYXJzZShqc29uKSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPjtcclxuICB9IGNhdGNoIHtcclxuICAgIC8qIGtlZXAgZW1wdHkgKi9cclxuICB9XHJcbiAgY29uc3QgbWFya3MgPSBBcnJheS5pc0FycmF5KHBhcnNlZC5tYXJrcykgPyAocGFyc2VkLm1hcmtzIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+W10pIDogW107XHJcbiAgY29uc3QgcGFydHMgPSBBcnJheS5pc0FycmF5KHBhcnNlZC5wYXJ0cykgPyAocGFyc2VkLnBhcnRzIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+W10pIDogW107XHJcbiAgcmV0dXJuIHtcclxuICAgIGtleXM6IE9iamVjdC5rZXlzKHBhcnNlZCksXHJcbiAgICBkdXJhdGlvblJhdzogbnVtKHBhcnNlZC5kdXJhdGlvbiksXHJcbiAgICBzdGFydFRlbXBvQnBtOiBudW0ocGFyc2VkLnN0YXJ0VGVtcG9CcG0pLFxyXG4gICAgbm1lYXN1cmVzOiBudW0ocGFyc2VkLm5tZWFzdXJlcyksXHJcbiAgICBoYXZlQW5hY3J1c2lzOiB0eXBlb2YgcGFyc2VkLmhhdmVBbmFjcnVzaXMgPT09ICdib29sZWFuJyA/IHBhcnNlZC5oYXZlQW5hY3J1c2lzIDogbnVsbCxcclxuICAgIG1hcmtzOiBtYXJrcy5tYXAoKG0pID0+ICh7IG5hbWU6IFN0cmluZyhtLm5hbWUgPz8gJycpLCB0aW1lOiBudW0obS50aW1lKSA/PyBOYU4gfSkpLmZpbHRlcigobSkgPT4gTnVtYmVyLmlzRmluaXRlKG0udGltZSkpLFxyXG4gICAgcGFydHM6IHBhcnRzLm1hcCgocCkgPT4gU3RyaW5nKHAucGFydE5hbWUgPz8gJycpKSxcclxuICAgIGpzb246IGpzb24ubGVuZ3RoID4gU0NPUkVfSlNPTl9DQVAgPyBgJHtqc29uLnNsaWNlKDAsIFNDT1JFX0pTT05fQ0FQKX1cdTIwMjYodHJ1bmNhdGVkLCAke2pzb24ubGVuZ3RofSBjaGFycylgIDoganNvbixcclxuICB9O1xyXG59XHJcbiIsICIvLyBVRyBwcm9iZSAoUGhhc2UgMCBcdTIxOTIgMik6IHJlY29yZHMgd2hhdCBVRydzIHBsYXllciBkb2VzLCBzbyB0aGUgVUcgYWRhcHRlciBjYW4gYmVcbi8vIGRlc2lnbmVkIGZyb20gZXZpZGVuY2UuIFNoYXJlZCBieSB0aGUgcGFuZWwgKGlzb2xhdGVkIHdvcmxkKSBhbmQgdGhlIHJlY29yZGVyXG4vLyAoTUFJTiB3b3JsZCkuIFRoZSBhcm0gZmxhZyBsaXZlcyBpbiB0aGUgcGFnZSdzIGxvY2FsU3RvcmFnZSBiZWNhdXNlIHRoZSBNQUlOLXdvcmxkXG4vLyBzY3JpcHQgY2FuIHJlYWQgdGhhdCBzeW5jaHJvbm91c2x5IGF0IGRvY3VtZW50X3N0YXJ0LCBiZWZvcmUgVUcncyBzY3JpcHRzIHJ1bi5cblxuLy8gdjI6IGhvb2tzIFVHJ3MgcGxheWVyIGVuZ2luZSAoXCJ4dHpcIikgZGlyZWN0bHk7IG1hcmtlcnMgcmVwbGFjZWQgYnkgbm90ZXM7IGJhci1zY2FuIHRlc3QuXG5leHBvcnQgY29uc3QgUFJPQkVfVkVSU0lPTiA9IDI7XG5leHBvcnQgY29uc3QgUFJPQkVfRkxBR19LRVkgPSAndWdwYS5wcm9iZS5hcm1lZEF0Jztcbi8qKiBBbiBhcm1lZCBwcm9iZSBleHBpcmVzIG9uIGl0cyBvd24gYWZ0ZXIgdGhpcyBsb25nLiAqL1xuZXhwb3J0IGNvbnN0IFBST0JFX01BWF9BUk1FRF9NUyA9IDIgKiA2MCAqIDYwICogMTAwMDtcblxuLyoqIFdoZW4gdGhlIHByb2JlIHdhcyBhcm1lZCwgb3IgbnVsbCBpZiBpdCBpc24ndCAob3IgdGhlIGZsYWcgZXhwaXJlZCkuICovXG5leHBvcnQgZnVuY3Rpb24gcHJvYmVBcm1lZEF0KHN0b3JhZ2U6IFBpY2s8U3RvcmFnZSwgJ2dldEl0ZW0nPiwgbm93TXMgPSBEYXRlLm5vdygpKTogbnVtYmVyIHwgbnVsbCB7XG4gIGxldCByYXc6IHN0cmluZyB8IG51bGw7XG4gIHRyeSB7XG4gICAgcmF3ID0gc3RvcmFnZS5nZXRJdGVtKFBST0JFX0ZMQUdfS0VZKTtcbiAgfSBjYXRjaCB7XG4gICAgcmV0dXJuIG51bGw7XG4gIH1cbiAgaWYgKHJhdyA9PT0gbnVsbCkgcmV0dXJuIG51bGw7XG4gIGNvbnN0IGFybWVkQXQgPSBOdW1iZXIocmF3KTtcbiAgY29uc3QgYWdlID0gbm93TXMgLSBhcm1lZEF0O1xuICByZXR1cm4gTnVtYmVyLmlzRmluaXRlKGFybWVkQXQpICYmIGFnZSA+PSAwICYmIGFnZSA8IFBST0JFX01BWF9BUk1FRF9NUyA/IGFybWVkQXQgOiBudWxsO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFByb2JlQ291bnRzIHtcbiAgcmVxdWVzdHM6IG51bWJlcjtcbiAgYm9kaWVzOiBudW1iZXI7XG4gIGJvZHlCeXRlczogbnVtYmVyO1xuICBhdWRpb0V2ZW50czogbnVtYmVyO1xuICBtZWRpYUV2ZW50czogbnVtYmVyO1xuICBhdWRpb0NvbnRleHRzOiBudW1iZXI7XG4gIG1lZGlhRWxlbWVudHM6IG51bWJlcjtcbiAgZG9tQ2hhbmdlczogbnVtYmVyO1xuICBpbnRlcmFjdGlvbnM6IG51bWJlcjtcbiAgbWFya2VyczogbnVtYmVyO1xuICBuYXZpZ2F0aW9uczogbnVtYmVyO1xuICBwYWdlRXJyb3JzOiBudW1iZXI7XG4gIC8qKiBKUyBcdTIxOTIgZW5naW5lIGNhbGxzIChhcGkuX3dhc21DYWxsU2FmZSkuICovXG4gIHh0ekNhbGxzOiBudW1iZXI7XG4gIC8qKiBFbmdpbmUgXHUyMTkyIEpTIGNhbGxiYWNrcyAoTW9kdWxlLm9uXHUyMDI2KS4gKi9cbiAgeHR6Q2FsbGJhY2tzOiBudW1iZXI7XG59XG5cbi8qKiBMaXZlIHZpZXcgb2YgVUcncyBwbGF5ZXIgZW5naW5lLCBzaG93biBpbiB0aGUgcGFuZWwgc28gdGhlIHVzZXIgc2VlcyB0aGUgcHJvYmUgd29ya2luZy4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgWHR6TGl2ZSB7XG4gIHN0YXRlOiAnd2FpdGluZycgfCAnZm91bmQnIHwgJ2ZhaWxlZCc7XG4gIC8qKiBXaHkgaXQgaXNuJ3QgZm91bmQgKHlldCkuICovXG4gIHJlYXNvbjogc3RyaW5nO1xuICBwbGF5aW5nOiBib29sZWFuIHwgbnVsbDtcbiAgLyoqIExhc3QgcG9zaXRpb24gdGhlIGVuZ2luZSByZXBvcnRlZC4gKi9cbiAgc2VjOiBudW1iZXIgfCBudWxsO1xuICBtZWFzdXJlOiBudW1iZXIgfCBudWxsO1xuICAvKiogTGFzdCB2YWx1ZSBVRyBwYXNzZWQgdG8gU2V0UGxheWJhY2tTcGVlZC4gKi9cbiAgc3BlZWQ6IG51bWJlciB8IG51bGw7XG4gIC8qKiBCYXItc2NhbiB0ZXN0IHByb2dyZXNzLCAnJyBpZiBuZXZlciBydW4uICovXG4gIHNjYW46IHN0cmluZztcbn1cblxuZXhwb3J0IGNvbnN0IGVtcHR5Q291bnRzID0gKCk6IFByb2JlQ291bnRzID0+ICh7XG4gIHJlcXVlc3RzOiAwLFxuICBib2RpZXM6IDAsXG4gIGJvZHlCeXRlczogMCxcbiAgYXVkaW9FdmVudHM6IDAsXG4gIG1lZGlhRXZlbnRzOiAwLFxuICBhdWRpb0NvbnRleHRzOiAwLFxuICBtZWRpYUVsZW1lbnRzOiAwLFxuICBkb21DaGFuZ2VzOiAwLFxuICBpbnRlcmFjdGlvbnM6IDAsXG4gIG1hcmtlcnM6IDAsXG4gIG5hdmlnYXRpb25zOiAwLFxuICBwYWdlRXJyb3JzOiAwLFxuICB4dHpDYWxsczogMCxcbiAgeHR6Q2FsbGJhY2tzOiAwLFxufSk7XG5cbi8qKiBQYW5lbCBcdTIxOTIgcmVjb3JkZXIuIGBzY2FuQmFyc2AgaXMgdGhlIG9ubHkgY29tbWFuZCB0aGF0IG1vdmVzIFVHJ3MgcGxheWVyLiAqL1xuZXhwb3J0IHR5cGUgUHJvYmVDb21tYW5kID1cbiAgfCB7IHVncGFQcm9iZTogJ2NtZCc7IGtpbmQ6ICdtYXJrJzsgbGFiZWw6IHN0cmluZyB9XG4gIHwgeyB1Z3BhUHJvYmU6ICdjbWQnOyBraW5kOiAnc2F2ZScgfVxuICB8IHsgdWdwYVByb2JlOiAnY21kJzsga2luZDogJ3NjYW5CYXJzJyB9O1xuXG4vKiogUmVjb3JkZXIgXHUyMTkyIHBhbmVsLiAqL1xuZXhwb3J0IHR5cGUgUHJvYmVSZXBseSA9XG4gIHwgeyB1Z3BhUHJvYmU6ICdyZXBseSc7IGtpbmQ6ICdzdGF0dXMnOyBzaW5jZU1zOiBudW1iZXI7IGNvdW50czogUHJvYmVDb3VudHM7IHh0ejogWHR6TGl2ZSB9XG4gIHwgeyB1Z3BhUHJvYmU6ICdyZXBseSc7IGtpbmQ6ICdyZXBvcnQnOyBmaWxlTmFtZTogc3RyaW5nOyBqc29uOiBzdHJpbmcgfVxuICB8IHsgdWdwYVByb2JlOiAncmVwbHknOyBraW5kOiAnZXJyb3InOyBkZXRhaWw6IHN0cmluZyB9O1xuXG5leHBvcnQgY29uc3QgaXNQcm9iZUNvbW1hbmQgPSAoZDogdW5rbm93bik6IGQgaXMgUHJvYmVDb21tYW5kID0+XG4gIHR5cGVvZiBkID09PSAnb2JqZWN0JyAmJiBkICE9PSBudWxsICYmIChkIGFzIHsgdWdwYVByb2JlPzogdW5rbm93biB9KS51Z3BhUHJvYmUgPT09ICdjbWQnO1xuXG5leHBvcnQgY29uc3QgaXNQcm9iZVJlcGx5ID0gKGQ6IHVua25vd24pOiBkIGlzIFByb2JlUmVwbHkgPT5cbiAgdHlwZW9mIGQgPT09ICdvYmplY3QnICYmIGQgIT09IG51bGwgJiYgKGQgYXMgeyB1Z3BhUHJvYmU/OiB1bmtub3duIH0pLnVncGFQcm9iZSA9PT0gJ3JlcGx5JztcbiIsICIvLyBIZWxwZXJzIGZvciB0aGUgVUcgcHJvYmUuIEV2ZXJ5dGhpbmcgaGVyZSBtdXN0IGJlIHNhZmUgdG8gY2FsbCBvbiBhcmJpdHJhcnkgcGFnZVxuLy8gb2JqZWN0czogbm8gZ2V0dGVycyBhcmUgaW52b2tlZCB3aGlsZSBzZWFyY2hpbmcsIGFuZCBub3RoaW5nIGV2ZXIgdGhyb3dzIGludG8gVUcncyBjb2RlLlxuXG5leHBvcnQgY29uc3Qgd2FsbE1zID0gKCk6IG51bWJlciA9PiBwZXJmb3JtYW5jZS50aW1lT3JpZ2luICsgcGVyZm9ybWFuY2Uubm93KCk7XG5cbmNvbnN0IFdPUkRZX0tFWV9SRSA9XG4gIC90ZW1wb3xicG18bWVhc3VyZXxiZWF0fHNpZ25hdHVyZXxseXJpY3xzeWxsYWJsZXxjdXJzb3J8cGxheWJhY2t8cG9zaXRpb258c3BlZWR8dGlja3xyZXBlYXR8dm9sdGF8Y29kYXxzZWdub3xiYWNraW5nfG1ldHJvbm9tZXxjb3VudF8/aW58dGltZWxpbmV8ZHVyYXRpb24vaTtcbi8vIFwiYmFyXCIgYXMgYSB3b3JkIHBhcnQgKGJhciwgYmFycywgYmFySW5kZXgsIGN1cnJlbnRCYXIsIGJhcl9jb3VudCkgYnV0IG5vdCB0b29sYmFyL3NpZGViYXIvYmFyY29kZS5cbmNvbnN0IEJBUl9LRVlfUkUgPSAvXmJhcnM/KD86W0EtWl8wLTldfCQpfFthLXowLTlfXUJhcnM/KD86W0EtWl8wLTldfCQpfF9iYXJzPyg/Ol98JCkvO1xuXG4vKiogS2V5cyB0aGF0IGhpbnQgYXQgdGltaW5nLCBzdHJ1Y3R1cmUsIHBsYXliYWNrIG9yIGx5cmljcy4gKi9cbmV4cG9ydCBmdW5jdGlvbiBpc0ludGVyZXN0aW5nS2V5KGtleTogc3RyaW5nKTogYm9vbGVhbiB7XG4gIHJldHVybiBXT1JEWV9LRVlfUkUudGVzdChrZXkpIHx8IEJBUl9LRVlfUkUudGVzdChrZXkpO1xufVxuXG4vKiogQSBzaG9ydCBkZXNjcmlwdGlvbiBvZiBhIHZhbHVlOiBwcmltaXRpdmVzIHZlcmJhdGltICh0cnVuY2F0ZWQpLCBvYmplY3RzIGFzIEN0b3J7a2V5c30uICovXG5leHBvcnQgZnVuY3Rpb24gZGVzY3JpYmUodmFsdWU6IHVua25vd24sIG1heCA9IDEwMCk6IHN0cmluZyB7XG4gIGlmICh2YWx1ZSA9PT0gbnVsbCkgcmV0dXJuICdudWxsJztcbiAgc3dpdGNoICh0eXBlb2YgdmFsdWUpIHtcbiAgICBjYXNlICdudW1iZXInOlxuICAgIGNhc2UgJ2Jvb2xlYW4nOlxuICAgIGNhc2UgJ2JpZ2ludCc6XG4gICAgICByZXR1cm4gU3RyaW5nKHZhbHVlKTtcbiAgICBjYXNlICdzdHJpbmcnOlxuICAgICAgcmV0dXJuIEpTT04uc3RyaW5naWZ5KHZhbHVlLmxlbmd0aCA+IG1heCA/IGAke3ZhbHVlLnNsaWNlKDAsIG1heCl9XHUyMDI2YCA6IHZhbHVlKTtcbiAgICBjYXNlICd1bmRlZmluZWQnOlxuICAgICAgcmV0dXJuICd1bmRlZmluZWQnO1xuICAgIGNhc2UgJ3N5bWJvbCc6XG4gICAgICByZXR1cm4gdmFsdWUudG9TdHJpbmcoKTtcbiAgICBjYXNlICdmdW5jdGlvbic6XG4gICAgICByZXR1cm4gYGZ1bmN0aW9uICR7KHZhbHVlIGFzIHsgbmFtZT86IHN0cmluZyB9KS5uYW1lIHx8ICcoYW5vbnltb3VzKSd9YDtcbiAgICBkZWZhdWx0OlxuICAgICAgYnJlYWs7XG4gIH1cbiAgaWYgKEFycmF5LmlzQXJyYXkodmFsdWUpKSByZXR1cm4gYGFycmF5XHUwMEQ3JHt2YWx1ZS5sZW5ndGh9YDtcbiAgaWYgKEFycmF5QnVmZmVyLmlzVmlldyh2YWx1ZSkpIHJldHVybiBgJHt2YWx1ZS5jb25zdHJ1Y3Rvci5uYW1lfSgke3ZhbHVlLmJ5dGVMZW5ndGh9IGJ5dGVzKWA7XG4gIGxldCBjdG9yID0gJ09iamVjdCc7XG4gIGxldCBrZXlzOiBzdHJpbmdbXSA9IFtdO1xuICB0cnkge1xuICAgIGN0b3IgPSAodmFsdWUgYXMgeyBjb25zdHJ1Y3Rvcj86IHsgbmFtZT86IHN0cmluZyB9IH0pLmNvbnN0cnVjdG9yPy5uYW1lIHx8ICdPYmplY3QnO1xuICAgIGtleXMgPSBPYmplY3Qua2V5cyh2YWx1ZSBhcyBvYmplY3QpO1xuICB9IGNhdGNoIHtcbiAgICAvLyBleG90aWMgb2JqZWN0IChjcm9zcy1vcmlnaW4gd2luZG93LCByZXZva2VkIHByb3h5LCBcdTIwMjYpXG4gIH1cbiAgcmV0dXJuIGAke2N0b3J9eyR7a2V5cy5zbGljZSgwLCAxMikuam9pbignLCcpfSR7a2V5cy5sZW5ndGggPiAxMiA/ICcsXHUyMDI2JyA6ICcnfX1gO1xufVxuXG4vKiogQ1NTLWxpa2UgcGF0aCBvZiBhbiBlbGVtZW50ICh1cCB0byBgZGVwdGhgIGxldmVscyksIGZvciByZXBvcnRzLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHNlbGVjdG9yUGF0aChlbDogRWxlbWVudCB8IG51bGwsIGRlcHRoID0gNik6IHN0cmluZyB7XG4gIGNvbnN0IHBhcnRzOiBzdHJpbmdbXSA9IFtdO1xuICBmb3IgKGxldCBlID0gZWw7IGUgJiYgcGFydHMubGVuZ3RoIDwgZGVwdGggJiYgZS50YWdOYW1lICE9PSAnSFRNTCc7IGUgPSBlLnBhcmVudEVsZW1lbnQpIHtcbiAgICBjb25zdCBjbGFzc2VzID0gKGUuZ2V0QXR0cmlidXRlKCdjbGFzcycpID8/ICcnKS50cmltKCkuc3BsaXQoL1xccysvKS5maWx0ZXIoQm9vbGVhbikuc2xpY2UoMCwgMik7XG4gICAgcGFydHMudW5zaGlmdChlLnRhZ05hbWUudG9Mb3dlckNhc2UoKSArIChlLmlkID8gYCMke2UuaWR9YCA6ICcnKSArIGNsYXNzZXMubWFwKChjKSA9PiBgLiR7Y31gKS5qb2luKCcnKSk7XG4gIH1cbiAgcmV0dXJuIHBhcnRzLmpvaW4oJyA+ICcpO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gYnl0ZXNUb0Jhc2U2NChieXRlczogVWludDhBcnJheSk6IHN0cmluZyB7XG4gIGxldCBiaW5hcnkgPSAnJztcbiAgY29uc3QgQ0hVTksgPSAweDgwMDA7XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgYnl0ZXMubGVuZ3RoOyBpICs9IENIVU5LKSBiaW5hcnkgKz0gU3RyaW5nLmZyb21DaGFyQ29kZSguLi5ieXRlcy5zdWJhcnJheShpLCBpICsgQ0hVTkspKTtcbiAgcmV0dXJuIGJ0b2EoYmluYXJ5KTtcbn1cblxuLyoqIEZpcnN0IGJ5dGVzIGFzIGhleCBhbmQgcHJpbnRhYmxlIEFTQ0lJIChmaWxlLXR5cGUgc2lnbmF0dXJlczogXCJCQ0ZaXCIsIFwiUEtcIiwgXCJGSUNISUVSIEdVSVRBUiBQUk9cIiwgXHUyMDI2KS4gKi9cbmV4cG9ydCBmdW5jdGlvbiBoZWFkT2YoYnl0ZXM6IFVpbnQ4QXJyYXksIG4gPSAyNCk6IHsgaGV4OiBzdHJpbmc7IGFzY2lpOiBzdHJpbmcgfSB7XG4gIGNvbnN0IGhlYWQgPSBbLi4uYnl0ZXMuc3ViYXJyYXkoMCwgbildO1xuICByZXR1cm4ge1xuICAgIGhleDogaGVhZC5tYXAoKGIpID0+IGIudG9TdHJpbmcoMTYpLnBhZFN0YXJ0KDIsICcwJykpLmpvaW4oJyAnKSxcbiAgICBhc2NpaTogaGVhZC5tYXAoKGIpID0+IChiID49IDMyICYmIGIgPCAxMjcgPyBTdHJpbmcuZnJvbUNoYXJDb2RlKGIpIDogJy4nKSkuam9pbignJyksXG4gIH07XG59XG5cbmV4cG9ydCBjb25zdCBNQVhfVEVYVF9CT0RZID0gM18wMDBfMDAwO1xuZXhwb3J0IGNvbnN0IE1BWF9CSU5BUllfQk9EWSA9IDJfMDAwXzAwMDtcbmV4cG9ydCBjb25zdCBNQVhfVE9UQUxfQk9EWV9CWVRFUyA9IDQwXzAwMF8wMDA7XG5cbmNvbnN0IFRSQUNLRVJfSE9TVF9SRSA9XG4gIC9nb29nbGV8ZG91YmxlY2xpY2t8ZmFjZWJvb2t8YW1wbGl0dWRlfHNlbnRyeXxob3RqYXJ8c2VnbWVudHxtaXhwYW5lbHxjcml0ZW98YWRueHN8dGFib29sYXxvdXRicmFpbnxwdWJtYXRpY3xydWJpY29ucHJvamVjdHxhbWF6b24tYWRzeXN0ZW18c2NvcmVjYXJkcmVzZWFyY2h8cXVhbnRzZXJ2ZXxvbmVzaWduYWx8Y2xhcml0eVxcLm1zfHRpa3Rva3xzbmFwY2hhdHxiaW5nXFwuY29tfHlhbmRleHx0d2l0dGVyfHBpbnRlcmVzdHxyZWRkaXR8Y29va2llbGF3fG9uZXRydXN0fGNsb3VkZmxhcmVpbnNpZ2h0c3xuZXdyZWxpY3xuci1kYXRhfGRhdGFkb2docXxpbnRlcmNvbXxicmFuY2hcXC5pb3xhcHBzZmx5ZXJ8YWRzcnZyfGNhc2FsZW1lZGlhfG9wZW54fGluZGV4d3d8c21hcnRhZHNlcnZlcnx0ZWFkc3xtb2F0YWRzfGRvdWJsZXZlcmlmeXxhZHNhZmVwcm90ZWN0ZWQvaTtcblxuZXhwb3J0IHR5cGUgQm9keVBvbGljeSA9ICd0ZXh0JyB8ICdiaW5hcnknIHwgJ21ldGEtb25seSc7XG5cbi8qKiBXaGljaCByZXNwb25zZSBib2RpZXMgdGhlIHByb2JlIGtlZXBzLiBgdXJsYCBtdXN0IGJlIGFic29sdXRlLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGJvZHlQb2xpY3kodXJsOiBzdHJpbmcsIGNvbnRlbnRUeXBlOiBzdHJpbmcpOiBCb2R5UG9saWN5IHtcbiAgbGV0IGhvc3QgPSAnJztcbiAgdHJ5IHtcbiAgICBob3N0ID0gbmV3IFVSTCh1cmwpLmhvc3RuYW1lO1xuICB9IGNhdGNoIHtcbiAgICByZXR1cm4gJ21ldGEtb25seSc7XG4gIH1cbiAgaWYgKFRSQUNLRVJfSE9TVF9SRS50ZXN0KGhvc3QpKSByZXR1cm4gJ21ldGEtb25seSc7XG4gIGlmICgvXihhdWRpb3x2aWRlb3xpbWFnZXxmb250KVxcL3xldmVudC1zdHJlYW18bXVsdGlwYXJ0L2kudGVzdChjb250ZW50VHlwZSkpIHJldHVybiAnbWV0YS1vbmx5JztcbiAgaWYgKC9qc29ufHRleHRcXC98amF2YXNjcmlwdHx4bWx8aHRtbC9pLnRlc3QoY29udGVudFR5cGUpKSByZXR1cm4gJ3RleHQnO1xuICByZXR1cm4gJ2JpbmFyeSc7XG59XG5cbi8qKiBDYWxsIHN0YWNrIG9mIHRoZSBjb2RlIHRoYXQgbWFkZSBhIHJlcXVlc3QgKHNraXBwaW5nIHRoZSBwcm9iZSdzIG93biBmcmFtZXMpLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHNob3J0U3RhY2soc2tpcCA9IDMsIGxpbmVzID0gNik6IHN0cmluZyB7XG4gIHJldHVybiAobmV3IEVycm9yKCkuc3RhY2sgPz8gJycpXG4gICAgLnNwbGl0KCdcXG4nKVxuICAgIC5zbGljZShza2lwLCBza2lwICsgbGluZXMpXG4gICAgLm1hcCgocykgPT4gcy50cmltKCkpXG4gICAgLmpvaW4oJyB8ICcpO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFNlYXJjaEhpdCB7XG4gIHBhdGg6IHN0cmluZztcbiAgdmFsdWU6IHN0cmluZztcbn1cblxuZXhwb3J0IGludGVyZmFjZSBTZWFyY2hPcHRpb25zIHtcbiAgbWF4RGVwdGg/OiBudW1iZXI7XG4gIG1heE5vZGVzPzogbnVtYmVyO1xuICBtYXhIaXRzPzogbnVtYmVyO1xuICAvKiogT2JqZWN0cyBub3QgdG8gZGVzY2VuZCBpbnRvIChET00gbm9kZXMsIHdpbmRvd3MsIFx1MjAyNikuICovXG4gIHNraXA/OiAodmFsdWU6IG9iamVjdCkgPT4gYm9vbGVhbjtcbn1cblxuLyoqXG4gKiBCcmVhZHRoLWZpcnN0IHNlYXJjaCBvZiBhbiBvYmplY3QgZ3JhcGggZm9yIGludGVyZXN0aW5nIGtleXMgKGlzSW50ZXJlc3RpbmdLZXkpLlxuICogUmVhZHMgb25seSBkYXRhIHByb3BlcnRpZXMgKGdldHRlcnMgYXJlIHJlcG9ydGVkLCBuZXZlciBpbnZva2VkKSwgbG9va3MgYXQgdGhlXG4gKiBmaXJzdCAzIGVsZW1lbnRzIG9mIGFycmF5cyBhbmQgdGhlIGZpcnN0IDIwIGVudHJpZXMgb2YgTWFwcywgYW5kIGhhbmRsZXMgY3ljbGVzLlxuICovXG5leHBvcnQgZnVuY3Rpb24gc2VhcmNoT2JqZWN0KHJvb3Q6IHVua25vd24sIHJvb3RQYXRoOiBzdHJpbmcsIG9wdHM6IFNlYXJjaE9wdGlvbnMgPSB7fSk6IHsgaGl0czogU2VhcmNoSGl0W107IG5vZGVzOiBudW1iZXI7IHRydW5jYXRlZDogYm9vbGVhbiB9IHtcbiAgY29uc3QgeyBtYXhEZXB0aCA9IDUsIG1heE5vZGVzID0gMzBfMDAwLCBtYXhIaXRzID0gMzAwLCBza2lwID0gKCkgPT4gZmFsc2UgfSA9IG9wdHM7XG4gIGNvbnN0IGhpdHM6IFNlYXJjaEhpdFtdID0gW107XG4gIGNvbnN0IHNlZW4gPSBuZXcgV2Vha1NldDxvYmplY3Q+KCk7XG4gIGNvbnN0IHF1ZXVlOiBbdW5rbm93biwgc3RyaW5nLCBudW1iZXJdW10gPSBbW3Jvb3QsIHJvb3RQYXRoLCAwXV07XG4gIGxldCBub2RlcyA9IDA7XG5cbiAgZm9yIChsZXQgaGVhZCA9IDA7IGhlYWQgPCBxdWV1ZS5sZW5ndGg7IGhlYWQrKykge1xuICAgIGNvbnN0IFt2YWx1ZSwgcGF0aCwgZGVwdGhdID0gcXVldWVbaGVhZF0hO1xuICAgIGlmICh2YWx1ZSA9PT0gbnVsbCB8fCAodHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JyAmJiB0eXBlb2YgdmFsdWUgIT09ICdmdW5jdGlvbicpKSBjb250aW51ZTtcbiAgICBjb25zdCBvYmogPSB2YWx1ZSBhcyBvYmplY3Q7XG4gICAgaWYgKHNlZW4uaGFzKG9iaikpIGNvbnRpbnVlO1xuICAgIHNlZW4uYWRkKG9iaik7XG4gICAgdHJ5IHtcbiAgICAgIGlmIChza2lwKG9iaikpIGNvbnRpbnVlO1xuICAgIH0gY2F0Y2gge1xuICAgICAgY29udGludWU7XG4gICAgfVxuICAgIGlmICgrK25vZGVzID4gbWF4Tm9kZXMpIHJldHVybiB7IGhpdHMsIG5vZGVzLCB0cnVuY2F0ZWQ6IHRydWUgfTtcblxuICAgIGxldCBlbnRyaWVzOiBbc3RyaW5nLCB1bmtub3duXVtdO1xuICAgIHRyeSB7XG4gICAgICBlbnRyaWVzID0gY2hpbGRFbnRyaWVzKG9iaik7XG4gICAgfSBjYXRjaCB7XG4gICAgICBjb250aW51ZTtcbiAgICB9XG4gICAgZm9yIChjb25zdCBba2V5LCBjaGlsZF0gb2YgZW50cmllcykge1xuICAgICAgY29uc3QgY2hpbGRQYXRoID0gL15cXGQrJC8udGVzdChrZXkpID8gYCR7cGF0aH1bJHtrZXl9XWAgOiBgJHtwYXRofS4ke2tleX1gO1xuICAgICAgaWYgKGlzSW50ZXJlc3RpbmdLZXkoa2V5KSkge1xuICAgICAgICBoaXRzLnB1c2goeyBwYXRoOiBjaGlsZFBhdGgsIHZhbHVlOiBkZXNjcmliZShjaGlsZCkgfSk7XG4gICAgICAgIGlmIChoaXRzLmxlbmd0aCA+PSBtYXhIaXRzKSByZXR1cm4geyBoaXRzLCBub2RlcywgdHJ1bmNhdGVkOiB0cnVlIH07XG4gICAgICB9XG4gICAgICBpZiAoZGVwdGggPCBtYXhEZXB0aCAmJiB0eXBlb2YgY2hpbGQgPT09ICdvYmplY3QnKSBxdWV1ZS5wdXNoKFtjaGlsZCwgY2hpbGRQYXRoLCBkZXB0aCArIDFdKTtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIHsgaGl0cywgbm9kZXMsIHRydW5jYXRlZDogZmFsc2UgfTtcbn1cblxuZnVuY3Rpb24gY2hpbGRFbnRyaWVzKG9iajogb2JqZWN0KTogW3N0cmluZywgdW5rbm93bl1bXSB7XG4gIGlmIChBcnJheS5pc0FycmF5KG9iaikpIHJldHVybiBvYmouc2xpY2UoMCwgMykubWFwKCh2LCBpKTogW3N0cmluZywgdW5rbm93bl0gPT4gW1N0cmluZyhpKSwgdl0pO1xuICBpZiAoQXJyYXlCdWZmZXIuaXNWaWV3KG9iaikpIHJldHVybiBbXTtcbiAgaWYgKG9iaiBpbnN0YW5jZW9mIE1hcCkge1xuICAgIGNvbnN0IG91dDogW3N0cmluZywgdW5rbm93bl1bXSA9IFtdO1xuICAgIGZvciAoY29uc3QgW2ssIHZdIG9mIG9iaikge1xuICAgICAgaWYgKG91dC5sZW5ndGggPj0gMjApIGJyZWFrO1xuICAgICAgb3V0LnB1c2goW1N0cmluZyhrKSwgdl0pO1xuICAgIH1cbiAgICByZXR1cm4gb3V0O1xuICB9XG4gIGlmICh0eXBlb2Ygb2JqID09PSAnZnVuY3Rpb24nKSByZXR1cm4gW107XG4gIGNvbnN0IGRlc2NyaXB0b3JzID0gT2JqZWN0LmdldE93blByb3BlcnR5RGVzY3JpcHRvcnMob2JqKTtcbiAgcmV0dXJuIE9iamVjdC5rZXlzKGRlc2NyaXB0b3JzKS5tYXAoKGspOiBbc3RyaW5nLCB1bmtub3duXSA9PiB7XG4gICAgY29uc3QgZCA9IGRlc2NyaXB0b3JzW2tdITtcbiAgICByZXR1cm4gW2ssICd2YWx1ZScgaW4gZCA/IGQudmFsdWUgOiAnKGdldHRlciknXTtcbiAgfSk7XG59XG5cbi8vIC0tLSBIb29raW5nIGhlbHBlcnM6IHJ1biBvdXIgY29kZSwgdGhlbiBhbHdheXMgdGhlIG9yaWdpbmFsOyBuZXZlciB0aHJvdyBpbnRvIHRoZSBwYWdlLlxuXG4vKiogV3JhcHMgYW4gb3duIG1ldGhvZCBvZiBgcHJvdG9gLiBgYWZ0ZXJgIHJlY2VpdmVzIHRoZSBvcmlnaW5hbCdzIHJldHVybiB2YWx1ZS4gKi9cbmV4cG9ydCBmdW5jdGlvbiB3cmFwTWV0aG9kKFxuICBwcm90bzogb2JqZWN0IHwgdW5kZWZpbmVkLFxuICBuYW1lOiBzdHJpbmcsXG4gIGhvb2tzOiB7IGJlZm9yZT86IChzZWxmOiB1bmtub3duLCBhcmdzOiB1bmtub3duW10pID0+IHZvaWQ7IGFmdGVyPzogKHNlbGY6IHVua25vd24sIGFyZ3M6IHVua25vd25bXSwgcmVzdWx0OiB1bmtub3duKSA9PiB2b2lkIH0sXG4pOiB2b2lkIHtcbiAgaWYgKCFwcm90byB8fCAhT2JqZWN0LnByb3RvdHlwZS5oYXNPd25Qcm9wZXJ0eS5jYWxsKHByb3RvLCBuYW1lKSkgcmV0dXJuO1xuICBjb25zdCBvcmlnaW5hbCA9IChwcm90byBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPilbbmFtZV07XG4gIGlmICh0eXBlb2Ygb3JpZ2luYWwgIT09ICdmdW5jdGlvbicpIHJldHVybjtcbiAgY29uc3Qgd3JhcHBlZCA9IGZ1bmN0aW9uICh0aGlzOiB1bmtub3duLCAuLi5hcmdzOiB1bmtub3duW10pOiB1bmtub3duIHtcbiAgICB0cnkge1xuICAgICAgaG9va3MuYmVmb3JlPy4odGhpcywgYXJncyk7XG4gICAgfSBjYXRjaCB7XG4gICAgICAvKiBpZ25vcmUgKi9cbiAgICB9XG4gICAgY29uc3QgcmVzdWx0ID0gKG9yaWdpbmFsIGFzICguLi5hOiB1bmtub3duW10pID0+IHVua25vd24pLmFwcGx5KHRoaXMsIGFyZ3MpO1xuICAgIHRyeSB7XG4gICAgICBob29rcy5hZnRlcj8uKHRoaXMsIGFyZ3MsIHJlc3VsdCk7XG4gICAgfSBjYXRjaCB7XG4gICAgICAvKiBpZ25vcmUgKi9cbiAgICB9XG4gICAgcmV0dXJuIHJlc3VsdDtcbiAgfTtcbiAgT2JqZWN0LmRlZmluZVByb3BlcnR5KHByb3RvLCBuYW1lLCB7IC4uLk9iamVjdC5nZXRPd25Qcm9wZXJ0eURlc2NyaXB0b3IocHJvdG8sIG5hbWUpLCB2YWx1ZTogd3JhcHBlZCB9KTtcbn1cblxuLyoqIFdyYXBzIHRoZSBzZXR0ZXIgb2YgYW4gb3duIGFjY2Vzc29yIHByb3BlcnR5IG9mIGBwcm90b2AuICovXG5leHBvcnQgZnVuY3Rpb24gd3JhcFNldHRlcihwcm90bzogb2JqZWN0IHwgdW5kZWZpbmVkLCBwcm9wOiBzdHJpbmcsIG9uU2V0OiAoc2VsZjogdW5rbm93biwgdmFsdWU6IHVua25vd24pID0+IHZvaWQpOiB2b2lkIHtcbiAgY29uc3QgZCA9IHByb3RvICYmIE9iamVjdC5nZXRPd25Qcm9wZXJ0eURlc2NyaXB0b3IocHJvdG8sIHByb3ApO1xuICBpZiAoIXByb3RvIHx8ICFkPy5zZXQpIHJldHVybjtcbiAgY29uc3Qgc2V0ID0gZC5zZXQ7XG4gIE9iamVjdC5kZWZpbmVQcm9wZXJ0eShwcm90bywgcHJvcCwge1xuICAgIC4uLmQsXG4gICAgc2V0KHRoaXM6IHVua25vd24sIHZhbHVlOiB1bmtub3duKSB7XG4gICAgICB0cnkge1xuICAgICAgICBvblNldCh0aGlzLCB2YWx1ZSk7XG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgLyogaWdub3JlICovXG4gICAgICB9XG4gICAgICBzZXQuY2FsbCh0aGlzLCB2YWx1ZSk7XG4gICAgfSxcbiAgfSk7XG59XG5cbi8qKiBXcmFwcyB0aGUgZ2V0dGVyIG9mIGFuIG93biBhY2Nlc3NvciBwcm9wZXJ0eSBvZiBgcHJvdG9gLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHdyYXBHZXR0ZXIocHJvdG86IG9iamVjdCB8IHVuZGVmaW5lZCwgcHJvcDogc3RyaW5nLCBvbkdldDogKHNlbGY6IHVua25vd24sIHZhbHVlOiB1bmtub3duKSA9PiB2b2lkKTogdm9pZCB7XG4gIGNvbnN0IGQgPSBwcm90byAmJiBPYmplY3QuZ2V0T3duUHJvcGVydHlEZXNjcmlwdG9yKHByb3RvLCBwcm9wKTtcbiAgaWYgKCFwcm90byB8fCAhZD8uZ2V0KSByZXR1cm47XG4gIGNvbnN0IGdldCA9IGQuZ2V0O1xuICBPYmplY3QuZGVmaW5lUHJvcGVydHkocHJvdG8sIHByb3AsIHtcbiAgICAuLi5kLFxuICAgIGdldCh0aGlzOiB1bmtub3duKSB7XG4gICAgICBjb25zdCB2YWx1ZTogdW5rbm93biA9IGdldC5jYWxsKHRoaXMpO1xuICAgICAgdHJ5IHtcbiAgICAgICAgb25HZXQodGhpcywgdmFsdWUpO1xuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIC8qIGlnbm9yZSAqL1xuICAgICAgfVxuICAgICAgcmV0dXJuIHZhbHVlO1xuICAgIH0sXG4gIH0pO1xufVxuXG5leHBvcnQgY29uc3Qgcm91bmQgPSAobjogbnVtYmVyLCBkaWdpdHMgPSA0KTogbnVtYmVyID0+IE1hdGgucm91bmQobiAqIDEwICoqIGRpZ2l0cykgLyAxMCAqKiBkaWdpdHM7XG4iLCAiLy8gUmVjb3JkcyBob3cgVUcgcHJvZHVjZXMgc291bmQgYW5kIGtlZXBzIHRpbWU6IFdlYiBBdWRpbyBzY2hlZHVsaW5nIChzb3VyY2Ugc3RhcnRzXG4vLyB3aXRoIHdoZW4vb2Zmc2V0LCBwbGF5YmFja1JhdGUgY2hhbmdlcywgd29ya2xldHMpIGFuZCA8YXVkaW8+Lzx2aWRlbz4gdXNlLiBTYW1wbGVzXG4vLyBldmVyeSBrbm93biBjbG9jayBhdCAxMCBIeiwgc28gdGhlIHJlcG9ydCBzaG93cyB3aGljaCBjbG9jayBtb3ZlcyB3aXRoIHRoZSBjdXJzb3IuXG5cbmltcG9ydCB0eXBlIHsgUHJvYmVTdGF0ZSB9IGZyb20gJy4vc3RhdGUnO1xuaW1wb3J0IHsgcm91bmQsIHdyYXBHZXR0ZXIsIHdyYXBNZXRob2QsIHdyYXBTZXR0ZXIgfSBmcm9tICcuL3V0aWwnO1xuXG5jb25zdCBTQU1QTEVfSU5URVJWQUxfTVMgPSAxMDA7XG5jb25zdCBTQU1QTEVfQ0FQID0gMThfMDAwOyAvLyAzMCBtaW51dGVzXG5cbmV4cG9ydCBpbnRlcmZhY2UgQXVkaW9SZWNvcmRlciB7XG4gIGRlc2NyaWJlKCk6IHVua25vd247XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBpbnN0YWxsQXVkaW9Ib29rcyhzdGF0ZTogUHJvYmVTdGF0ZSk6IEF1ZGlvUmVjb3JkZXIge1xuICBjb25zdCBjb250ZXh0czogQmFzZUF1ZGlvQ29udGV4dFtdID0gW107XG4gIGNvbnN0IG1lZGlhOiBIVE1MTWVkaWFFbGVtZW50W10gPSBbXTtcbiAgY29uc3QgcmF0ZVBhcmFtcyA9IG5ldyBXZWFrU2V0PEF1ZGlvUGFyYW0+KCk7XG5cbiAgY29uc3QgYXVkaW9FdmVudCA9IChraW5kOiBzdHJpbmcsIGRhdGE6IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogdm9pZCA9PiB7XG4gICAgc3RhdGUuY291bnRzLmF1ZGlvRXZlbnRzKys7XG4gICAgc3RhdGUucmVjb3JkKHN0YXRlLmF1ZGlvRXZlbnRzLCBraW5kLCBkYXRhKTtcbiAgfTtcbiAgY29uc3QgbWVkaWFFdmVudCA9IChraW5kOiBzdHJpbmcsIGRhdGE6IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogdm9pZCA9PiB7XG4gICAgc3RhdGUuY291bnRzLm1lZGlhRXZlbnRzKys7XG4gICAgc3RhdGUucmVjb3JkKHN0YXRlLm1lZGlhRXZlbnRzLCBraW5kLCBkYXRhKTtcbiAgfTtcblxuICBjb25zdCBjdHhJZCA9IChjdHg6IEJhc2VBdWRpb0NvbnRleHQpOiBudW1iZXIgPT4ge1xuICAgIGxldCBpID0gY29udGV4dHMuaW5kZXhPZihjdHgpO1xuICAgIGlmIChpIDwgMCkge1xuICAgICAgaSA9IGNvbnRleHRzLnB1c2goY3R4KSAtIDE7XG4gICAgICBzdGF0ZS5jb3VudHMuYXVkaW9Db250ZXh0cyA9IGNvbnRleHRzLmxlbmd0aDtcbiAgICAgIGF1ZGlvRXZlbnQoJ2NvbnRleHQuc2VlbicsIHtcbiAgICAgICAgY3R4OiBpLFxuICAgICAgICB0eXBlOiBjdHguY29uc3RydWN0b3IubmFtZSxcbiAgICAgICAgc2FtcGxlUmF0ZTogY3R4LnNhbXBsZVJhdGUsXG4gICAgICAgIHN0YXRlOiBjdHguc3RhdGUsXG4gICAgICAgIGJhc2VMYXRlbmN5OiAoY3R4IGFzIEF1ZGlvQ29udGV4dCkuYmFzZUxhdGVuY3ksXG4gICAgICAgIG91dHB1dExhdGVuY3k6IChjdHggYXMgQXVkaW9Db250ZXh0KS5vdXRwdXRMYXRlbmN5LFxuICAgICAgfSk7XG4gICAgfVxuICAgIHJldHVybiBpO1xuICB9O1xuXG4gIGNvbnN0IG1lZGlhU3VtbWFyeSA9IChtOiBIVE1MTWVkaWFFbGVtZW50KTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gPT4gKHtcbiAgICBzcmM6IChtLmN1cnJlbnRTcmMgfHwgbS5zcmMgfHwgJycpLnNsaWNlKDAsIDMwMCksXG4gICAgY3VycmVudFRpbWU6IHJvdW5kKG0uY3VycmVudFRpbWUpLFxuICAgIHBhdXNlZDogbS5wYXVzZWQsXG4gICAgcmF0ZTogbS5wbGF5YmFja1JhdGUsXG4gICAgcHJlc2VydmVzUGl0Y2g6IG0ucHJlc2VydmVzUGl0Y2gsXG4gICAgdm9sdW1lOiBtLnZvbHVtZSxcbiAgICBtdXRlZDogbS5tdXRlZCxcbiAgICBpbkRvbTogbS5pc0Nvbm5lY3RlZCxcbiAgfSk7XG5cbiAgY29uc3QgbWVkaWFJZCA9IChtOiBIVE1MTWVkaWFFbGVtZW50KTogbnVtYmVyID0+IHtcbiAgICBsZXQgaSA9IG1lZGlhLmluZGV4T2YobSk7XG4gICAgaWYgKGkgPCAwKSB7XG4gICAgICBpID0gbWVkaWEucHVzaChtKSAtIDE7XG4gICAgICBzdGF0ZS5jb3VudHMubWVkaWFFbGVtZW50cyA9IG1lZGlhLmxlbmd0aDtcbiAgICAgIG1lZGlhRXZlbnQoJ21lZGlhLnNlZW4nLCB7IG1lZGlhOiBpLCB0YWc6IG0udGFnTmFtZSwgLi4ubWVkaWFTdW1tYXJ5KG0pIH0pO1xuICAgICAgZm9yIChjb25zdCB0eXBlIG9mIFsncGxheScsICdwYXVzZScsICdzZWVrZWQnLCAncmF0ZWNoYW5nZScsICdlbmRlZCcsICd2b2x1bWVjaGFuZ2UnXSkge1xuICAgICAgICBtLmFkZEV2ZW50TGlzdGVuZXIodHlwZSwgKCkgPT4gbWVkaWFFdmVudChgbWVkaWEuZXZlbnQuJHt0eXBlfWAsIHsgbWVkaWE6IGksIC4uLm1lZGlhU3VtbWFyeShtKSB9KSk7XG4gICAgICB9XG4gICAgfVxuICAgIHJldHVybiBpO1xuICB9O1xuXG4gIC8vIC0tLSBXZWIgQXVkaW9cbiAgY29uc3Qgb25Tb3VyY2VTdGFydCA9IChzZWxmOiB1bmtub3duLCBhcmdzOiB1bmtub3duW10pOiB2b2lkID0+IHtcbiAgICBjb25zdCBub2RlID0gc2VsZiBhcyBBdWRpb1NjaGVkdWxlZFNvdXJjZU5vZGU7XG4gICAgY29uc3QgY3R4ID0gbm9kZS5jb250ZXh0O1xuICAgIGNvbnN0IGRhdGE6IFJlY29yZDxzdHJpbmcsIHVua25vd24+ID0geyBjdHg6IGN0eElkKGN0eCksIGN0eFRpbWU6IHJvdW5kKGN0eC5jdXJyZW50VGltZSksIHdoZW46IGFyZ3NbMF0sIG9mZnNldDogYXJnc1sxXSwgZHVyYXRpb246IGFyZ3NbMl0gfTtcbiAgICBpZiAobm9kZSBpbnN0YW5jZW9mIEF1ZGlvQnVmZmVyU291cmNlTm9kZSkge1xuICAgICAgT2JqZWN0LmFzc2lnbihkYXRhLCB7XG4gICAgICAgIGJ1ZmZlckR1cmF0aW9uOiBub2RlLmJ1ZmZlciA/IHJvdW5kKG5vZGUuYnVmZmVyLmR1cmF0aW9uKSA6IG51bGwsXG4gICAgICAgIGJ1ZmZlckNoYW5uZWxzOiBub2RlLmJ1ZmZlcj8ubnVtYmVyT2ZDaGFubmVscyA/PyBudWxsLFxuICAgICAgICBsb29wOiBub2RlLmxvb3AsXG4gICAgICAgIGxvb3BTdGFydDogbm9kZS5sb29wU3RhcnQsXG4gICAgICAgIGxvb3BFbmQ6IG5vZGUubG9vcEVuZCxcbiAgICAgICAgcGxheWJhY2tSYXRlOiBub2RlLnBsYXliYWNrUmF0ZS52YWx1ZSxcbiAgICAgIH0pO1xuICAgIH1cbiAgICBhdWRpb0V2ZW50KGAke25vZGUuY29uc3RydWN0b3IubmFtZX0uc3RhcnRgLCBkYXRhKTtcbiAgfTtcbiAgd3JhcE1ldGhvZChBdWRpb0J1ZmZlclNvdXJjZU5vZGUucHJvdG90eXBlLCAnc3RhcnQnLCB7IGJlZm9yZTogb25Tb3VyY2VTdGFydCB9KTtcbiAgd3JhcE1ldGhvZChBdWRpb1NjaGVkdWxlZFNvdXJjZU5vZGUucHJvdG90eXBlLCAnc3RhcnQnLCB7IGJlZm9yZTogb25Tb3VyY2VTdGFydCB9KTtcbiAgY29uc3Qgb25Tb3VyY2VTdG9wID0gKHNlbGY6IHVua25vd24sIGFyZ3M6IHVua25vd25bXSk6IHZvaWQgPT4ge1xuICAgIGNvbnN0IG5vZGUgPSBzZWxmIGFzIEF1ZGlvU2NoZWR1bGVkU291cmNlTm9kZTtcbiAgICBhdWRpb0V2ZW50KGAke25vZGUuY29uc3RydWN0b3IubmFtZX0uc3RvcGAsIHsgY3R4OiBjdHhJZChub2RlLmNvbnRleHQpLCBjdHhUaW1lOiByb3VuZChub2RlLmNvbnRleHQuY3VycmVudFRpbWUpLCB3aGVuOiBhcmdzWzBdIH0pO1xuICB9O1xuICB3cmFwTWV0aG9kKEF1ZGlvQnVmZmVyU291cmNlTm9kZS5wcm90b3R5cGUsICdzdG9wJywgeyBiZWZvcmU6IG9uU291cmNlU3RvcCB9KTtcbiAgd3JhcE1ldGhvZChBdWRpb1NjaGVkdWxlZFNvdXJjZU5vZGUucHJvdG90eXBlLCAnc3RvcCcsIHsgYmVmb3JlOiBvblNvdXJjZVN0b3AgfSk7XG5cbiAgLy8gcGxheWJhY2tSYXRlIG9mIGJ1ZmZlciBzb3VyY2VzOiB0YWcgdGhlIEF1ZGlvUGFyYW0gd2hlbiBpdCBpcyByZWFkLCBsb2cgd2hlbiBpdCBpcyBzZXQuXG4gIHdyYXBHZXR0ZXIoQXVkaW9CdWZmZXJTb3VyY2VOb2RlLnByb3RvdHlwZSwgJ3BsYXliYWNrUmF0ZScsIChfc2VsZiwgcGFyYW0pID0+IHJhdGVQYXJhbXMuYWRkKHBhcmFtIGFzIEF1ZGlvUGFyYW0pKTtcbiAgY29uc3Qgb25SYXRlUGFyYW0gPSAoa2luZDogc3RyaW5nKSA9PiAoc2VsZjogdW5rbm93biwgYXJnczogdW5rbm93bltdKTogdm9pZCA9PiB7XG4gICAgaWYgKHJhdGVQYXJhbXMuaGFzKHNlbGYgYXMgQXVkaW9QYXJhbSkpIGF1ZGlvRXZlbnQoYGJ1ZmZlclNvdXJjZS5wbGF5YmFja1JhdGUuJHtraW5kfWAsIHsgYXJncyB9KTtcbiAgfTtcbiAgd3JhcFNldHRlcihBdWRpb1BhcmFtLnByb3RvdHlwZSwgJ3ZhbHVlJywgKHNlbGYsIHZhbHVlKSA9PiBvblJhdGVQYXJhbSgndmFsdWUnKShzZWxmLCBbdmFsdWVdKSk7XG4gIGZvciAoY29uc3QgbWV0aG9kIG9mIFsnc2V0VmFsdWVBdFRpbWUnLCAnbGluZWFyUmFtcFRvVmFsdWVBdFRpbWUnLCAnZXhwb25lbnRpYWxSYW1wVG9WYWx1ZUF0VGltZScsICdzZXRUYXJnZXRBdFRpbWUnXSkge1xuICAgIHdyYXBNZXRob2QoQXVkaW9QYXJhbS5wcm90b3R5cGUsIG1ldGhvZCwgeyBiZWZvcmU6IG9uUmF0ZVBhcmFtKG1ldGhvZCkgfSk7XG4gIH1cblxuICB3cmFwTWV0aG9kKEJhc2VBdWRpb0NvbnRleHQucHJvdG90eXBlLCAnZGVjb2RlQXVkaW9EYXRhJywge1xuICAgIGFmdGVyOiAoc2VsZiwgYXJncywgcmVzdWx0KSA9PiB7XG4gICAgICBjb25zdCBjdHggPSBzZWxmIGFzIEJhc2VBdWRpb0NvbnRleHQ7XG4gICAgICBjb25zdCBpbnB1dCA9IGFyZ3NbMF0gYXMgQXJyYXlCdWZmZXIgfCB1bmRlZmluZWQ7XG4gICAgICB2b2lkIChyZXN1bHQgYXMgUHJvbWlzZTxBdWRpb0J1ZmZlcj4pPy50aGVuPy4oKGJ1ZikgPT5cbiAgICAgICAgYXVkaW9FdmVudCgnZGVjb2RlQXVkaW9EYXRhJywgeyBjdHg6IGN0eElkKGN0eCksIGlucHV0Qnl0ZXM6IGlucHV0Py5ieXRlTGVuZ3RoLCBkdXJhdGlvbjogcm91bmQoYnVmLmR1cmF0aW9uKSwgY2hhbm5lbHM6IGJ1Zi5udW1iZXJPZkNoYW5uZWxzLCBzYW1wbGVSYXRlOiBidWYuc2FtcGxlUmF0ZSB9KSxcbiAgICAgICk7XG4gICAgfSxcbiAgfSk7XG4gIHdyYXBNZXRob2QoQmFzZUF1ZGlvQ29udGV4dC5wcm90b3R5cGUsICdjcmVhdGVNZWRpYUVsZW1lbnRTb3VyY2UnLCB7XG4gICAgYmVmb3JlOiAoc2VsZiwgYXJncykgPT4gYXVkaW9FdmVudCgnY3JlYXRlTWVkaWFFbGVtZW50U291cmNlJywgeyBjdHg6IGN0eElkKHNlbGYgYXMgQmFzZUF1ZGlvQ29udGV4dCksIG1lZGlhOiBtZWRpYUlkKGFyZ3NbMF0gYXMgSFRNTE1lZGlhRWxlbWVudCkgfSksXG4gIH0pO1xuICB3cmFwTWV0aG9kKEJhc2VBdWRpb0NvbnRleHQucHJvdG90eXBlLCAnY3JlYXRlU2NyaXB0UHJvY2Vzc29yJywge1xuICAgIGJlZm9yZTogKHNlbGYsIGFyZ3MpID0+IGF1ZGlvRXZlbnQoJ2NyZWF0ZVNjcmlwdFByb2Nlc3NvcicsIHsgY3R4OiBjdHhJZChzZWxmIGFzIEJhc2VBdWRpb0NvbnRleHQpLCBidWZmZXJTaXplOiBhcmdzWzBdIH0pLFxuICB9KTtcbiAgZm9yIChjb25zdCBtZXRob2Qgb2YgWydyZXN1bWUnLCAnc3VzcGVuZCcsICdjbG9zZSddKSB7XG4gICAgd3JhcE1ldGhvZChBdWRpb0NvbnRleHQucHJvdG90eXBlLCBtZXRob2QsIHtcbiAgICAgIGJlZm9yZTogKHNlbGYpID0+IHtcbiAgICAgICAgY29uc3QgY3R4ID0gc2VsZiBhcyBBdWRpb0NvbnRleHQ7XG4gICAgICAgIGF1ZGlvRXZlbnQoYGNvbnRleHQuJHttZXRob2R9YCwgeyBjdHg6IGN0eElkKGN0eCksIGN0eFRpbWU6IHJvdW5kKGN0eC5jdXJyZW50VGltZSksIHN0YXRlOiBjdHguc3RhdGUgfSk7XG4gICAgICB9LFxuICAgIH0pO1xuICB9XG4gIC8vIGFkZE1vZHVsZSBpcyBpbmhlcml0ZWQgZnJvbSBXb3JrbGV0LnByb3RvdHlwZSwgbm90IGFuIG93biBtZXRob2Qgb2YgQXVkaW9Xb3JrbGV0LnByb3RvdHlwZS5cbiAgd3JhcE1ldGhvZChXb3JrbGV0LnByb3RvdHlwZSwgJ2FkZE1vZHVsZScsIHtcbiAgICBiZWZvcmU6IChfc2VsZiwgYXJncykgPT4gYXVkaW9FdmVudCgnYXVkaW9Xb3JrbGV0LmFkZE1vZHVsZScsIHsgdXJsOiBTdHJpbmcoYXJnc1swXSkuc2xpY2UoMCwgMzAwKSB9KSxcbiAgfSk7XG5cbiAgLy8gLS0tIDxhdWRpbz4gLyA8dmlkZW8+XG4gIGZvciAoY29uc3QgbWV0aG9kIG9mIFsncGxheScsICdwYXVzZScsICdsb2FkJywgJ2Zhc3RTZWVrJ10pIHtcbiAgICB3cmFwTWV0aG9kKEhUTUxNZWRpYUVsZW1lbnQucHJvdG90eXBlLCBtZXRob2QsIHtcbiAgICAgIGJlZm9yZTogKHNlbGYsIGFyZ3MpID0+IHtcbiAgICAgICAgY29uc3QgbSA9IHNlbGYgYXMgSFRNTE1lZGlhRWxlbWVudDtcbiAgICAgICAgbWVkaWFFdmVudChgbWVkaWEuJHttZXRob2R9KClgLCB7IG1lZGlhOiBtZWRpYUlkKG0pLCBhcmdzLCAuLi5tZWRpYVN1bW1hcnkobSkgfSk7XG4gICAgICB9LFxuICAgIH0pO1xuICB9XG4gIGZvciAoY29uc3QgcHJvcCBvZiBbJ3BsYXliYWNrUmF0ZScsICdkZWZhdWx0UGxheWJhY2tSYXRlJywgJ2N1cnJlbnRUaW1lJywgJ3NyYycsICdwcmVzZXJ2ZXNQaXRjaCcsICd2b2x1bWUnLCAnbXV0ZWQnXSkge1xuICAgIHdyYXBTZXR0ZXIoSFRNTE1lZGlhRWxlbWVudC5wcm90b3R5cGUsIHByb3AsIChzZWxmLCB2YWx1ZSkgPT4ge1xuICAgICAgY29uc3QgbSA9IHNlbGYgYXMgSFRNTE1lZGlhRWxlbWVudDtcbiAgICAgIG1lZGlhRXZlbnQoYG1lZGlhLnNldC4ke3Byb3B9YCwgeyBtZWRpYTogbWVkaWFJZChtKSwgdmFsdWU6IHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyB2YWx1ZS5zbGljZSgwLCAzMDApIDogdmFsdWUsIGJlZm9yZTogbWVkaWFTdW1tYXJ5KG0pIH0pO1xuICAgIH0pO1xuICB9XG5cbiAgLy8gLS0tIENsb2NrIHNhbXBsZXMgYXQgMTAgSHpcbiAgd2luZG93LnNldEludGVydmFsKCgpID0+IHtcbiAgICBpZiAoKGNvbnRleHRzLmxlbmd0aCA9PT0gMCAmJiBtZWRpYS5sZW5ndGggPT09IDApIHx8IHN0YXRlLmNsb2NrU2FtcGxlcy5sZW5ndGggPj0gU0FNUExFX0NBUCkgcmV0dXJuO1xuICAgIHN0YXRlLmNsb2NrU2FtcGxlcy5wdXNoKHtcbiAgICAgIHQ6IE1hdGgucm91bmQocGVyZm9ybWFuY2UudGltZU9yaWdpbiArIHBlcmZvcm1hbmNlLm5vdygpKSxcbiAgICAgIGN0eDogY29udGV4dHMubWFwKChjKSA9PiBbcm91bmQoYy5jdXJyZW50VGltZSksIGMuc3RhdGVdKSxcbiAgICAgIG1lZGlhOiBtZWRpYS5tYXAoKG0pID0+IFtyb3VuZChtLmN1cnJlbnRUaW1lKSwgbS5wYXVzZWQsIG0ucGxheWJhY2tSYXRlXSksXG4gICAgfSk7XG4gIH0sIFNBTVBMRV9JTlRFUlZBTF9NUyk7XG5cbiAgcmV0dXJuIHtcbiAgICBkZXNjcmliZTogKCkgPT4gKHtcbiAgICAgIGNvbnRleHRzOiBjb250ZXh0cy5tYXAoKGMsIGkpID0+ICh7XG4gICAgICAgIGN0eDogaSxcbiAgICAgICAgdHlwZTogYy5jb25zdHJ1Y3Rvci5uYW1lLFxuICAgICAgICBzYW1wbGVSYXRlOiBjLnNhbXBsZVJhdGUsXG4gICAgICAgIHN0YXRlOiBjLnN0YXRlLFxuICAgICAgICBjdXJyZW50VGltZTogcm91bmQoYy5jdXJyZW50VGltZSksXG4gICAgICAgIGJhc2VMYXRlbmN5OiAoYyBhcyBBdWRpb0NvbnRleHQpLmJhc2VMYXRlbmN5LFxuICAgICAgICBvdXRwdXRMYXRlbmN5OiAoYyBhcyBBdWRpb0NvbnRleHQpLm91dHB1dExhdGVuY3ksXG4gICAgICB9KSksXG4gICAgICBtZWRpYTogbWVkaWEubWFwKChtLCBpKSA9PiAoeyBtZWRpYTogaSwgdGFnOiBtLnRhZ05hbWUsIC4uLm1lZGlhU3VtbWFyeShtKSB9KSksXG4gICAgICBjbG9ja1NhbXBsZUZvcm1hdDogJ2N0eDogW2N1cnJlbnRUaW1lLCBzdGF0ZV0gcGVyIGNvbnRleHQ7IG1lZGlhOiBbY3VycmVudFRpbWUsIHBhdXNlZCwgcGxheWJhY2tSYXRlXSBwZXIgZWxlbWVudCcsXG4gICAgfSksXG4gIH07XG59XG4iLCAiLy8gRE9NIHNpZGUgb2YgdGhlIHByb2JlOiB3aGljaCBlbGVtZW50cyBjaGFuZ2UgZHVyaW5nIHBsYXliYWNrIChmaW5kcyB0aGUgY3Vyc29yKSxcbi8vIHdoYXQgdGhlIHVzZXIgY2xpY2tlZCAoZmluZHMgVUcncyBjb250cm9scyksIHdoYXQgaXMgb24gdGhlIHBhZ2UsIGFuZCB3aGF0IHRoZVxuLy8gZnJvbnQtZW5kIGZyYW1ld29yayBrbm93cyBhYm91dCB0aGUgcGxheWVyIGNvbXBvbmVudHMuXG5cbmltcG9ydCB0eXBlIHsgUHJvYmVTdGF0ZSB9IGZyb20gJy4vc3RhdGUnO1xuaW1wb3J0IHsgZGVzY3JpYmUsIGlzSW50ZXJlc3RpbmdLZXksIHNlbGVjdG9yUGF0aCwgd2FsbE1zIH0gZnJvbSAnLi91dGlsJztcblxuY29uc3QgT1VSX0hPU1QgPSAnVUdQQS1ST09UJztcbmNvbnN0IE1VVEFUSU9OX0tFWV9DQVAgPSAxNTAwO1xuXG5pbnRlcmZhY2UgTXV0YXRpb25TdGF0IHtcbiAgY291bnQ6IG51bWJlcjtcbiAgZmlyc3RNczogbnVtYmVyO1xuICBsYXN0TXM6IG51bWJlcjtcbiAgdmFsdWVzOiBzdHJpbmdbXTtcbiAgdGFyZ2V0OiBXZWFrUmVmPEVsZW1lbnQ+IHwgbnVsbDtcbn1cblxuZXhwb3J0IGNsYXNzIERvbVJlY29yZGVyIHtcbiAgcHJpdmF0ZSByZWFkb25seSBzdGF0cyA9IG5ldyBNYXA8c3RyaW5nLCBNdXRhdGlvblN0YXQ+KCk7XG4gIHByaXZhdGUgcmVhZG9ubHkgcGVyU2Vjb25kID0gbmV3IE1hcDxudW1iZXIsIG51bWJlcj4oKTtcbiAgcHJpdmF0ZSBvYnNlcnZlZEZyb21NczogbnVtYmVyIHwgbnVsbCA9IG51bGw7XG5cbiAgY29uc3RydWN0b3IocHJpdmF0ZSByZWFkb25seSBzdGF0ZTogUHJvYmVTdGF0ZSkge31cblxuICAvKiogU3RhcnRzIGNvdW50aW5nIERPTSBjaGFuZ2VzLiBDYWxsIG9uY2UgdGhlIHBhZ2UgaGFzIGxvYWRlZCwgc28gc3RhcnQtdXAgbm9pc2UgaXMgc2tpcHBlZC4gKi9cbiAgb2JzZXJ2ZSgpOiB2b2lkIHtcbiAgICB0aGlzLm9ic2VydmVkRnJvbU1zID0gd2FsbE1zKCk7XG4gICAgbmV3IE11dGF0aW9uT2JzZXJ2ZXIoKGxpc3QpID0+IHtcbiAgICAgIGZvciAoY29uc3QgbSBvZiBsaXN0KSB0aGlzLm9uTXV0YXRpb24obSk7XG4gICAgfSkub2JzZXJ2ZShkb2N1bWVudC5kb2N1bWVudEVsZW1lbnQsIHsgc3VidHJlZTogdHJ1ZSwgYXR0cmlidXRlczogdHJ1ZSwgY2hpbGRMaXN0OiB0cnVlLCBjaGFyYWN0ZXJEYXRhOiB0cnVlIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSBvbk11dGF0aW9uKG06IE11dGF0aW9uUmVjb3JkKTogdm9pZCB7XG4gICAgY29uc3QgdGFyZ2V0ID0gbS50YXJnZXQgaW5zdGFuY2VvZiBFbGVtZW50ID8gbS50YXJnZXQgOiBtLnRhcmdldC5wYXJlbnRFbGVtZW50O1xuICAgIGlmICghdGFyZ2V0IHx8IHRhcmdldC5jbG9zZXN0KE9VUl9IT1NULnRvTG93ZXJDYXNlKCkpKSByZXR1cm47XG4gICAgdGhpcy5zdGF0ZS5jb3VudHMuZG9tQ2hhbmdlcysrO1xuICAgIGNvbnN0IHNlY29uZCA9IE1hdGguZmxvb3IoKHdhbGxNcygpIC0gdGhpcy5zdGF0ZS5zdGFydGVkTXMpIC8gMTAwMCk7XG4gICAgdGhpcy5wZXJTZWNvbmQuc2V0KHNlY29uZCwgKHRoaXMucGVyU2Vjb25kLmdldChzZWNvbmQpID8/IDApICsgMSk7XG5cbiAgICBjb25zdCBrZXkgPSBgJHttLnR5cGV9JHttLmF0dHJpYnV0ZU5hbWUgPyBgOiR7bS5hdHRyaWJ1dGVOYW1lfWAgOiAnJ30gQCAke3NlbGVjdG9yUGF0aCh0YXJnZXQpfWA7XG4gICAgbGV0IHN0YXQgPSB0aGlzLnN0YXRzLmdldChrZXkpO1xuICAgIGlmICghc3RhdCkge1xuICAgICAgaWYgKHRoaXMuc3RhdHMuc2l6ZSA+PSBNVVRBVElPTl9LRVlfQ0FQKSByZXR1cm47XG4gICAgICBzdGF0ID0geyBjb3VudDogMCwgZmlyc3RNczogd2FsbE1zKCksIGxhc3RNczogMCwgdmFsdWVzOiBbXSwgdGFyZ2V0OiBuZXcgV2Vha1JlZih0YXJnZXQpIH07XG4gICAgICB0aGlzLnN0YXRzLnNldChrZXksIHN0YXQpO1xuICAgIH1cbiAgICBzdGF0LmNvdW50Kys7XG4gICAgc3RhdC5sYXN0TXMgPSB3YWxsTXMoKTtcbiAgICBsZXQgdmFsdWUgPSAnJztcbiAgICBpZiAobS50eXBlID09PSAnYXR0cmlidXRlcycgJiYgbS5hdHRyaWJ1dGVOYW1lKSB2YWx1ZSA9IHRhcmdldC5nZXRBdHRyaWJ1dGUobS5hdHRyaWJ1dGVOYW1lKSA/PyAnJztcbiAgICBlbHNlIGlmIChtLnR5cGUgPT09ICdjaGFyYWN0ZXJEYXRhJykgdmFsdWUgPSBtLnRhcmdldC50ZXh0Q29udGVudCA/PyAnJztcbiAgICBlbHNlIHZhbHVlID0gYCske20uYWRkZWROb2Rlcy5sZW5ndGh9IFx1MjIxMiR7bS5yZW1vdmVkTm9kZXMubGVuZ3RofWA7XG4gICAgdmFsdWUgPSB2YWx1ZS5zbGljZSgwLCAxMjApO1xuICAgIGlmIChzdGF0LnZhbHVlc1tzdGF0LnZhbHVlcy5sZW5ndGggLSAxXSAhPT0gdmFsdWUpIHtcbiAgICAgIHN0YXQudmFsdWVzLnB1c2godmFsdWUpO1xuICAgICAgaWYgKHN0YXQudmFsdWVzLmxlbmd0aCA+IDQpIHN0YXQudmFsdWVzLnNoaWZ0KCk7XG4gICAgfVxuICB9XG5cbiAgLyoqIExvZ3MgY2xpY2tzLCBrZXkgcHJlc3NlcyBhbmQgY29udHJvbCBjaGFuZ2VzIG9uIFVHJ3MgcGFnZSAobm90IG9uIG91ciBvd24gVUkpLiAqL1xuICBsb2dJbnRlcmFjdGlvbnMoKTogdm9pZCB7XG4gICAgY29uc3QgaGFuZGxlciA9IChlOiBFdmVudCk6IHZvaWQgPT4ge1xuICAgICAgdHJ5IHtcbiAgICAgICAgY29uc3QgcGF0aCA9IGUuY29tcG9zZWRQYXRoKCk7XG4gICAgICAgIGlmIChwYXRoLnNvbWUoKG4pID0+IG4gaW5zdGFuY2VvZiBFbGVtZW50ICYmIG4udGFnTmFtZSA9PT0gT1VSX0hPU1QpKSByZXR1cm47XG4gICAgICAgIGNvbnN0IHRhcmdldCA9IHBhdGhbMF0gaW5zdGFuY2VvZiBFbGVtZW50ID8gcGF0aFswXSA6IG51bGw7XG4gICAgICAgIGNvbnN0IGNvbnRyb2wgPSB0YXJnZXQ/LmNsb3Nlc3QoJ2J1dHRvbiwgW3JvbGU9YnV0dG9uXSwgW3JvbGU9c2xpZGVyXSwgW3JvbGU9bWVudWl0ZW1dLCBbcm9sZT1vcHRpb25dLCBhLCBzZWxlY3QsIGlucHV0LCBsYWJlbCcpID8/IHRhcmdldDtcbiAgICAgICAgdGhpcy5zdGF0ZS5jb3VudHMuaW50ZXJhY3Rpb25zKys7XG4gICAgICAgIHRoaXMuc3RhdGUucmVjb3JkKHRoaXMuc3RhdGUuaW50ZXJhY3Rpb25zLCBlLnR5cGUsIHtcbiAgICAgICAgICBjb2RlOiBlIGluc3RhbmNlb2YgS2V5Ym9hcmRFdmVudCA/IGUuY29kZSA6IHVuZGVmaW5lZCxcbiAgICAgICAgICB0YXJnZXQ6IHNlbGVjdG9yUGF0aCh0YXJnZXQpLFxuICAgICAgICAgIGNvbnRyb2w6IGNvbnRyb2wgJiYgY29udHJvbCAhPT0gdGFyZ2V0ID8gc2VsZWN0b3JQYXRoKGNvbnRyb2wpIDogdW5kZWZpbmVkLFxuICAgICAgICAgIHRleHQ6IChjb250cm9sPy50ZXh0Q29udGVudCA/PyAnJykucmVwbGFjZSgvXFxzKy9nLCAnICcpLnRyaW0oKS5zbGljZSgwLCA2MCksXG4gICAgICAgICAgYXJpYTogY29udHJvbD8uZ2V0QXR0cmlidXRlKCdhcmlhLWxhYmVsJykgPz8gdW5kZWZpbmVkLFxuICAgICAgICAgIHRpdGxlOiBjb250cm9sPy5nZXRBdHRyaWJ1dGUoJ3RpdGxlJykgPz8gdW5kZWZpbmVkLFxuICAgICAgICAgIHZhbHVlOiBjb250cm9sIGluc3RhbmNlb2YgSFRNTElucHV0RWxlbWVudCB8fCBjb250cm9sIGluc3RhbmNlb2YgSFRNTFNlbGVjdEVsZW1lbnQgPyBjb250cm9sLnZhbHVlIDogdW5kZWZpbmVkLFxuICAgICAgICB9KTtcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICAvKiBuZXZlciBicmVhayB0aGUgcGFnZSAqL1xuICAgICAgfVxuICAgIH07XG4gICAgZm9yIChjb25zdCB0eXBlIG9mIFsnY2xpY2snLCAna2V5ZG93bicsICdjaGFuZ2UnXSkgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIodHlwZSwgaGFuZGxlciwgeyBjYXB0dXJlOiB0cnVlLCBwYXNzaXZlOiB0cnVlIH0pO1xuICB9XG5cbiAgLyoqIFRoZSBtb3N0LWNoYW5nZWQgZWxlbWVudHM6IHRoZSBwbGF5YmFjayBjdXJzb3IgaXMgdXN1YWxseSBhbW9uZyB0aGVtLiAqL1xuICB0b3BNdXRhdGlvbnMobGltaXQgPSAzMDApOiB1bmtub3duW10ge1xuICAgIHJldHVybiBbLi4udGhpcy5zdGF0c11cbiAgICAgIC5zb3J0KChhLCBiKSA9PiBiWzFdLmNvdW50IC0gYVsxXS5jb3VudClcbiAgICAgIC5zbGljZSgwLCBsaW1pdClcbiAgICAgIC5tYXAoKFtjaGFuZ2UsIHNdKSA9PiAoeyBjaGFuZ2UsIGNvdW50OiBzLmNvdW50LCBmaXJzdE1zOiBNYXRoLnJvdW5kKHMuZmlyc3RNcyksIGxhc3RNczogTWF0aC5yb3VuZChzLmxhc3RNcyksIGxhc3RWYWx1ZXM6IHMudmFsdWVzIH0pKTtcbiAgfVxuXG4gIHRvcFRhcmdldHMobGltaXQ6IG51bWJlcik6IEVsZW1lbnRbXSB7XG4gICAgY29uc3Qgb3V0OiBFbGVtZW50W10gPSBbXTtcbiAgICBmb3IgKGNvbnN0IFssIHNdIG9mIFsuLi50aGlzLnN0YXRzXS5zb3J0KChhLCBiKSA9PiBiWzFdLmNvdW50IC0gYVsxXS5jb3VudCkpIHtcbiAgICAgIGNvbnN0IGVsID0gcy50YXJnZXQ/LmRlcmVmKCk7XG4gICAgICBpZiAoZWwgJiYgZWwuaXNDb25uZWN0ZWQgJiYgIW91dC5pbmNsdWRlcyhlbCkpIG91dC5wdXNoKGVsKTtcbiAgICAgIGlmIChvdXQubGVuZ3RoID49IGxpbWl0KSBicmVhaztcbiAgICB9XG4gICAgcmV0dXJuIG91dDtcbiAgfVxuXG4gIHN1bW1hcnkoKTogdW5rbm93biB7XG4gICAgcmV0dXJuIHtcbiAgICAgIG9ic2VydmVkRnJvbU1zOiB0aGlzLm9ic2VydmVkRnJvbU1zICYmIE1hdGgucm91bmQodGhpcy5vYnNlcnZlZEZyb21NcyksXG4gICAgICBwZXJTZWNvbmRTaW5jZVN0YXJ0OiBbLi4udGhpcy5wZXJTZWNvbmRdLnNvcnQoKGEsIGIpID0+IGFbMF0gLSBiWzBdKSxcbiAgICAgIG11dGF0aW9uczogdGhpcy50b3BNdXRhdGlvbnMoKSxcbiAgICB9O1xuICB9XG59XG5cbi8qKiBTdGF0aWMgcGljdHVyZSBvZiB0aGUgcGFnZSBhdCBzYXZlIHRpbWUuICovXG5leHBvcnQgZnVuY3Rpb24gZG9tSW52ZW50b3J5KCk6IHVua25vd24ge1xuICBjb25zdCByZWN0ID0gKGVsOiBFbGVtZW50KSA9PiB7XG4gICAgY29uc3QgciA9IGVsLmdldEJvdW5kaW5nQ2xpZW50UmVjdCgpO1xuICAgIHJldHVybiB7IHc6IE1hdGgucm91bmQoci53aWR0aCksIGg6IE1hdGgucm91bmQoci5oZWlnaHQpIH07XG4gIH07XG4gIGNvbnN0IHN2Z3MgPSBbLi4uZG9jdW1lbnQucXVlcnlTZWxlY3RvckFsbCgnc3ZnJyldO1xuICByZXR1cm4ge1xuICAgIHVybDogbG9jYXRpb24uaHJlZixcbiAgICB0aXRsZTogZG9jdW1lbnQudGl0bGUsXG4gICAgaHRtbENsYXNzOiBkb2N1bWVudC5kb2N1bWVudEVsZW1lbnQuY2xhc3NOYW1lLFxuICAgIGJvZHlDbGFzczogZG9jdW1lbnQuYm9keT8uY2xhc3NOYW1lID8/ICcnLFxuICAgIGNhbnZhc2VzOiBbLi4uZG9jdW1lbnQucXVlcnlTZWxlY3RvckFsbCgnY2FudmFzJyldLnNsaWNlKDAsIDMwKS5tYXAoKGMpID0+ICh7IHBhdGg6IHNlbGVjdG9yUGF0aChjKSwgd2lkdGg6IGMud2lkdGgsIGhlaWdodDogYy5oZWlnaHQsIGNzczogcmVjdChjKSB9KSksXG4gICAgc3ZnQ291bnQ6IHN2Z3MubGVuZ3RoLFxuICAgIGxhcmdlc3RTdmdzOiBzdmdzXG4gICAgICAubWFwKChzKSA9PiAoeyBlbDogcywgYXJlYTogcmVjdChzKS53ICogcmVjdChzKS5oIH0pKVxuICAgICAgLnNvcnQoKGEsIGIpID0+IGIuYXJlYSAtIGEuYXJlYSlcbiAgICAgIC5zbGljZSgwLCA4KVxuICAgICAgLm1hcCgoeyBlbCB9KSA9PiAoeyBwYXRoOiBzZWxlY3RvclBhdGgoZWwpLCBjc3M6IHJlY3QoZWwpLCBkZXNjZW5kYW50czogZWwuZ2V0RWxlbWVudHNCeVRhZ05hbWUoJyonKS5sZW5ndGggfSkpLFxuICAgIG1lZGlhSW5Eb206IFsuLi5kb2N1bWVudC5xdWVyeVNlbGVjdG9yQWxsKCdhdWRpbywgdmlkZW8nKV0ubWFwKChtKSA9PiAoeyBwYXRoOiBzZWxlY3RvclBhdGgobSksIHNyYzogKChtIGFzIEhUTUxNZWRpYUVsZW1lbnQpLmN1cnJlbnRTcmMgfHwgJycpLnNsaWNlKDAsIDMwMCkgfSkpLFxuICAgIGlmcmFtZXM6IFsuLi5kb2N1bWVudC5xdWVyeVNlbGVjdG9yQWxsKCdpZnJhbWUnKV0ubWFwKChmKSA9PiBmLnNyYy5zbGljZSgwLCAzMDApKSxcbiAgICBzY3JpcHRzOiBbLi4uZG9jdW1lbnQuc2NyaXB0c10ubWFwKChzKSA9PiBzLnNyYyB8fCBgKGlubGluZSwgJHtzLnRleHQubGVuZ3RofSBjaGFycylgKSxcbiAgICByZXNvdXJjZXM6IHBlcmZvcm1hbmNlLmdldEVudHJpZXNCeVR5cGUoJ3Jlc291cmNlJykubWFwKChyKSA9PiB7XG4gICAgICBjb25zdCBlID0gciBhcyBQZXJmb3JtYW5jZVJlc291cmNlVGltaW5nO1xuICAgICAgcmV0dXJuIHsgbmFtZTogZS5uYW1lLnNsaWNlKDAsIDMwMCksIHR5cGU6IGUuaW5pdGlhdG9yVHlwZSwga2I6IE1hdGgucm91bmQoZS50cmFuc2ZlclNpemUgLyAxMDI0KSwgc3RhcnRNczogTWF0aC5yb3VuZChlLnN0YXJ0VGltZSksIGR1ck1zOiBNYXRoLnJvdW5kKGUuZHVyYXRpb24pIH07XG4gICAgfSksXG4gICAgcGFnZVN0b3JlOiByZWFkUGFnZVN0b3JlKCksXG4gIH07XG59XG5cbi8qKiBVRydzIHBhZ2UgZGF0YTogdGhlIG9sZCBgLmpzLXN0b3JlYCBkYXRhLWNvbnRlbnQsIG9yIChzaW5jZSAyMDI2KSB3aW5kb3cuVUdBUFAuc3RvcmUuICovXG5leHBvcnQgZnVuY3Rpb24gcmVhZFBhZ2VTdG9yZSgpOiB1bmtub3duIHtcbiAgY29uc3QgcmF3ID0gZG9jdW1lbnQucXVlcnlTZWxlY3RvcignLmpzLXN0b3JlJyk/LmdldEF0dHJpYnV0ZSgnZGF0YS1jb250ZW50Jyk7XG4gIGlmICghcmF3KSByZXR1cm4gKHdpbmRvdyBhcyB1bmtub3duIGFzIHsgVUdBUFA/OiB7IHN0b3JlPzogdW5rbm93biB9IH0pLlVHQVBQPy5zdG9yZSA/PyBudWxsO1xuICB0cnkge1xuICAgIHJldHVybiBKU09OLnBhcnNlKHJhdykgYXMgdW5rbm93bjtcbiAgfSBjYXRjaCB7XG4gICAgcmV0dXJuIHsgcGFyc2VFcnJvcjogdHJ1ZSwgbGVuZ3RoOiByYXcubGVuZ3RoIH07XG4gIH1cbn1cblxuY29uc3QgQ09OVFJPTF9URVhUX1JFID0gL3BsYXl8cGF1c2V8c3RvcHxzcGVlZHx0ZW1wb3xsb29wfG1ldHJvbm9tZXxjb3VudHxyZXdpbmR8Zm9yd2FyZHxtdXRlfHZvbHVtZXxiYWNraW5nfGx5cmljL2k7XG5jb25zdCBQTEFZRVJJU0hfQ0xBU1NfUkUgPSAvY3Vyc29yfHBsYXllcnxwbGF5YmFja3xub3RhdGlvbnxzY29yZXxzdGFmZnx0YWItP3ZpZXd8dGFibGF0dXJlfGx5cmljL2k7XG5cbi8qKiBGcm9udC1lbmQgZnJhbWV3b3JrIGludGVybmFscyBiZWhpbmQgdGhlIHBsYXllcidzIGVsZW1lbnRzLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHByb2JlRnJhbWV3b3Jrcyhkb206IERvbVJlY29yZGVyKTogdW5rbm93biB7XG4gIGNvbnN0IGNhbmRpZGF0ZXMgPSBuZXcgTWFwPEVsZW1lbnQsIHN0cmluZz4oKTtcbiAgZm9yIChjb25zdCBlbCBvZiBkb20udG9wVGFyZ2V0cygxNSkpIGNhbmRpZGF0ZXMuc2V0KGVsLCAnZnJlcXVlbnRseSBjaGFuZ2VkIGR1cmluZyBwbGF5YmFjaycpO1xuICBmb3IgKGNvbnN0IGVsIG9mIGRvY3VtZW50LnF1ZXJ5U2VsZWN0b3JBbGwoJ2J1dHRvbiwgW3JvbGU9YnV0dG9uXSwgW3JvbGU9c2xpZGVyXSwgc2VsZWN0LCBpbnB1dFt0eXBlPXJhbmdlXScpKSB7XG4gICAgaWYgKGNhbmRpZGF0ZXMuc2l6ZSA+PSA0NSkgYnJlYWs7XG4gICAgY29uc3QgbGFiZWwgPSBgJHtlbC50ZXh0Q29udGVudCA/PyAnJ30gJHtlbC5nZXRBdHRyaWJ1dGUoJ2FyaWEtbGFiZWwnKSA/PyAnJ30gJHtlbC5nZXRBdHRyaWJ1dGUoJ3RpdGxlJykgPz8gJyd9YDtcbiAgICBpZiAoQ09OVFJPTF9URVhUX1JFLnRlc3QobGFiZWwpICYmICFjYW5kaWRhdGVzLmhhcyhlbCkpIGNhbmRpZGF0ZXMuc2V0KGVsLCAnY29udHJvbCcpO1xuICB9XG4gIGZvciAoY29uc3QgZWwgb2YgZG9jdW1lbnQucXVlcnlTZWxlY3RvckFsbCgnW2NsYXNzXSwgW2lkXScpKSB7XG4gICAgaWYgKGNhbmRpZGF0ZXMuc2l6ZSA+PSA3MCkgYnJlYWs7XG4gICAgaWYgKFBMQVlFUklTSF9DTEFTU19SRS50ZXN0KGAke2VsLmdldEF0dHJpYnV0ZSgnY2xhc3MnKSA/PyAnJ30gJHtlbC5pZH1gKSAmJiAhY2FuZGlkYXRlcy5oYXMoZWwpKSBjYW5kaWRhdGVzLnNldChlbCwgJ3BsYXllci1saWtlIGNsYXNzIG9yIGlkJyk7XG4gIH1cblxuICBjb25zdCBhbnlFbCA9IGRvY3VtZW50LnF1ZXJ5U2VsZWN0b3IoJ2JvZHkgKicpO1xuICBjb25zdCBrZXlzT2YgPSAoZWw6IEVsZW1lbnQgfCBudWxsKSA9PiAoZWwgPyBPYmplY3Qua2V5cyhlbCkgOiBbXSk7XG4gIHJldHVybiB7XG4gICAgZGV0ZWN0ZWQ6IHtcbiAgICAgIHJlYWN0OiBrZXlzT2YoYW55RWwpLnNvbWUoKGspID0+IGsuc3RhcnRzV2l0aCgnX19yZWFjdCcpKSB8fCBbLi4uY2FuZGlkYXRlcy5rZXlzKCldLnNvbWUoKGVsKSA9PiBrZXlzT2YoZWwpLnNvbWUoKGspID0+IGsuc3RhcnRzV2l0aCgnX19yZWFjdCcpKSksXG4gICAgICB2dWUyOiBbLi4uY2FuZGlkYXRlcy5rZXlzKCldLnNvbWUoKGVsKSA9PiAnX192dWVfXycgaW4gZWwpLFxuICAgICAgdnVlMzogWy4uLmNhbmRpZGF0ZXMua2V5cygpXS5zb21lKChlbCkgPT4gJ19fdnVlUGFyZW50Q29tcG9uZW50JyBpbiBlbCksXG4gICAgICBzdmVsdGU6IFsuLi5jYW5kaWRhdGVzLmtleXMoKV0uc29tZSgoZWwpID0+ICdfX3N2ZWx0ZV9tZXRhJyBpbiBlbCksXG4gICAgICBhbmd1bGFyOiBbLi4uY2FuZGlkYXRlcy5rZXlzKCldLnNvbWUoKGVsKSA9PiAnX19uZ0NvbnRleHRfXycgaW4gZWwpLFxuICAgIH0sXG4gICAgZWxlbWVudHM6IFsuLi5jYW5kaWRhdGVzXS5tYXAoKFtlbCwgcmVhc29uXSkgPT4gKHtcbiAgICAgIHJlYXNvbixcbiAgICAgIHBhdGg6IHNlbGVjdG9yUGF0aChlbCwgOCksXG4gICAgICB0ZXh0OiAoZWwudGV4dENvbnRlbnQgPz8gJycpLnJlcGxhY2UoL1xccysvZywgJyAnKS50cmltKCkuc2xpY2UoMCwgNjApLFxuICAgICAgYXJpYTogZWwuZ2V0QXR0cmlidXRlKCdhcmlhLWxhYmVsJykgPz8gdW5kZWZpbmVkLFxuICAgICAgcmVhY3Q6IHJlYWN0Q2hhaW4oZWwpLFxuICAgICAgdnVlOiB2dWVJbmZvKGVsKSxcbiAgICB9KSksXG4gIH07XG59XG5cbmludGVyZmFjZSBGaWJlciB7XG4gIHR5cGU6IHVua25vd247XG4gIG1lbW9pemVkUHJvcHM6IHVua25vd247XG4gIG1lbW9pemVkU3RhdGU6IHVua25vd247XG4gIHN0YXRlTm9kZTogdW5rbm93bjtcbiAgcmV0dXJuOiBGaWJlciB8IG51bGw7XG59XG5cbmZ1bmN0aW9uIHJlYWN0Q2hhaW4oZWw6IEVsZW1lbnQpOiB1bmtub3duW10gfCB1bmRlZmluZWQge1xuICBjb25zdCBrZXkgPSBPYmplY3Qua2V5cyhlbCkuZmluZCgoaykgPT4gay5zdGFydHNXaXRoKCdfX3JlYWN0RmliZXIkJykgfHwgay5zdGFydHNXaXRoKCdfX3JlYWN0SW50ZXJuYWxJbnN0YW5jZSQnKSk7XG4gIGlmICgha2V5KSByZXR1cm4gdW5kZWZpbmVkO1xuICBjb25zdCBjaGFpbjogdW5rbm93bltdID0gW107XG4gIGxldCBmaWJlciA9IChlbCBhcyB1bmtub3duIGFzIFJlY29yZDxzdHJpbmcsIEZpYmVyIHwgdW5kZWZpbmVkPilba2V5XSA/PyBudWxsO1xuICBmb3IgKGxldCBkZXB0aCA9IDA7IGZpYmVyICYmIGRlcHRoIDwgNDAgJiYgY2hhaW4ubGVuZ3RoIDwgMjA7IGRlcHRoKyssIGZpYmVyID0gZmliZXIucmV0dXJuKSB7XG4gICAgaWYgKHR5cGVvZiBmaWJlci50eXBlID09PSAnc3RyaW5nJyB8fCAhZmliZXIudHlwZSkgY29udGludWU7IC8vIGhvc3QgZWxlbWVudHMgYW5kIHJvb3RzXG4gICAgY29uc3QgdHlwZSA9IGZpYmVyLnR5cGUgYXMgeyBkaXNwbGF5TmFtZT86IHN0cmluZzsgbmFtZT86IHN0cmluZyB9O1xuICAgIGNvbnN0IHByb3BzID0gZmliZXIubWVtb2l6ZWRQcm9wcyAmJiB0eXBlb2YgZmliZXIubWVtb2l6ZWRQcm9wcyA9PT0gJ29iamVjdCcgPyAoZmliZXIubWVtb2l6ZWRQcm9wcyBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fTtcbiAgICBjb25zdCBwcm9wS2V5cyA9IE9iamVjdC5rZXlzKHByb3BzKTtcbiAgICBjb25zdCBpbnRlcmVzdGluZzogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHt9O1xuICAgIGZvciAoY29uc3QgayBvZiBwcm9wS2V5cykgaWYgKGlzSW50ZXJlc3RpbmdLZXkoaykpIGludGVyZXN0aW5nW2tdID0gZGVzY3JpYmUocHJvcHNba10pO1xuICAgIGNoYWluLnB1c2goe1xuICAgICAgZGVwdGgsXG4gICAgICBuYW1lOiB0eXBlLmRpc3BsYXlOYW1lIHx8IHR5cGUubmFtZSB8fCAnKGFub255bW91cyknLFxuICAgICAgcHJvcEtleXM6IHByb3BLZXlzLnNsaWNlKDAsIDMwKSxcbiAgICAgIGludGVyZXN0aW5nUHJvcHM6IGludGVyZXN0aW5nLFxuICAgICAgaG9va3M6IGhvb2tWYWx1ZXMoZmliZXIubWVtb2l6ZWRTdGF0ZSksXG4gICAgICBjbGFzc1N0YXRlOiBjbGFzc1N0YXRlKGZpYmVyLnN0YXRlTm9kZSksXG4gICAgfSk7XG4gIH1cbiAgcmV0dXJuIGNoYWluO1xufVxuXG4vKiogRnVuY3Rpb24gY29tcG9uZW50cyBrZWVwIGhvb2sgc3RhdGUgYXMgYSBsaW5rZWQgbGlzdCBvbiBtZW1vaXplZFN0YXRlLiAqL1xuZnVuY3Rpb24gaG9va1ZhbHVlcyhzdGF0ZTogdW5rbm93bik6IHN0cmluZ1tdIHwgdW5kZWZpbmVkIHtcbiAgY29uc3Qgb3V0OiBzdHJpbmdbXSA9IFtdO1xuICBsZXQgaG9vayA9IHN0YXRlIGFzIHsgbWVtb2l6ZWRTdGF0ZT86IHVua25vd247IG5leHQ/OiB1bmtub3duIH0gfCBudWxsO1xuICBpZiAoIWhvb2sgfHwgdHlwZW9mIGhvb2sgIT09ICdvYmplY3QnIHx8ICEoJ25leHQnIGluIGhvb2spKSByZXR1cm4gdW5kZWZpbmVkO1xuICBmb3IgKGxldCBpID0gMDsgaG9vayAmJiBpIDwgMjA7IGkrKywgaG9vayA9IGhvb2submV4dCBhcyB0eXBlb2YgaG9vaykgb3V0LnB1c2goZGVzY3JpYmUoaG9vay5tZW1vaXplZFN0YXRlLCA2MCkpO1xuICByZXR1cm4gb3V0O1xufVxuXG5mdW5jdGlvbiBjbGFzc1N0YXRlKHN0YXRlTm9kZTogdW5rbm93bik6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gfCB1bmRlZmluZWQge1xuICBjb25zdCBzdGF0ZSA9IChzdGF0ZU5vZGUgYXMgeyBzdGF0ZT86IHVua25vd24gfSB8IG51bGwpPy5zdGF0ZTtcbiAgaWYgKCFzdGF0ZSB8fCB0eXBlb2Ygc3RhdGUgIT09ICdvYmplY3QnIHx8IHN0YXRlTm9kZSBpbnN0YW5jZW9mIEVsZW1lbnQpIHJldHVybiB1bmRlZmluZWQ7XG4gIGNvbnN0IG91dDogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHt9O1xuICBmb3IgKGNvbnN0IGsgb2YgT2JqZWN0LmtleXMoc3RhdGUpLnNsaWNlKDAsIDMwKSkgb3V0W2tdID0gZGVzY3JpYmUoKHN0YXRlIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KVtrXSwgNjApO1xuICByZXR1cm4gb3V0O1xufVxuXG5mdW5jdGlvbiB2dWVJbmZvKGVsOiBFbGVtZW50KTogdW5rbm93biB7XG4gIGNvbnN0IHYyID0gKGVsIGFzIHVua25vd24gYXMgeyBfX3Z1ZV9fPzogeyAkb3B0aW9ucz86IHsgbmFtZT86IHN0cmluZyB9OyAkZGF0YT86IG9iamVjdDsgJHByb3BzPzogb2JqZWN0IH0gfSkuX192dWVfXztcbiAgaWYgKHYyKSByZXR1cm4geyB2ZXJzaW9uOiAyLCBuYW1lOiB2Mi4kb3B0aW9ucz8ubmFtZSwgZGF0YTogT2JqZWN0LmtleXModjIuJGRhdGEgPz8ge30pLnNsaWNlKDAsIDMwKSwgcHJvcHM6IE9iamVjdC5rZXlzKHYyLiRwcm9wcyA/PyB7fSkuc2xpY2UoMCwgMzApIH07XG4gIGNvbnN0IHYzID0gKGVsIGFzIHVua25vd24gYXMgeyBfX3Z1ZVBhcmVudENvbXBvbmVudD86IHsgdHlwZT86IHsgbmFtZT86IHN0cmluZzsgX19uYW1lPzogc3RyaW5nIH07IHNldHVwU3RhdGU/OiBvYmplY3Q7IHByb3BzPzogb2JqZWN0IH0gfSkuX192dWVQYXJlbnRDb21wb25lbnQ7XG4gIGlmICh2MykgcmV0dXJuIHsgdmVyc2lvbjogMywgbmFtZTogdjMudHlwZT8ubmFtZSA/PyB2My50eXBlPy5fX25hbWUsIHNldHVwU3RhdGU6IE9iamVjdC5rZXlzKHYzLnNldHVwU3RhdGUgPz8ge30pLnNsaWNlKDAsIDMwKSwgcHJvcHM6IE9iamVjdC5rZXlzKHYzLnByb3BzID8/IHt9KS5zbGljZSgwLCAzMCkgfTtcbiAgcmV0dXJuIHVuZGVmaW5lZDtcbn1cbiIsICIvLyBHbG9iYWxzIFVHJ3Mgc2NyaXB0cyBwdXQgb24gd2luZG93LCBhbmQgYSBzZWFyY2ggdGhyb3VnaCB0aGVtIChhbmQgdGhlIHBhZ2Vcbi8vIHN0b3JlKSBmb3IgdGltaW5nL3N0cnVjdHVyZS9seXJpY3Mga2V5cy5cblxuaW1wb3J0IHsgZGVzY3JpYmUsIHNlYXJjaE9iamVjdCwgdHlwZSBTZWFyY2hIaXQgfSBmcm9tICcuL3V0aWwnO1xuXG4vKiogVGhpcmQtcGFydHkgZ2xvYmFscyBub3Qgd29ydGggc2VhcmNoaW5nLiAqL1xuY29uc3QgTk9JU1lfR0xPQkFMX1JFID0gL14oZGF0YUxheWVyfGdvb2dsZV90YWd8Z29vZ2xldGFnfGd0YWd8Z2F8ZmJxfF9mYnF8cGJqc3xfX3RjZmFwaXxfX2NtcHxfX3VzcGFwaXxfX2dwcHxPbmVUcnVzdHxPcHRhbm9ufFNlbnRyeXxfX1NFTlRSWV9ffGFtcGxpdHVkZXxtaXhwYW5lbHxoanxfaGp8d2VicGFja0NodW5rfF9fUkVBQ1RfREVWVE9PTFN8X19WVUVfREVWVE9PTFN8Z3JlY2FwdGNoYXxhcHN0YWd8X2NvbXNjb3JlfENPTVNDT1JFfGNsYXJpdHl8b25lc2lnbmFsKS9pO1xuXG5leHBvcnQgZnVuY3Rpb24gbm9uU3RhbmRhcmRHbG9iYWxzKCk6IHN0cmluZ1tdIHtcbiAgY29uc3QgZnJhbWUgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdpZnJhbWUnKTtcbiAgZnJhbWUuc3R5bGUuZGlzcGxheSA9ICdub25lJztcbiAgZG9jdW1lbnQuZG9jdW1lbnRFbGVtZW50LmFwcGVuZChmcmFtZSk7XG4gIGNvbnN0IHN0YW5kYXJkID0gbmV3IFNldChPYmplY3QuZ2V0T3duUHJvcGVydHlOYW1lcyhmcmFtZS5jb250ZW50V2luZG93ID8/IHt9KSk7XG4gIGZyYW1lLnJlbW92ZSgpO1xuICByZXR1cm4gT2JqZWN0LmdldE93blByb3BlcnR5TmFtZXMod2luZG93KS5maWx0ZXIoKGspID0+ICFzdGFuZGFyZC5oYXMoaykpO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gc25hcHNob3RHbG9iYWxzKCk6IHVua25vd25bXSB7XG4gIHJldHVybiBub25TdGFuZGFyZEdsb2JhbHMoKS5tYXAoKGtleSkgPT4ge1xuICAgIGxldCB2YWx1ZTogdW5rbm93bjtcbiAgICB0cnkge1xuICAgICAgdmFsdWUgPSAod2luZG93IGFzIHVua25vd24gYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pW2tleV07XG4gICAgfSBjYXRjaCB7XG4gICAgICB2YWx1ZSA9ICcodW5yZWFkYWJsZSknO1xuICAgIH1cbiAgICByZXR1cm4geyBrZXksIHZhbHVlOiBkZXNjcmliZSh2YWx1ZSwgODApIH07XG4gIH0pO1xufVxuXG5jb25zdCBza2lwRG9tQW5kV2luZG93cyA9ICh2OiBvYmplY3QpOiBib29sZWFuID0+IHYgaW5zdGFuY2VvZiBOb2RlIHx8IHYgPT09IHdpbmRvdyB8fCB2IGluc3RhbmNlb2YgV2luZG93IHx8IHYgaW5zdGFuY2VvZiBFdmVudDtcblxuZXhwb3J0IGZ1bmN0aW9uIHNlYXJjaEdsb2JhbHMoKTogeyBoaXRzOiBTZWFyY2hIaXRbXTsgc2VhcmNoZWQ6IHN0cmluZ1tdOyB0cnVuY2F0ZWQ6IHN0cmluZ1tdIH0ge1xuICBjb25zdCBoaXRzOiBTZWFyY2hIaXRbXSA9IFtdO1xuICBjb25zdCBzZWFyY2hlZDogc3RyaW5nW10gPSBbXTtcbiAgY29uc3QgdHJ1bmNhdGVkOiBzdHJpbmdbXSA9IFtdO1xuICBmb3IgKGNvbnN0IGtleSBvZiBub25TdGFuZGFyZEdsb2JhbHMoKSkge1xuICAgIGlmIChOT0lTWV9HTE9CQUxfUkUudGVzdChrZXkpKSBjb250aW51ZTtcbiAgICBsZXQgdmFsdWU6IHVua25vd247XG4gICAgdHJ5IHtcbiAgICAgIHZhbHVlID0gKHdpbmRvdyBhcyB1bmtub3duIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KVtrZXldO1xuICAgIH0gY2F0Y2gge1xuICAgICAgY29udGludWU7XG4gICAgfVxuICAgIGlmICghdmFsdWUgfHwgKHR5cGVvZiB2YWx1ZSAhPT0gJ29iamVjdCcgJiYgdHlwZW9mIHZhbHVlICE9PSAnZnVuY3Rpb24nKSkgY29udGludWU7XG4gICAgc2VhcmNoZWQucHVzaChrZXkpO1xuICAgIGNvbnN0IHJlc3VsdCA9IHNlYXJjaE9iamVjdCh2YWx1ZSwgYHdpbmRvdy4ke2tleX1gLCB7IG1heERlcHRoOiA1LCBtYXhOb2RlczogMTVfMDAwLCBtYXhIaXRzOiAxNTAsIHNraXA6IHNraXBEb21BbmRXaW5kb3dzIH0pO1xuICAgIGhpdHMucHVzaCguLi5yZXN1bHQuaGl0cyk7XG4gICAgaWYgKHJlc3VsdC50cnVuY2F0ZWQpIHRydW5jYXRlZC5wdXNoKGtleSk7XG4gICAgaWYgKGhpdHMubGVuZ3RoID4gMTUwMCkgYnJlYWs7XG4gIH1cbiAgcmV0dXJuIHsgaGl0cywgc2VhcmNoZWQsIHRydW5jYXRlZCB9O1xufVxuXG5leHBvcnQgZnVuY3Rpb24gc2VhcmNoUGFnZVN0b3JlKHN0b3JlOiB1bmtub3duKTogeyBoaXRzOiBTZWFyY2hIaXRbXTsgdHJ1bmNhdGVkOiBib29sZWFuIH0gfCBudWxsIHtcbiAgaWYgKCFzdG9yZSkgcmV0dXJuIG51bGw7XG4gIGNvbnN0IHsgaGl0cywgdHJ1bmNhdGVkIH0gPSBzZWFyY2hPYmplY3Qoc3RvcmUsICdzdG9yZScsIHsgbWF4RGVwdGg6IDksIG1heE5vZGVzOiA2MF8wMDAsIG1heEhpdHM6IDYwMCB9KTtcbiAgcmV0dXJuIHsgaGl0cywgdHJ1bmNhdGVkIH07XG59XG4iLCAiLy8gV29ya2VycywgV2ViQXNzZW1ibHksIFNQQSBuYXZpZ2F0aW9ucyBhbmQgcGFnZSBlcnJvcnMuXG5cbmltcG9ydCB0eXBlIHsgUHJvYmVTdGF0ZSB9IGZyb20gJy4vc3RhdGUnO1xuaW1wb3J0IHsgd3JhcE1ldGhvZCB9IGZyb20gJy4vdXRpbCc7XG5cbmV4cG9ydCBmdW5jdGlvbiBpbnN0YWxsTWlzY0hvb2tzKHN0YXRlOiBQcm9iZVN0YXRlKTogdm9pZCB7XG4gIC8vIFdvcmtlcnM6IHRoZSBwbGF5ZXIgbWlnaHQga2VlcCB0aW1lIG9yIHBhcnNlIHRhYiBmaWxlcyBvZmYgdGhlIG1haW4gdGhyZWFkLlxuICBmb3IgKGNvbnN0IG5hbWUgb2YgWydXb3JrZXInLCAnU2hhcmVkV29ya2VyJ10gYXMgY29uc3QpIHtcbiAgICBjb25zdCBPcmlnaW5hbCA9IHdpbmRvd1tuYW1lXSBhcyB1bmtub3duIGFzIChuZXcgKC4uLmFyZ3M6IHVua25vd25bXSkgPT4gb2JqZWN0KSB8IHVuZGVmaW5lZDtcbiAgICBpZiAoIU9yaWdpbmFsKSBjb250aW51ZTtcbiAgICAod2luZG93IGFzIHVua25vd24gYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pW25hbWVdID0gbmV3IFByb3h5KE9yaWdpbmFsLCB7XG4gICAgICBjb25zdHJ1Y3QodGFyZ2V0LCBhcmdzLCBuZXdUYXJnZXQpIHtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICBzdGF0ZS5yZWNvcmQoc3RhdGUubWlzYywgYCR7bmFtZX0ubmV3YCwgeyB1cmw6IFN0cmluZyhhcmdzWzBdKS5zbGljZSgwLCAzMDApIH0pO1xuICAgICAgICB9IGNhdGNoIHtcbiAgICAgICAgICAvKiBpZ25vcmUgKi9cbiAgICAgICAgfVxuICAgICAgICByZXR1cm4gUmVmbGVjdC5jb25zdHJ1Y3QodGFyZ2V0LCBhcmdzLCBuZXdUYXJnZXQpIGFzIG9iamVjdDtcbiAgICAgIH0sXG4gICAgfSk7XG4gIH1cblxuICAvLyBXZWJBc3NlbWJseTogYSBjb21waWxlZCBwbGF5ZXIgZW5naW5lIG9yIGF1ZGlvIHRpbWUtc3RyZXRjaGVyIHdvdWxkIHNob3cgdXAgaGVyZS5cbiAgY29uc3Qgd2FzbSA9IFdlYkFzc2VtYmx5IGFzIHVua25vd24gYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj47XG4gIGZvciAoY29uc3QgbWV0aG9kIG9mIFsnaW5zdGFudGlhdGUnLCAnaW5zdGFudGlhdGVTdHJlYW1pbmcnLCAnY29tcGlsZScsICdjb21waWxlU3RyZWFtaW5nJ10pIHtcbiAgICBjb25zdCBvcmlnaW5hbCA9IHdhc21bbWV0aG9kXTtcbiAgICBpZiAodHlwZW9mIG9yaWdpbmFsICE9PSAnZnVuY3Rpb24nKSBjb250aW51ZTtcbiAgICB3YXNtW21ldGhvZF0gPSBmdW5jdGlvbiAodGhpczogdW5rbm93biwgLi4uYXJnczogdW5rbm93bltdKSB7XG4gICAgICB0cnkge1xuICAgICAgICBjb25zdCBzb3VyY2UgPSBhcmdzWzBdO1xuICAgICAgICBjb25zdCBkZXRhaWwgPSBzb3VyY2UgaW5zdGFuY2VvZiBSZXNwb25zZSA/IHNvdXJjZS51cmwgOiBBcnJheUJ1ZmZlci5pc1ZpZXcoc291cmNlKSB8fCBzb3VyY2UgaW5zdGFuY2VvZiBBcnJheUJ1ZmZlciA/IGAke3NvdXJjZS5ieXRlTGVuZ3RofSBieXRlc2AgOiB0eXBlb2Ygc291cmNlO1xuICAgICAgICBzdGF0ZS5yZWNvcmQoc3RhdGUubWlzYywgYFdlYkFzc2VtYmx5LiR7bWV0aG9kfWAsIHsgc291cmNlOiBTdHJpbmcoZGV0YWlsKS5zbGljZSgwLCAzMDApIH0pO1xuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIC8qIGlnbm9yZSAqL1xuICAgICAgfVxuICAgICAgcmV0dXJuIChvcmlnaW5hbCBhcyAoLi4uYTogdW5rbm93bltdKSA9PiB1bmtub3duKS5hcHBseSh0aGlzLCBhcmdzKTtcbiAgICB9O1xuICB9XG5cbiAgLy8gU1BBIG5hdmlnYXRpb24gKFExMyk6IGRvZXMgbW92aW5nIGJldHdlZW4gdGFicyByZWxvYWQgdGhlIHBhZ2U/XG4gIGNvbnN0IG9uTmF2aWdhdGUgPSAoa2luZDogc3RyaW5nKSA9PiAoX3NlbGY6IHVua25vd24sIGFyZ3M6IHVua25vd25bXSk6IHZvaWQgPT4ge1xuICAgIHN0YXRlLmNvdW50cy5uYXZpZ2F0aW9ucysrO1xuICAgIHN0YXRlLnJlY29yZChzdGF0ZS5uYXZpZ2F0aW9ucywga2luZCwgeyB1cmw6IFN0cmluZyhhcmdzWzJdID8/IGxvY2F0aW9uLmhyZWYpLnNsaWNlKDAsIDMwMCkgfSk7XG4gIH07XG4gIHdyYXBNZXRob2QoSGlzdG9yeS5wcm90b3R5cGUsICdwdXNoU3RhdGUnLCB7IGJlZm9yZTogb25OYXZpZ2F0ZSgncHVzaFN0YXRlJykgfSk7XG4gIHdyYXBNZXRob2QoSGlzdG9yeS5wcm90b3R5cGUsICdyZXBsYWNlU3RhdGUnLCB7IGJlZm9yZTogb25OYXZpZ2F0ZSgncmVwbGFjZVN0YXRlJykgfSk7XG4gIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdwb3BzdGF0ZScsICgpID0+IHtcbiAgICBzdGF0ZS5jb3VudHMubmF2aWdhdGlvbnMrKztcbiAgICBzdGF0ZS5yZWNvcmQoc3RhdGUubmF2aWdhdGlvbnMsICdwb3BzdGF0ZScsIHsgdXJsOiBsb2NhdGlvbi5ocmVmIH0pO1xuICB9KTtcblxuICAvLyBQYWdlIGVycm9yczogYWxzbyBzaG93cyB3aGV0aGVyIHRoZSBwcm9iZSBpdHNlbGYgZGlzdHVyYmVkIGFueXRoaW5nLlxuICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcignZXJyb3InLCAoZSkgPT4ge1xuICAgIHN0YXRlLmNvdW50cy5wYWdlRXJyb3JzKys7XG4gICAgc3RhdGUucmVjb3JkKHN0YXRlLnBhZ2VFcnJvcnMsICdlcnJvcicsIHsgbWVzc2FnZTogU3RyaW5nKGUubWVzc2FnZSkuc2xpY2UoMCwgMzAwKSwgc291cmNlOiBgJHtlLmZpbGVuYW1lfToke2UubGluZW5vfWAgfSk7XG4gIH0pO1xuICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcigndW5oYW5kbGVkcmVqZWN0aW9uJywgKGUpID0+IHtcbiAgICBzdGF0ZS5jb3VudHMucGFnZUVycm9ycysrO1xuICAgIHN0YXRlLnJlY29yZChzdGF0ZS5wYWdlRXJyb3JzLCAndW5oYW5kbGVkcmVqZWN0aW9uJywgeyByZWFzb246IFN0cmluZyhlLnJlYXNvbikuc2xpY2UoMCwgMzAwKSB9KTtcbiAgfSk7XG59XG4iLCAiLy8gUmVjb3JkcyBmZXRjaC9YSFIgdHJhZmZpYywga2VlcGluZyByZXNwb25zZSBib2RpZXMgb2YgZGF0YSByZXF1ZXN0cyAodGFiIGRhdGEsXG4vLyBHdWl0YXIgUHJvIGZpbGVzKSBzbyB0aGUgYWRhcHRlciBjYW4gYmUgZGVzaWduZWQgZnJvbSB0aGUgcmVhbCBmb3JtYXRzLlxuXG5pbXBvcnQgdHlwZSB7IE5ldEVudHJ5LCBQcm9iZVN0YXRlIH0gZnJvbSAnLi9zdGF0ZSc7XG5pbXBvcnQgeyBNQVhfQklOQVJZX0JPRFksIE1BWF9URVhUX0JPRFksIE1BWF9UT1RBTF9CT0RZX0JZVEVTLCBib2R5UG9saWN5LCBieXRlc1RvQmFzZTY0LCBoZWFkT2YsIHNob3J0U3RhY2ssIHdhbGxNcyB9IGZyb20gJy4vdXRpbCc7XG5cbmNvbnN0IE5FVFdPUktfQ0FQID0gMzAwMDtcblxuZXhwb3J0IGZ1bmN0aW9uIGluc3RhbGxOZXR3b3JrSG9va3Moc3RhdGU6IFByb2JlU3RhdGUpOiB2b2lkIHtcbiAgY29uc3QgYWJzb2x1dGUgPSAodXJsOiBzdHJpbmcpOiBzdHJpbmcgPT4ge1xuICAgIHRyeSB7XG4gICAgICByZXR1cm4gbmV3IFVSTCh1cmwsIGxvY2F0aW9uLmhyZWYpLmhyZWY7XG4gICAgfSBjYXRjaCB7XG4gICAgICByZXR1cm4gdXJsO1xuICAgIH1cbiAgfTtcblxuICBjb25zdCBuZXdFbnRyeSA9IChhcGk6IE5ldEVudHJ5WydhcGknXSwgbWV0aG9kOiBzdHJpbmcsIHVybDogc3RyaW5nKTogTmV0RW50cnkgPT4ge1xuICAgIGNvbnN0IGVudHJ5OiBOZXRFbnRyeSA9IHsgaWQ6IHN0YXRlLmNvdW50cy5yZXF1ZXN0cyArIDEsIGFwaSwgbWV0aG9kOiBtZXRob2QudG9VcHBlckNhc2UoKSwgdXJsOiBhYnNvbHV0ZSh1cmwpLCBzdGFydE1zOiB3YWxsTXMoKSwgc3RhY2s6IHNob3J0U3RhY2soNCkgfTtcbiAgICBzdGF0ZS5jb3VudHMucmVxdWVzdHMrKztcbiAgICBpZiAoc3RhdGUubmV0d29yay5sZW5ndGggPCBORVRXT1JLX0NBUCkgc3RhdGUubmV0d29yay5wdXNoKGVudHJ5KTtcbiAgICByZXR1cm4gZW50cnk7XG4gIH07XG5cbiAgY29uc3Qga2VlcFRleHQgPSAoZW50cnk6IE5ldEVudHJ5LCB0ZXh0OiBzdHJpbmcpOiB2b2lkID0+IHtcbiAgICBlbnRyeS5zaXplID0gdGV4dC5sZW5ndGg7XG4gICAgaWYgKHRleHQubGVuZ3RoID4gTUFYX1RFWFRfQk9EWSB8fCBzdGF0ZS5jb3VudHMuYm9keUJ5dGVzICsgdGV4dC5sZW5ndGggPiBNQVhfVE9UQUxfQk9EWV9CWVRFUykge1xuICAgICAgZW50cnkubm90ZSA9ICdib2R5IG5vdCBrZXB0IChzaXplIGNhcCknO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBlbnRyeS5ib2R5ID0gdGV4dDtcbiAgICBlbnRyeS5ib2R5RW5jb2RpbmcgPSAndGV4dCc7XG4gICAgc3RhdGUuY291bnRzLmJvZHlCeXRlcyArPSB0ZXh0Lmxlbmd0aDtcbiAgICBzdGF0ZS5jb3VudHMuYm9kaWVzKys7XG4gIH07XG5cbiAgY29uc3Qga2VlcEJpbmFyeSA9IChlbnRyeTogTmV0RW50cnksIGJ1ZmZlcjogQXJyYXlCdWZmZXIpOiB2b2lkID0+IHtcbiAgICBjb25zdCBieXRlcyA9IG5ldyBVaW50OEFycmF5KGJ1ZmZlcik7XG4gICAgZW50cnkuc2l6ZSA9IGJ5dGVzLmJ5dGVMZW5ndGg7XG4gICAgZW50cnkuaGVhZCA9IGhlYWRPZihieXRlcyk7XG4gICAgY29uc3QgZW5jb2RlZFNpemUgPSBNYXRoLmNlaWwoYnl0ZXMuYnl0ZUxlbmd0aCAvIDMpICogNDtcbiAgICBpZiAoYnl0ZXMuYnl0ZUxlbmd0aCA+IE1BWF9CSU5BUllfQk9EWSB8fCBzdGF0ZS5jb3VudHMuYm9keUJ5dGVzICsgZW5jb2RlZFNpemUgPiBNQVhfVE9UQUxfQk9EWV9CWVRFUykge1xuICAgICAgZW50cnkubm90ZSA9ICdib2R5IG5vdCBrZXB0IChzaXplIGNhcCknO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBlbnRyeS5ib2R5ID0gYnl0ZXNUb0Jhc2U2NChieXRlcyk7XG4gICAgZW50cnkuYm9keUVuY29kaW5nID0gJ2Jhc2U2NCc7XG4gICAgc3RhdGUuY291bnRzLmJvZHlCeXRlcyArPSBlbmNvZGVkU2l6ZTtcbiAgICBzdGF0ZS5jb3VudHMuYm9kaWVzKys7XG4gIH07XG5cbiAgLy8gLS0tIGZldGNoXG4gIGNvbnN0IG9yaWdpbmFsRmV0Y2ggPSB3aW5kb3cuZmV0Y2g7XG4gIHdpbmRvdy5mZXRjaCA9IGZ1bmN0aW9uIHByb2JlRmV0Y2goaW5wdXQ6IFJlcXVlc3RJbmZvIHwgVVJMLCBpbml0PzogUmVxdWVzdEluaXQpOiBQcm9taXNlPFJlc3BvbnNlPiB7XG4gICAgbGV0IGVudHJ5OiBOZXRFbnRyeSB8IG51bGwgPSBudWxsO1xuICAgIHRyeSB7XG4gICAgICBjb25zdCB1cmwgPSB0eXBlb2YgaW5wdXQgPT09ICdzdHJpbmcnID8gaW5wdXQgOiBpbnB1dCBpbnN0YW5jZW9mIFVSTCA/IGlucHV0LmhyZWYgOiBpbnB1dC51cmw7XG4gICAgICBjb25zdCBtZXRob2QgPSBpbml0Py5tZXRob2QgPz8gKGlucHV0IGluc3RhbmNlb2YgUmVxdWVzdCA/IGlucHV0Lm1ldGhvZCA6ICdHRVQnKTtcbiAgICAgIGVudHJ5ID0gbmV3RW50cnkoJ2ZldGNoJywgbWV0aG9kLCB1cmwpO1xuICAgIH0gY2F0Y2gge1xuICAgICAgLyogbmV2ZXIgYnJlYWsgdGhlIHBhZ2UgKi9cbiAgICB9XG4gICAgY29uc3QgcHJvbWlzZSA9IG9yaWdpbmFsRmV0Y2guY2FsbCh3aW5kb3csIGlucHV0LCBpbml0KTtcbiAgICBpZiAoZW50cnkpIHtcbiAgICAgIGNvbnN0IGUgPSBlbnRyeTtcbiAgICAgIHByb21pc2UudGhlbihcbiAgICAgICAgKHJlcykgPT4ge1xuICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICBlLmVuZE1zID0gd2FsbE1zKCk7XG4gICAgICAgICAgICBlLnN0YXR1cyA9IHJlcy5zdGF0dXM7XG4gICAgICAgICAgICBlLmNvbnRlbnRUeXBlID0gcmVzLmhlYWRlcnMuZ2V0KCdjb250ZW50LXR5cGUnKSA/PyAnJztcbiAgICAgICAgICAgIGNvbnN0IHBvbGljeSA9IGJvZHlQb2xpY3koZS51cmwsIGUuY29udGVudFR5cGUpO1xuICAgICAgICAgICAgaWYgKHBvbGljeSA9PT0gJ21ldGEtb25seScpIHtcbiAgICAgICAgICAgICAgY29uc3QgbGVuZ3RoID0gcmVzLmhlYWRlcnMuZ2V0KCdjb250ZW50LWxlbmd0aCcpO1xuICAgICAgICAgICAgICBpZiAobGVuZ3RoKSBlLnNpemUgPSBOdW1iZXIobGVuZ3RoKTtcbiAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgfVxuICAgICAgICAgICAgY29uc3QgY29weSA9IHJlcy5jbG9uZSgpO1xuICAgICAgICAgICAgY29uc3QgcmVhZCA9IHBvbGljeSA9PT0gJ3RleHQnID8gY29weS50ZXh0KCkudGhlbigodCkgPT4ga2VlcFRleHQoZSwgdCkpIDogY29weS5hcnJheUJ1ZmZlcigpLnRoZW4oKGIpID0+IGtlZXBCaW5hcnkoZSwgYikpO1xuICAgICAgICAgICAgcmVhZC5jYXRjaCgoZXJyOiB1bmtub3duKSA9PiB7XG4gICAgICAgICAgICAgIGUubm90ZSA9IGBib2R5IHJlYWQgZmFpbGVkOiAke1N0cmluZyhlcnIpfWA7XG4gICAgICAgICAgICB9KTtcbiAgICAgICAgICB9IGNhdGNoIChlcnIpIHtcbiAgICAgICAgICAgIGUubm90ZSA9IGBwcm9iZSBlcnJvcjogJHtTdHJpbmcoZXJyKX1gO1xuICAgICAgICAgIH1cbiAgICAgICAgfSxcbiAgICAgICAgKGVycjogdW5rbm93bikgPT4ge1xuICAgICAgICAgIGUuZW5kTXMgPSB3YWxsTXMoKTtcbiAgICAgICAgICBlLm5vdGUgPSBgcmVxdWVzdCBmYWlsZWQ6ICR7U3RyaW5nKGVycil9YDtcbiAgICAgICAgfSxcbiAgICAgICk7XG4gICAgfVxuICAgIHJldHVybiBwcm9taXNlO1xuICB9O1xuXG4gIC8vIC0tLSBYTUxIdHRwUmVxdWVzdFxuICBjb25zdCB4aHJFbnRyaWVzID0gbmV3IFdlYWtNYXA8WE1MSHR0cFJlcXVlc3QsIE5ldEVudHJ5PigpO1xuICBjb25zdCBvcmlnaW5hbE9wZW4gPSBYTUxIdHRwUmVxdWVzdC5wcm90b3R5cGUub3BlbiBhcyAoLi4uYXJnczogdW5rbm93bltdKSA9PiB2b2lkO1xuICBYTUxIdHRwUmVxdWVzdC5wcm90b3R5cGUub3BlbiA9IGZ1bmN0aW9uIHByb2JlT3Blbih0aGlzOiBYTUxIdHRwUmVxdWVzdCwgLi4uYXJnczogdW5rbm93bltdKTogdm9pZCB7XG4gICAgdHJ5IHtcbiAgICAgIHhockVudHJpZXMuc2V0KHRoaXMsIG5ld0VudHJ5KCd4aHInLCBTdHJpbmcoYXJnc1swXSA/PyAnR0VUJyksIFN0cmluZyhhcmdzWzFdID8/ICcnKSkpO1xuICAgIH0gY2F0Y2gge1xuICAgICAgLyogbmV2ZXIgYnJlYWsgdGhlIHBhZ2UgKi9cbiAgICB9XG4gICAgb3JpZ2luYWxPcGVuLmFwcGx5KHRoaXMsIGFyZ3MpO1xuICB9IGFzIHR5cGVvZiBYTUxIdHRwUmVxdWVzdC5wcm90b3R5cGUub3BlbjtcblxuICBjb25zdCBvcmlnaW5hbFNlbmQgPSBYTUxIdHRwUmVxdWVzdC5wcm90b3R5cGUuc2VuZDtcbiAgWE1MSHR0cFJlcXVlc3QucHJvdG90eXBlLnNlbmQgPSBmdW5jdGlvbiBwcm9iZVNlbmQodGhpczogWE1MSHR0cFJlcXVlc3QsIGJvZHk/OiBEb2N1bWVudCB8IFhNTEh0dHBSZXF1ZXN0Qm9keUluaXQgfCBudWxsKTogdm9pZCB7XG4gICAgY29uc3QgZSA9IHhockVudHJpZXMuZ2V0KHRoaXMpO1xuICAgIGlmIChlKSB7XG4gICAgICBlLnN0YXJ0TXMgPSB3YWxsTXMoKTtcbiAgICAgIHRoaXMuYWRkRXZlbnRMaXN0ZW5lcignbG9hZGVuZCcsICgpID0+IHtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICBlLmVuZE1zID0gd2FsbE1zKCk7XG4gICAgICAgICAgZS5zdGF0dXMgPSB0aGlzLnN0YXR1cztcbiAgICAgICAgICBlLmNvbnRlbnRUeXBlID0gdGhpcy5nZXRSZXNwb25zZUhlYWRlcignY29udGVudC10eXBlJykgPz8gJyc7XG4gICAgICAgICAgaWYgKGJvZHlQb2xpY3koZS51cmwsIGUuY29udGVudFR5cGUpID09PSAnbWV0YS1vbmx5JykgcmV0dXJuO1xuICAgICAgICAgIGNvbnN0IHR5cGUgPSB0aGlzLnJlc3BvbnNlVHlwZTtcbiAgICAgICAgICBpZiAodHlwZSA9PT0gJycgfHwgdHlwZSA9PT0gJ3RleHQnKSBrZWVwVGV4dChlLCB0aGlzLnJlc3BvbnNlVGV4dCk7XG4gICAgICAgICAgZWxzZSBpZiAodHlwZSA9PT0gJ2pzb24nKSBrZWVwVGV4dChlLCBKU09OLnN0cmluZ2lmeSh0aGlzLnJlc3BvbnNlKSk7XG4gICAgICAgICAgZWxzZSBpZiAodHlwZSA9PT0gJ2FycmF5YnVmZmVyJyAmJiB0aGlzLnJlc3BvbnNlKSBrZWVwQmluYXJ5KGUsIHRoaXMucmVzcG9uc2UgYXMgQXJyYXlCdWZmZXIpO1xuICAgICAgICAgIGVsc2UgaWYgKHR5cGUgPT09ICdibG9iJyAmJiB0aGlzLnJlc3BvbnNlKSB2b2lkICh0aGlzLnJlc3BvbnNlIGFzIEJsb2IpLmFycmF5QnVmZmVyKCkudGhlbigoYikgPT4ga2VlcEJpbmFyeShlLCBiKSk7XG4gICAgICAgIH0gY2F0Y2ggKGVycikge1xuICAgICAgICAgIGUubm90ZSA9IGBib2R5IHJlYWQgZmFpbGVkOiAke1N0cmluZyhlcnIpfWA7XG4gICAgICAgIH1cbiAgICAgIH0pO1xuICAgIH1cbiAgICBvcmlnaW5hbFNlbmQuY2FsbCh0aGlzLCBib2R5KTtcbiAgfTtcbn1cbiIsICJpbXBvcnQgeyBlbXB0eUNvdW50cywgdHlwZSBQcm9iZUNvdW50cyB9IGZyb20gJy4uLy4uLy4uL3NoYXJlZC9wcm9iZSc7XG5pbXBvcnQgeyB3YWxsTXMgfSBmcm9tICcuL3V0aWwnO1xuXG5leHBvcnQgaW50ZXJmYWNlIFRpbWVkRXZlbnQge1xuICAvKiogV2FsbC1jbG9jayBtcy4gKi9cbiAgdDogbnVtYmVyO1xuICBraW5kOiBzdHJpbmc7XG4gIFtrZXk6IHN0cmluZ106IHVua25vd247XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgTmV0RW50cnkge1xuICBpZDogbnVtYmVyO1xuICBhcGk6ICdmZXRjaCcgfCAneGhyJztcbiAgbWV0aG9kOiBzdHJpbmc7XG4gIHVybDogc3RyaW5nO1xuICBzdGFydE1zOiBudW1iZXI7XG4gIGVuZE1zPzogbnVtYmVyO1xuICBzdGF0dXM/OiBudW1iZXI7XG4gIGNvbnRlbnRUeXBlPzogc3RyaW5nO1xuICBzaXplPzogbnVtYmVyO1xuICBib2R5RW5jb2Rpbmc/OiAndGV4dCcgfCAnYmFzZTY0JztcbiAgYm9keT86IHN0cmluZztcbiAgaGVhZD86IHsgaGV4OiBzdHJpbmc7IGFzY2lpOiBzdHJpbmcgfTtcbiAgbm90ZT86IHN0cmluZztcbiAgLyoqIFdobyBtYWRlIHRoZSByZXF1ZXN0OiBoZWxwcyBmaW5kIHRoZSBwbGF5ZXIgY29kZSBpbiBVRydzIGJ1bmRsZXMuICovXG4gIHN0YWNrOiBzdHJpbmc7XG59XG5cbmNvbnN0IEVWRU5UX0NBUCA9IDYwMDA7XG5jb25zdCBERVRBSUxfUEVSX0tJTkQgPSAzMDA7XG5cbi8qKiBFdmVyeXRoaW5nIHRoZSBwcm9iZSByZWNvcmRzLCBpbiBtZW1vcnkgdW50aWwgdGhlIHJlcG9ydCBpcyBzYXZlZC4gKi9cbmV4cG9ydCBjbGFzcyBQcm9iZVN0YXRlIHtcbiAgcmVhZG9ubHkgc3RhcnRlZE1zID0gd2FsbE1zKCk7XG4gIHJlYWRvbmx5IGNvdW50czogUHJvYmVDb3VudHMgPSBlbXB0eUNvdW50cygpO1xuICByZWFkb25seSBuZXR3b3JrOiBOZXRFbnRyeVtdID0gW107XG4gIHJlYWRvbmx5IGF1ZGlvRXZlbnRzOiBUaW1lZEV2ZW50W10gPSBbXTtcbiAgcmVhZG9ubHkgbWVkaWFFdmVudHM6IFRpbWVkRXZlbnRbXSA9IFtdO1xuICAvKiogVG90YWxzIHBlciBldmVudCBraW5kLCBpbmNsdWRpbmcgZXZlbnRzIGJleW9uZCB0aGUgZGV0YWlsIGNhcC4gKi9cbiAgcmVhZG9ubHkga2luZENvdW50czogUmVjb3JkPHN0cmluZywgbnVtYmVyPiA9IHt9O1xuICByZWFkb25seSBjbG9ja1NhbXBsZXM6IHVua25vd25bXSA9IFtdO1xuICByZWFkb25seSBpbnRlcmFjdGlvbnM6IFRpbWVkRXZlbnRbXSA9IFtdO1xuICByZWFkb25seSBtYXJrZXJzOiBUaW1lZEV2ZW50W10gPSBbXTtcbiAgcmVhZG9ubHkgbmF2aWdhdGlvbnM6IFRpbWVkRXZlbnRbXSA9IFtdO1xuICByZWFkb25seSBwYWdlRXJyb3JzOiBUaW1lZEV2ZW50W10gPSBbXTtcbiAgcmVhZG9ubHkgbWlzYzogVGltZWRFdmVudFtdID0gW107XG4gIC8qKiBVRyBwbGF5ZXIgZW5naW5lIGNhbGxzIGFuZCBjYWxsYmFja3MgKHNlZSB4dHoudHMpLiAqL1xuICByZWFkb25seSB4dHpFdmVudHM6IFRpbWVkRXZlbnRbXSA9IFtdO1xuICBlYXJseUdsb2JhbHM6IHVua25vd24gPSBudWxsO1xuXG4gIC8qKiBBZGRzIGFuIGV2ZW50LCBrZWVwaW5nIGF0IG1vc3QgREVUQUlMX1BFUl9LSU5EIGRldGFpbGVkIGV2ZW50cyBwZXIga2luZC4gKi9cbiAgcmVjb3JkKGxpc3Q6IFRpbWVkRXZlbnRbXSwga2luZDogc3RyaW5nLCBkYXRhOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiA9IHt9KTogdm9pZCB7XG4gICAgY29uc3QgbiA9ICh0aGlzLmtpbmRDb3VudHNba2luZF0gPSAodGhpcy5raW5kQ291bnRzW2tpbmRdID8/IDApICsgMSk7XG4gICAgaWYgKG4gPD0gREVUQUlMX1BFUl9LSU5EICYmIGxpc3QubGVuZ3RoIDwgRVZFTlRfQ0FQKSBsaXN0LnB1c2goeyB0OiB3YWxsTXMoKSwga2luZCwgLi4uZGF0YSB9KTtcbiAgfVxufVxuIiwgIi8vIEhvb2tzIFVHJ3MgcGxheWVyIGVuZ2luZSAoXCJ4dHpcIikgb25jZSBpdCBleGlzdHMgYW5kIHJlY29yZHMgd2hhdCBmbG93cyBiZXR3ZWVuIFVHJ3MgVUkgYW5kXG4vLyB0aGUgZW5naW5lOiBVSSBcdTIxOTIgZW5naW5lIGNhbGxzIChhcGkuX3dhc21DYWxsU2FmZShuYW1lLCBcdTIwMjYpOiBQbGF5LCBQYXVzZSwgU2V0UGxheWJhY2tTcGVlZCwgXHUyMDI2KVxuLy8gYW5kIGVuZ2luZSBcdTIxOTIgVUkgY2FsbGJhY2tzIChNb2R1bGUub25cdTIwMjY6IHBvc2l0aW9uLCBzdGF0dXMsIFx1MjAyNikuIFdoaWxlIHRoZSBwcm9iZSBydW5zIGl0IGFsc29cbi8vIHJlYWRzIHRoZSBlbmdpbmUncyBjbG9jayAocmVxdWVzdFBsYXliYWNrU2Vjb25kKSBhbmQsIG9uIHJlcXVlc3Qgb25seSwgcnVucyB0aGUgYmFyIHNjYW4sXG4vLyB0aGUgb25lIHRlc3QgdGhhdCBtb3ZlcyBVRydzIGN1cnNvci4gTG9jYXRpbmcgdGhlIGVuZ2luZTogc3JjL2FkYXB0ZXJzL3VnL21haW4veHR6LWxvY2F0ZS50cy5cblxuaW1wb3J0IHsgbG9jYXRlWHR6LCB0eXBlIFh0ekFwaSwgdHlwZSBYdHpNb2R1bGUgfSBmcm9tICcuLi8uLi8uLi9hZGFwdGVycy91Zy9tYWluL3h0ei1sb2NhdGUnO1xuaW1wb3J0IHR5cGUgeyBYdHpMaXZlIH0gZnJvbSAnLi4vLi4vLi4vc2hhcmVkL3Byb2JlJztcbmltcG9ydCB0eXBlIHsgUHJvYmVTdGF0ZSB9IGZyb20gJy4vc3RhdGUnO1xuaW1wb3J0IHsgZGVzY3JpYmUsIHJvdW5kLCB3YWxsTXMgfSBmcm9tICcuL3V0aWwnO1xuXG5jb25zdCBMT0NBVEVfRVZFUllfTVMgPSAxMDAwO1xuY29uc3QgTE9DQVRFX0dJVkVfVVBfTVMgPSA1ICogNjBfMDAwO1xuY29uc3QgQ0xPQ0tfUE9MTF9NUyA9IDUwOyAvLyAyMCBIeiB3aGlsZSBwbGF5aW5nLCAyIEh6IHdoaWxlIHBhdXNlZFxuY29uc3QgVFVQTEVfQ0FQID0gNDBfMDAwO1xuY29uc3QgU0NBTl9NQVhfU1RFUFMgPSAxNTAwO1xuY29uc3QgU0NBTl9TVEVQX1RJTUVPVVRfTVMgPSAzMDA7XG4vKiogQ2FsbGVkIG9uIGV2ZXJ5IGZyYW1lLCBzY3JvbGwgb3IgbW91c2UgbW92ZTogY291bnRlZCwgbm90IGxvZ2dlZCBvbmUgYnkgb25lLiAqL1xuY29uc3QgTk9JU1lfQ0FMTFMgPSBuZXcgU2V0KFsnUmVuZGVyJywgJ1VwZGF0ZScsICdNb3VzZU1vdmUnLCAnTW91c2VXaGVlbCcsICdSZXF1ZXN0UGxheWJhY2tTZWNvbmQnLCAnU2V0U2Nyb2xsT2Zmc2V0JywgJ1Jlc2l6ZVN1cmZhY2UnXSk7XG4vKiogUmVjb3JkZWQgYXMgY29tcGFjdCB0dXBsZXMgaW5zdGVhZCBvZiBldmVudHMuICovXG5jb25zdCBUVVBMRV9DQUxMQkFDS1MgPSBuZXcgU2V0KFsnb25QbGF5YmFja1Bvc2l0aW9uQ2hhbmdlZCcsICdvblBsYXliYWNrU2Vjb25kUmVzcG9uc2UnXSk7XG5cbnR5cGUgRm4gPSAoLi4uYXJnczogdW5rbm93bltdKSA9PiB1bmtub3duO1xuXG5jb25zdCBzYW5pdGl6ZSA9IChhcmdzOiB1bmtub3duW10pOiB1bmtub3duW10gPT5cbiAgYXJncy5tYXAoKGEpID0+IHtcbiAgICBpZiAodHlwZW9mIGEgPT09ICdudW1iZXInKSByZXR1cm4gcm91bmQoYSwgNik7XG4gICAgaWYgKHR5cGVvZiBhID09PSAnYm9vbGVhbicpIHJldHVybiBhO1xuICAgIGlmICh0eXBlb2YgYSA9PT0gJ3N0cmluZycpIHJldHVybiBhLmxlbmd0aCA+IDUwMCA/IGAke2Euc2xpY2UoMCwgNTAwKX1cdTIwMjYoJHthLmxlbmd0aH0pYCA6IGE7XG4gICAgcmV0dXJuIGRlc2NyaWJlKGEsIDEwMCk7XG4gIH0pO1xuXG5jb25zdCBzbGVlcCA9IChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiA9PiBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4gd2luZG93LnNldFRpbWVvdXQocmVzb2x2ZSwgbXMpKTtcblxuZXhwb3J0IGNsYXNzIFh0elJlY29yZGVyIHtcbiAgcmVhZG9ubHkgbGl2ZTogWHR6TGl2ZSA9IHsgc3RhdGU6ICd3YWl0aW5nJywgcmVhc29uOiAnc3RhcnRpbmcnLCBwbGF5aW5nOiBudWxsLCBzZWM6IG51bGwsIG1lYXN1cmU6IG51bGwsIHNwZWVkOiBudWxsLCBzY2FuOiAnJyB9O1xuICBwcml2YXRlIGFwaTogWHR6QXBpIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgY3R4OiBCYXNlQXVkaW9Db250ZXh0IHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgbG9jYXRlZDogdW5rbm93biA9IG51bGw7XG4gIHByaXZhdGUgbG9jYXRlQXR0ZW1wdHMgPSAwO1xuICBwcml2YXRlIHJlYWRvbmx5IHByb2JsZW1zOiBzdHJpbmdbXSA9IFtdO1xuICBwcml2YXRlIHJlYWRvbmx5IGNhbGxDb3VudHM6IFJlY29yZDxzdHJpbmcsIG51bWJlcj4gPSB7fTtcbiAgcHJpdmF0ZSByZWFkb25seSBjYWxsYmFja0NvdW50czogUmVjb3JkPHN0cmluZywgbnVtYmVyPiA9IHt9O1xuICBwcml2YXRlIHJlYWRvbmx5IHBvc2l0aW9uczogdW5rbm93bltdW10gPSBbXTtcbiAgcHJpdmF0ZSByZWFkb25seSBzZWNvbmRzOiB1bmtub3duW11bXSA9IFtdO1xuICBwcml2YXRlIHBvc2l0aW9uQ291bnQgPSAwO1xuICBwcml2YXRlIGxhc3RQb3NpdGlvbjogdW5rbm93bltdID0gW107XG4gIHByaXZhdGUgcGVuZGluZ1JlcXVlc3RNczogbnVtYmVyIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgaW5SZXF1ZXN0ID0gZmFsc2U7XG4gIHByaXZhdGUgcG9sbFRpY2sgPSAwO1xuICBwcml2YXRlIHNjYW5uaW5nID0gZmFsc2U7XG4gIHByaXZhdGUgc2NhblJlc3VsdDogdW5rbm93biA9IG51bGw7XG5cbiAgY29uc3RydWN0b3IocHJpdmF0ZSByZWFkb25seSBzdGF0ZTogUHJvYmVTdGF0ZSkge31cblxuICBzdGFydCgpOiB2b2lkIHtcbiAgICBjb25zdCBzdGFydGVkTXMgPSB3YWxsTXMoKTtcbiAgICBjb25zdCB0aW1lciA9IHdpbmRvdy5zZXRJbnRlcnZhbCgoKSA9PiB7XG4gICAgICBjb25zdCB0aW1lZE91dCA9IHdhbGxNcygpIC0gc3RhcnRlZE1zID4gTE9DQVRFX0dJVkVfVVBfTVM7XG4gICAgICBpZiAoIWRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCd4dHpfY2FudmFzJykpIHtcbiAgICAgICAgdGhpcy5saXZlLnJlYXNvbiA9IFwid2FpdGluZyBmb3IgVUcncyBwbGF5ZXIgKGNhbnZhcyN4dHpfY2FudmFzKVwiO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdGhpcy5sb2NhdGVBdHRlbXB0cysrO1xuICAgICAgICBjb25zdCByID0gbG9jYXRlWHR6KHdpbmRvdyk7XG4gICAgICAgIGlmIChyLm9rKSB7XG4gICAgICAgICAgd2luZG93LmNsZWFySW50ZXJ2YWwodGltZXIpO1xuICAgICAgICAgIHRoaXMub25Gb3VuZChyLmFwaSwgci5tb2R1bGUpO1xuICAgICAgICAgIHJldHVybjtcbiAgICAgICAgfVxuICAgICAgICB0aGlzLmxpdmUucmVhc29uID0gci5yZWFzb247XG4gICAgICB9XG4gICAgICBpZiAodGltZWRPdXQpIHtcbiAgICAgICAgd2luZG93LmNsZWFySW50ZXJ2YWwodGltZXIpO1xuICAgICAgICB0aGlzLmxpdmUuc3RhdGUgPSAnZmFpbGVkJztcbiAgICAgIH1cbiAgICB9LCBMT0NBVEVfRVZFUllfTVMpO1xuICAgIHdpbmRvdy5zZXRJbnRlcnZhbCgoKSA9PiB0aGlzLnBvbGxDbG9jaygpLCBDTE9DS19QT0xMX01TKTtcbiAgfVxuXG4gIHByaXZhdGUgb25Gb3VuZChhcGk6IFh0ekFwaSwgbW9kdWxlOiBYdHpNb2R1bGUpOiB2b2lkIHtcbiAgICB0aGlzLmFwaSA9IGFwaTtcbiAgICBjb25zdCBjdHggPSBhcGkuX3h0ekF1ZGlvTW9kdWxlPy5hdWRpb0NvbnRleHQ7XG4gICAgdGhpcy5jdHggPSBjdHggaW5zdGFuY2VvZiBCYXNlQXVkaW9Db250ZXh0ID8gY3R4IDogbnVsbDtcbiAgICBpZiAoIXRoaXMuY3R4KSB0aGlzLnByb2JsZW1zLnB1c2goJ2FwaS5feHR6QXVkaW9Nb2R1bGUuYXVkaW9Db250ZXh0IG5vdCBmb3VuZDogbm8gY3R4VGltZSBpbiBzYW1wbGVzJyk7XG4gICAgY29uc3QgcHJvdG8gPSBPYmplY3QuZ2V0UHJvdG90eXBlT2YoYXBpKSBhcyBvYmplY3QgfCBudWxsO1xuICAgIHRoaXMubG9jYXRlZCA9IHtcbiAgICAgIGF0TXM6IHJvdW5kKHdhbGxNcygpLCAxKSxcbiAgICAgIGF0dGVtcHRzOiB0aGlzLmxvY2F0ZUF0dGVtcHRzLFxuICAgICAgYXBpTWV0aG9kczogcHJvdG8gPyBPYmplY3QuZ2V0T3duUHJvcGVydHlOYW1lcyhwcm90bykuc29ydCgpIDogW10sXG4gICAgICBhcGlPd25LZXlzOiBPYmplY3Qua2V5cyhhcGkpLnNvcnQoKSxcbiAgICAgIG1vZHVsZUNhbGxiYWNrczogT2JqZWN0LmtleXMobW9kdWxlKS5maWx0ZXIoKGspID0+IC9eb25bQS1aXS8udGVzdChrKSkuc29ydCgpLFxuICAgICAgYXVkaW9Db250ZXh0OiB0aGlzLmN0eCA/IHsgc2FtcGxlUmF0ZTogdGhpcy5jdHguc2FtcGxlUmF0ZSwgc3RhdGU6IHRoaXMuY3R4LnN0YXRlLCBiYXNlTGF0ZW5jeTogKHRoaXMuY3R4IGFzIEF1ZGlvQ29udGV4dCkuYmFzZUxhdGVuY3ksIG91dHB1dExhdGVuY3k6ICh0aGlzLmN0eCBhcyBBdWRpb0NvbnRleHQpLm91dHB1dExhdGVuY3kgfSA6IG51bGwsXG4gICAgfTtcbiAgICB0aGlzLmhvb2tDYWxscyhhcGkpO1xuICAgIHRoaXMuaG9va0NhbGxiYWNrcyhtb2R1bGUpO1xuICAgIHRoaXMubGl2ZS5zdGF0ZSA9ICdmb3VuZCc7XG4gICAgdGhpcy5saXZlLnJlYXNvbiA9ICcnO1xuICB9XG5cbiAgcHJpdmF0ZSBjdHhUaW1lKCk6IG51bWJlciB8IG51bGwge1xuICAgIHJldHVybiB0aGlzLmN0eCA/IHJvdW5kKHRoaXMuY3R4LmN1cnJlbnRUaW1lLCA2KSA6IG51bGw7XG4gIH1cblxuICAvLyAtLS0gVUkgXHUyMTkyIGVuZ2luZVxuICBwcml2YXRlIGhvb2tDYWxscyhhcGk6IFh0ekFwaSk6IHZvaWQge1xuICAgIGNvbnN0IG9yaWdpbmFsID0gYXBpLl93YXNtQ2FsbFNhZmU7XG4gICAgaWYgKHR5cGVvZiBvcmlnaW5hbCAhPT0gJ2Z1bmN0aW9uJykge1xuICAgICAgdGhpcy5wcm9ibGVtcy5wdXNoKCdhcGkuX3dhc21DYWxsU2FmZSBtaXNzaW5nOiBVSSBcdTIxOTIgZW5naW5lIGNhbGxzIG5vdCByZWNvcmRlZCcpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBjb25zdCBvbkNhbGwgPSAobmFtZTogc3RyaW5nLCBhcmdzOiB1bmtub3duW10pOiB2b2lkID0+IHRoaXMub25DYWxsKG5hbWUsIGFyZ3MpO1xuICAgIGFwaS5fd2FzbUNhbGxTYWZlID0gZnVuY3Rpb24gKHRoaXM6IHVua25vd24sIG5hbWU6IHN0cmluZywgcmV0dXJuVHlwZTogc3RyaW5nLCBhcmdUeXBlczogc3RyaW5nW10sIGFyZ3M6IHVua25vd25bXSk6IHVua25vd24ge1xuICAgICAgdHJ5IHtcbiAgICAgICAgb25DYWxsKG5hbWUsIEFycmF5LmlzQXJyYXkoYXJncykgPyBhcmdzIDogW10pO1xuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIC8qIG5ldmVyIGJyZWFrIFVHICovXG4gICAgICB9XG4gICAgICByZXR1cm4gb3JpZ2luYWwuY2FsbCh0aGlzLCBuYW1lLCByZXR1cm5UeXBlLCBhcmdUeXBlcywgYXJncyk7XG4gICAgfTtcbiAgfVxuXG4gIHByaXZhdGUgb25DYWxsKG5hbWU6IHN0cmluZywgYXJnczogdW5rbm93bltdKTogdm9pZCB7XG4gICAgdGhpcy5zdGF0ZS5jb3VudHMueHR6Q2FsbHMrKztcbiAgICB0aGlzLmNhbGxDb3VudHNbbmFtZV0gPSAodGhpcy5jYWxsQ291bnRzW25hbWVdID8/IDApICsgMTtcbiAgICBpZiAobmFtZSA9PT0gJ1NldFBsYXliYWNrU3BlZWQnICYmIHR5cGVvZiBhcmdzWzBdID09PSAnbnVtYmVyJykgdGhpcy5saXZlLnNwZWVkID0gYXJnc1swXTtcbiAgICBpZiAoTk9JU1lfQ0FMTFMuaGFzKG5hbWUpIHx8IHRoaXMuc2Nhbm5pbmcpIHJldHVybjtcbiAgICB0aGlzLnN0YXRlLnJlY29yZCh0aGlzLnN0YXRlLnh0ekV2ZW50cywgYGNhbGwuJHtuYW1lfWAsIHsgYXJnczogc2FuaXRpemUoYXJncyksIGN0eFRpbWU6IHRoaXMuY3R4VGltZSgpLCBzZWM6IHRoaXMubGl2ZS5zZWMgfSk7XG4gIH1cblxuICAvLyAtLS0gZW5naW5lIFx1MjE5MiBVSVxuICBwcml2YXRlIGhvb2tDYWxsYmFja3MobW9kdWxlOiBYdHpNb2R1bGUpOiB2b2lkIHtcbiAgICBsZXQgaG9va2VkID0gMDtcbiAgICBmb3IgKGNvbnN0IGtleSBvZiBPYmplY3Qua2V5cyhtb2R1bGUpKSB7XG4gICAgICBjb25zdCBvcmlnaW5hbCA9IG1vZHVsZVtrZXldO1xuICAgICAgaWYgKCEvXm9uW0EtWl0vLnRlc3Qoa2V5KSB8fCB0eXBlb2Ygb3JpZ2luYWwgIT09ICdmdW5jdGlvbicpIGNvbnRpbnVlO1xuICAgICAgY29uc3Qgb25DYWxsYmFjayA9IChhcmdzOiB1bmtub3duW10pOiB2b2lkID0+IHRoaXMub25DYWxsYmFjayhrZXksIGFyZ3MpO1xuICAgICAgbW9kdWxlW2tleV0gPSBmdW5jdGlvbiAodGhpczogdW5rbm93biwgLi4uYXJnczogdW5rbm93bltdKTogdW5rbm93biB7XG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgb25DYWxsYmFjayhhcmdzKTtcbiAgICAgICAgfSBjYXRjaCB7XG4gICAgICAgICAgLyogbmV2ZXIgYnJlYWsgVUcgKi9cbiAgICAgICAgfVxuICAgICAgICByZXR1cm4gKG9yaWdpbmFsIGFzIEZuKS5hcHBseSh0aGlzLCBhcmdzKTtcbiAgICAgIH07XG4gICAgICBob29rZWQrKztcbiAgICB9XG4gICAgaWYgKCFob29rZWQpIHRoaXMucHJvYmxlbXMucHVzaCgnbm8gTW9kdWxlLm9uXHUyMDI2IGNhbGxiYWNrcyBmb3VuZDogZW5naW5lIFx1MjE5MiBVSSBldmVudHMgbm90IHJlY29yZGVkJyk7XG4gIH1cblxuICBwcml2YXRlIG9uQ2FsbGJhY2soa2V5OiBzdHJpbmcsIGFyZ3M6IHVua25vd25bXSk6IHZvaWQge1xuICAgIHRoaXMuc3RhdGUuY291bnRzLnh0ekNhbGxiYWNrcysrO1xuICAgIHRoaXMuY2FsbGJhY2tDb3VudHNba2V5XSA9ICh0aGlzLmNhbGxiYWNrQ291bnRzW2tleV0gPz8gMCkgKyAxO1xuICAgIGNvbnN0IHQgPSByb3VuZCh3YWxsTXMoKSwgMSk7XG4gICAgaWYgKGtleSA9PT0gJ29uUGxheWJhY2tQb3NpdGlvbkNoYW5nZWQnKSB7XG4gICAgICB0aGlzLnBvc2l0aW9uQ291bnQrKztcbiAgICAgIHRoaXMubGFzdFBvc2l0aW9uID0gYXJncztcbiAgICAgIGlmICh0eXBlb2YgYXJnc1swXSA9PT0gJ251bWJlcicpIHRoaXMubGl2ZS5zZWMgPSByb3VuZChhcmdzWzBdLCAzKTtcbiAgICAgIGlmICh0eXBlb2YgYXJnc1szXSA9PT0gJ251bWJlcicpIHRoaXMubGl2ZS5tZWFzdXJlID0gYXJnc1szXTtcbiAgICAgIGlmICh0aGlzLnBvc2l0aW9ucy5sZW5ndGggPCBUVVBMRV9DQVApIHRoaXMucG9zaXRpb25zLnB1c2goW3QsIHRoaXMuY3R4VGltZSgpLCAuLi5zYW5pdGl6ZShhcmdzKV0pO1xuICAgIH0gZWxzZSBpZiAoa2V5ID09PSAnb25QbGF5YmFja1NlY29uZFJlc3BvbnNlJykge1xuICAgICAgY29uc3Qgb3RzID0gdGhpcy5jdHggJiYgJ2dldE91dHB1dFRpbWVzdGFtcCcgaW4gdGhpcy5jdHggPyAodGhpcy5jdHggYXMgQXVkaW9Db250ZXh0KS5nZXRPdXRwdXRUaW1lc3RhbXAoKSA6IG51bGw7XG4gICAgICBpZiAodGhpcy5zZWNvbmRzLmxlbmd0aCA8IFRVUExFX0NBUCkge1xuICAgICAgICB0aGlzLnNlY29uZHMucHVzaChbXG4gICAgICAgICAgdCxcbiAgICAgICAgICB0aGlzLnBlbmRpbmdSZXF1ZXN0TXMgPT09IG51bGwgPyBudWxsIDogcm91bmQodGhpcy5wZW5kaW5nUmVxdWVzdE1zLCAxKSxcbiAgICAgICAgICB0aGlzLmluUmVxdWVzdCA/IDEgOiAwLFxuICAgICAgICAgIC4uLnNhbml0aXplKGFyZ3MpLFxuICAgICAgICAgIHRoaXMuY3R4VGltZSgpLFxuICAgICAgICAgIG90cz8uY29udGV4dFRpbWUgPT09IHVuZGVmaW5lZCA/IG51bGwgOiByb3VuZChvdHMuY29udGV4dFRpbWUsIDYpLFxuICAgICAgICAgIG90cz8ucGVyZm9ybWFuY2VUaW1lID09PSB1bmRlZmluZWQgPyBudWxsIDogcm91bmQocGVyZm9ybWFuY2UudGltZU9yaWdpbiArIG90cy5wZXJmb3JtYW5jZVRpbWUsIDEpLFxuICAgICAgICBdKTtcbiAgICAgIH1cbiAgICAgIHRoaXMucGVuZGluZ1JlcXVlc3RNcyA9IG51bGw7XG4gICAgfSBlbHNlIGlmIChrZXkgPT09ICdvblBsYXliYWNrU3RhdHVzQ2hhbmdlZCcpIHtcbiAgICAgIHRoaXMubGl2ZS5wbGF5aW5nID0gYXJnc1swXSA9PT0gMDsgLy8gVUc6IHN0YXR1cyAwIFx1MjE5MiBzZXRJc1BsYXlpbmcodHJ1ZSlcbiAgICB9XG4gICAgaWYgKCFUVVBMRV9DQUxMQkFDS1MuaGFzKGtleSkgJiYgIXRoaXMuc2Nhbm5pbmcpIHtcbiAgICAgIHRoaXMuc3RhdGUucmVjb3JkKHRoaXMuc3RhdGUueHR6RXZlbnRzLCBgY2IuJHtrZXl9YCwgeyBhcmdzOiBzYW5pdGl6ZShhcmdzKSwgY3R4VGltZTogdGhpcy5jdHhUaW1lKCksIHNlYzogdGhpcy5saXZlLnNlYyB9KTtcbiAgICB9XG4gIH1cblxuICAvLyAtLS0gVGhlIGVuZ2luZSdzIGNsb2NrLCByZWFkIHRoZSB3YXkgVUcncyBjaG9yZHMgbW9kZSBkb2VzIChyZXF1ZXN0UGxheWJhY2tTZWNvbmQpLlxuICBwcml2YXRlIHBvbGxDbG9jaygpOiB2b2lkIHtcbiAgICBjb25zdCBhcGkgPSB0aGlzLmFwaTtcbiAgICBpZiAoIWFwaSB8fCB0aGlzLnNjYW5uaW5nKSByZXR1cm47XG4gICAgdGhpcy5wb2xsVGljaysrO1xuICAgIGlmICghdGhpcy5saXZlLnBsYXlpbmcgJiYgdGhpcy5wb2xsVGljayAlIDEwICE9PSAwKSByZXR1cm47XG4gICAgY29uc3QgcmVxdWVzdCA9IGFwaS5yZXF1ZXN0UGxheWJhY2tTZWNvbmQ7XG4gICAgaWYgKHR5cGVvZiByZXF1ZXN0ICE9PSAnZnVuY3Rpb24nKSByZXR1cm47XG4gICAgdGhpcy5wZW5kaW5nUmVxdWVzdE1zID0gd2FsbE1zKCk7XG4gICAgdGhpcy5pblJlcXVlc3QgPSB0cnVlO1xuICAgIHRyeSB7XG4gICAgICAocmVxdWVzdCBhcyBGbikuY2FsbChhcGkpO1xuICAgIH0gY2F0Y2gge1xuICAgICAgLyogcmVjb3JkZWQgYXMgYSBtaXNzaW5nIHJlc3BvbnNlICovXG4gICAgfSBmaW5hbGx5IHtcbiAgICAgIHRoaXMuaW5SZXF1ZXN0ID0gZmFsc2U7XG4gICAgfVxuICB9XG5cbiAgLy8gLS0tIEJhciBzY2FuOiByZXdpbmQsIHRoZW4gXCJuZXh0IGJhclwiIHVudGlsIHRoZSBlbmQsIHRoZW4gYmFjayB0byB3aGVyZSBpdCB3YXMuXG4gIC8vIFNob3dzIHdoZXRoZXIgdGhlIGVuZ2luZSByZXBvcnRzIGJhciBzdGFydCB0aW1lcyB3aXRob3V0IHBsYXlpbmcsIGFuZCB3aGV0aGVyIGl0IGZvbGxvd3MgcmVwZWF0cy5cbiAgYXN5bmMgc2NhbkJhcnMoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgY29uc3QgYXBpID0gdGhpcy5hcGk7XG4gICAgaWYgKCFhcGkpIHtcbiAgICAgIHRoaXMubGl2ZS5zY2FuID0gXCJDYW4ndCBzY2FuOiBVRydzIHBsYXllciBpc24ndCBjb25uZWN0ZWQgeWV0LlwiO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBpZiAodGhpcy5zY2FubmluZykgcmV0dXJuO1xuICAgIGlmICh0aGlzLmxpdmUucGxheWluZykge1xuICAgICAgdGhpcy5saXZlLnNjYW4gPSBcIlBhdXNlIFVHJ3MgcGxheWVyIGZpcnN0LCB0aGVuIGNsaWNrIGFnYWluLlwiO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBjb25zdCBtZXRob2RzID0gWydyZXdpbmQnLCAnbW92ZVBsYXliYWNrUG9zaXRpb25Ub05leHRNZWFzdXJlJywgJ3NldFBsYXlQb3NpdGlvbkJ5VGltZSddIGFzIGNvbnN0O1xuICAgIGNvbnN0IG1pc3NpbmcgPSBtZXRob2RzLmZpbHRlcigobSkgPT4gdHlwZW9mIGFwaVttXSAhPT0gJ2Z1bmN0aW9uJyk7XG4gICAgaWYgKG1pc3NpbmcubGVuZ3RoKSB7XG4gICAgICB0aGlzLmxpdmUuc2NhbiA9IGBDYW4ndCBzY2FuOiBtaXNzaW5nICR7bWlzc2luZy5qb2luKCcsICcpfWA7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGNvbnN0IGNhbGwgPSAobTogKHR5cGVvZiBtZXRob2RzKVtudW1iZXJdLCAuLi5hcmdzOiB1bmtub3duW10pOiB1bmtub3duID0+IChhcGlbbV0gYXMgRm4pLmFwcGx5KGFwaSwgYXJncyk7XG4gICAgdGhpcy5zY2FubmluZyA9IHRydWU7XG4gICAgY29uc3Qgc3RhcnRTZWMgPSB0aGlzLmxpdmUuc2VjO1xuICAgIGNvbnN0IHJvd3M6IHVua25vd25bXVtdID0gW107XG4gICAgY29uc3Qgc3RlcCA9IGFzeW5jIChsYWJlbDogc3RyaW5nIHwgbnVtYmVyLCBhY3Rpb246ICgpID0+IHVua25vd24pOiBQcm9taXNlPHVua25vd25bXSB8IG51bGw+ID0+IHtcbiAgICAgIGNvbnN0IGJlZm9yZSA9IHRoaXMucG9zaXRpb25Db3VudDtcbiAgICAgIGNvbnN0IHQwID0gd2FsbE1zKCk7XG4gICAgICBhY3Rpb24oKTtcbiAgICAgIGNvbnN0IGltbWVkaWF0ZSA9IHRoaXMucG9zaXRpb25Db3VudCA+IGJlZm9yZTtcbiAgICAgIHdoaWxlICh0aGlzLnBvc2l0aW9uQ291bnQgPT09IGJlZm9yZSAmJiB3YWxsTXMoKSAtIHQwIDwgU0NBTl9TVEVQX1RJTUVPVVRfTVMpIGF3YWl0IHNsZWVwKDUpO1xuICAgICAgY29uc3QgZ290ID0gdGhpcy5wb3NpdGlvbkNvdW50ID4gYmVmb3JlO1xuICAgICAgcm93cy5wdXNoKFtsYWJlbCwgcm91bmQod2FsbE1zKCkgLSB0MCwgMSksIGltbWVkaWF0ZSA/IDEgOiAwLCBnb3QgPyAxIDogMCwgLi4uKGdvdCA/IHNhbml0aXplKHRoaXMubGFzdFBvc2l0aW9uKSA6IFtdKV0pO1xuICAgICAgaWYgKGltbWVkaWF0ZSkgYXdhaXQgc2xlZXAoMCk7IC8vIGxldCBVRyByZWRyYXcgYmV0d2VlbiBzeW5jaHJvbm91cyBzdGVwc1xuICAgICAgcmV0dXJuIGdvdCA/IHRoaXMubGFzdFBvc2l0aW9uIDogbnVsbDtcbiAgICB9O1xuICAgIHRyeSB7XG4gICAgICB0aGlzLmxpdmUuc2NhbiA9ICdTY2FubmluZ1x1MjAyNic7XG4gICAgICBhd2FpdCBzdGVwKCdyZXdpbmQnLCAoKSA9PiBjYWxsKCdyZXdpbmQnKSk7XG4gICAgICBsZXQgbWlzc2VzID0gMDtcbiAgICAgIGxldCBwcmV2OiB1bmtub3duW10gfCBudWxsID0gbnVsbDtcbiAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgU0NBTl9NQVhfU1RFUFMgJiYgbWlzc2VzIDwgMzsgaSsrKSB7XG4gICAgICAgIGNvbnN0IHBvcyA9IGF3YWl0IHN0ZXAoaSwgKCkgPT4gY2FsbCgnbW92ZVBsYXliYWNrUG9zaXRpb25Ub05leHRNZWFzdXJlJykpO1xuICAgICAgICBjb25zdCBzYW1lID0gcG9zICE9PSBudWxsICYmIHByZXYgIT09IG51bGwgJiYgcG9zWzBdID09PSBwcmV2WzBdICYmIHBvc1szXSA9PT0gcHJldlszXTtcbiAgICAgICAgbWlzc2VzID0gcG9zID09PSBudWxsIHx8IHNhbWUgPyBtaXNzZXMgKyAxIDogMDtcbiAgICAgICAgaWYgKHBvcykgcHJldiA9IFsuLi5wb3NdO1xuICAgICAgICB0aGlzLmxpdmUuc2NhbiA9IGBTY2FubmluZ1x1MjAyNiAke2kgKyAxfSBzdGVwcywgYmFyIGluZGV4ICR7U3RyaW5nKHBvcz8uWzNdID8/ICc/Jyl9YDtcbiAgICAgIH1cbiAgICAgIGlmICh0eXBlb2Ygc3RhcnRTZWMgPT09ICdudW1iZXInKSBhd2FpdCBzdGVwKCdyZXN0b3JlJywgKCkgPT4gY2FsbCgnc2V0UGxheVBvc2l0aW9uQnlUaW1lJywgc3RhcnRTZWMpKTtcbiAgICAgIHRoaXMuc2NhblJlc3VsdCA9IHtcbiAgICAgICAgc3RhcnRTZWMsXG4gICAgICAgIHJvd0Zvcm1hdDogJ3N0ZXAsIG1zIHVudGlsIGEgcG9zaXRpb24gZXZlbnQsIGV2ZW50IHdhcyBzeW5jaHJvbm91cyAoMS8wKSwgZ290IGFuIGV2ZW50ICgxLzApLCB0aGVuIHRoZSBldmVudCBhcmdzOiBzZWMsIGFyZzEsIHBhZ2VJbmRleCwgbWVhc3VyZUluZGV4LCBldmVudEluZGV4LCBzdGFmZk51bWJlcicsXG4gICAgICAgIHJvd3MsXG4gICAgICB9O1xuICAgICAgdGhpcy5saXZlLnNjYW4gPSBgRG9uZTogJHtyb3dzLmxlbmd0aH0gc3RlcHMuIFlvdSBjYW4gc2F2ZSB0aGUgcmVwb3J0LmA7XG4gICAgfSBjYXRjaCAoZXJyKSB7XG4gICAgICB0aGlzLnNjYW5SZXN1bHQgPSB7IHN0YXJ0U2VjLCByb3dzLCBlcnJvcjogU3RyaW5nKGVycikgfTtcbiAgICAgIHRoaXMubGl2ZS5zY2FuID0gYFNjYW4gZmFpbGVkOiAke1N0cmluZyhlcnIpfWA7XG4gICAgfSBmaW5hbGx5IHtcbiAgICAgIHRoaXMuc2Nhbm5pbmcgPSBmYWxzZTtcbiAgICB9XG4gIH1cblxuICByZXBvcnQoKTogdW5rbm93biB7XG4gICAgcmV0dXJuIHtcbiAgICAgIGxpdmU6IHRoaXMubGl2ZSxcbiAgICAgIGxvY2F0ZWQ6IHRoaXMubG9jYXRlZCxcbiAgICAgIGxvY2F0ZUF0dGVtcHRzOiB0aGlzLmxvY2F0ZUF0dGVtcHRzLFxuICAgICAgcHJvYmxlbXM6IHRoaXMucHJvYmxlbXMsXG4gICAgICBjYWxsQ291bnRzOiB0aGlzLmNhbGxDb3VudHMsXG4gICAgICBjYWxsYmFja0NvdW50czogdGhpcy5jYWxsYmFja0NvdW50cyxcbiAgICAgIHBvc2l0aW9uRm9ybWF0OiAndCAod2FsbCBtcyksIGN0eFRpbWUsIHRoZW4gdGhlIGNhbGxiYWNrIGFyZ3M6IHNlYywgYXJnMSwgcGFnZUluZGV4LCBtZWFzdXJlSW5kZXgsIGV2ZW50SW5kZXgsIHN0YWZmTnVtYmVyJyxcbiAgICAgIHBvc2l0aW9uczogdGhpcy5wb3NpdGlvbnMsXG4gICAgICBzZWNvbmRzRm9ybWF0OiAndCAod2FsbCBtcyksIHJlcXVlc3Qgc2VudCAod2FsbCBtcyksIGFuc3dlcmVkIGR1cmluZyB0aGUgcmVxdWVzdCBjYWxsICgxLzApLCBzZWMsIGN0eFRpbWUsIG91dHB1dFRpbWVzdGFtcC5jb250ZXh0VGltZSwgb3V0cHV0VGltZXN0YW1wLnBlcmZvcm1hbmNlVGltZSAod2FsbCBtcyknLFxuICAgICAgc2Vjb25kczogdGhpcy5zZWNvbmRzLFxuICAgICAgYmFyU2NhbjogdGhpcy5zY2FuUmVzdWx0LFxuICAgICAgc3RvcmU6IHN0b3JlU25hcHNob3QoKSxcbiAgICB9O1xuICB9XG59XG5cbi8qKiBVRydzIHBhZ2UgZGF0YSByZWxldmFudCB0byB0aGUgcGxheWVyLCBpbmNsdWRpbmcgaXRzIG93biB2aWRlbyBzeW5jICh0YWJfdmlldy50YWJWaWRlb1N5bmMpLiAqL1xuZnVuY3Rpb24gc3RvcmVTbmFwc2hvdCgpOiB1bmtub3duIHtcbiAgdHJ5IHtcbiAgICBjb25zdCBkYXRhID0gKHdpbmRvdyBhcyB1bmtub3duIGFzIHsgVUdBUFA/OiB7IHN0b3JlPzogeyBwYWdlPzogeyBkYXRhPzogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfSB9IH0gfSkuVUdBUFA/LnN0b3JlPy5wYWdlPy5kYXRhO1xuICAgIGlmICghZGF0YSB8fCB0eXBlb2YgZGF0YSAhPT0gJ29iamVjdCcpIHJldHVybiBudWxsO1xuICAgIGNvbnN0IHRhYlZpZXcgPSBkYXRhLnRhYl92aWV3IGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgdW5kZWZpbmVkO1xuICAgIGNvbnN0IHRhYiA9IGRhdGEudGFiIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgdW5kZWZpbmVkO1xuICAgIGNvbnN0IGpzb24gPSBKU09OLnN0cmluZ2lmeSh0YWJWaWV3Py50YWJWaWRlb1N5bmMgPz8gbnVsbCk7XG4gICAgcmV0dXJuIHtcbiAgICAgIGRhdGFLZXlzOiBPYmplY3Qua2V5cyhkYXRhKSxcbiAgICAgIHRhYlZpZXdLZXlzOiB0YWJWaWV3ID8gT2JqZWN0LmtleXModGFiVmlldykgOiBudWxsLFxuICAgICAgdGFiVmlkZW9TeW5jOiBqc29uLmxlbmd0aCA+IDUwXzAwMCA/IGAke2pzb24uc2xpY2UoMCwgNTBfMDAwKX1cdTIwMjZgIDogKEpTT04ucGFyc2UoanNvbikgYXMgdW5rbm93biksXG4gICAgICB0YWI6IHRhYiA/IE9iamVjdC5mcm9tRW50cmllcyhPYmplY3QuZW50cmllcyh0YWIpLmZpbHRlcigoWywgdl0pID0+IHYgPT09IG51bGwgfHwgdHlwZW9mIHYgIT09ICdvYmplY3QnKS5tYXAoKFtrLCB2XSkgPT4gW2ssIHR5cGVvZiB2ID09PSAnc3RyaW5nJyA/IHYuc2xpY2UoMCwgMjAwKSA6IHZdKSkgOiBudWxsLFxuICAgIH07XG4gIH0gY2F0Y2ggKGVycikge1xuICAgIHJldHVybiB7IGVycm9yOiBTdHJpbmcoZXJyKSB9O1xuICB9XG59XG4iLCAiLy8gU3RhcnRzIHRoZSBwcm9iZSAoTUFJTiB3b3JsZCwgZG9jdW1lbnRfc3RhcnQpIGFuZCBhbnN3ZXJzIHRoZSBwYW5lbC5cblxuaW1wb3J0IHsgUFJPQkVfVkVSU0lPTiwgaXNQcm9iZUNvbW1hbmQsIHR5cGUgUHJvYmVSZXBseSB9IGZyb20gJy4uLy4uLy4uL3NoYXJlZC9wcm9iZSc7XG5pbXBvcnQgeyBpbnN0YWxsQXVkaW9Ib29rcyB9IGZyb20gJy4vYXVkaW8nO1xuaW1wb3J0IHsgRG9tUmVjb3JkZXIsIGRvbUludmVudG9yeSwgcHJvYmVGcmFtZXdvcmtzLCByZWFkUGFnZVN0b3JlIH0gZnJvbSAnLi9kb20nO1xuaW1wb3J0IHsgc2VhcmNoR2xvYmFscywgc2VhcmNoUGFnZVN0b3JlLCBzbmFwc2hvdEdsb2JhbHMgfSBmcm9tICcuL2dsb2JhbHMnO1xuaW1wb3J0IHsgaW5zdGFsbE1pc2NIb29rcyB9IGZyb20gJy4vbWlzYyc7XG5pbXBvcnQgeyBpbnN0YWxsTmV0d29ya0hvb2tzIH0gZnJvbSAnLi9uZXR3b3JrJztcbmltcG9ydCB7IFByb2JlU3RhdGUgfSBmcm9tICcuL3N0YXRlJztcbmltcG9ydCB7IFh0elJlY29yZGVyIH0gZnJvbSAnLi94dHonO1xuXG5leHBvcnQgZnVuY3Rpb24gc3RhcnRQcm9iZSgpOiB2b2lkIHtcbiAgY29uc3Qgc3RhdGUgPSBuZXcgUHJvYmVTdGF0ZSgpO1xuICBpbnN0YWxsTmV0d29ya0hvb2tzKHN0YXRlKTtcbiAgY29uc3QgYXVkaW8gPSBpbnN0YWxsQXVkaW9Ib29rcyhzdGF0ZSk7XG4gIGluc3RhbGxNaXNjSG9va3Moc3RhdGUpO1xuICBjb25zdCBkb20gPSBuZXcgRG9tUmVjb3JkZXIoc3RhdGUpO1xuICBkb20ubG9nSW50ZXJhY3Rpb25zKCk7XG4gIGNvbnN0IHh0eiA9IG5ldyBYdHpSZWNvcmRlcihzdGF0ZSk7XG4gIHh0ei5zdGFydCgpO1xuXG4gIC8vIFNraXAgdGhlIHBhZ2UncyBvd24gc3RhcnQtdXAgY2h1cm47IGJlZ2luIGNvdW50aW5nIERPTSBjaGFuZ2VzIG9uY2UgaXQgaGFzIHNldHRsZWQuXG4gIGNvbnN0IGFmdGVyTG9hZCA9ICgpOiB2b2lkID0+IHtcbiAgICB3aW5kb3cuc2V0VGltZW91dCgoKSA9PiB7XG4gICAgICB0cnkge1xuICAgICAgICBzdGF0ZS5lYXJseUdsb2JhbHMgPSBzbmFwc2hvdEdsb2JhbHMoKTtcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICAvKiBpZ25vcmUgKi9cbiAgICAgIH1cbiAgICAgIGRvbS5vYnNlcnZlKCk7XG4gICAgfSwgMjAwMCk7XG4gIH07XG4gIGlmIChkb2N1bWVudC5yZWFkeVN0YXRlID09PSAnY29tcGxldGUnKSBhZnRlckxvYWQoKTtcbiAgZWxzZSB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcignbG9hZCcsIGFmdGVyTG9hZCwgeyBvbmNlOiB0cnVlIH0pO1xuXG4gIC8vICcvJyA9IHNhbWUtb3JpZ2luIG9ubHkgKGFsc28gdmFsaWQgZm9yIG9wYXF1ZSBvcmlnaW5zLCB1bmxpa2UgbG9jYXRpb24ub3JpZ2luKS5cbiAgY29uc3QgcmVwbHkgPSAobWVzc2FnZTogUHJvYmVSZXBseSk6IHZvaWQgPT4gd2luZG93LnBvc3RNZXNzYWdlKG1lc3NhZ2UsICcvJyk7XG5cbiAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ21lc3NhZ2UnLCAoZSkgPT4ge1xuICAgIGlmIChlLnNvdXJjZSAhPT0gd2luZG93IHx8ICFpc1Byb2JlQ29tbWFuZChlLmRhdGEpKSByZXR1cm47XG4gICAgaWYgKGUuZGF0YS5raW5kID09PSAnbWFyaycpIHtcbiAgICAgIHN0YXRlLmNvdW50cy5tYXJrZXJzKys7XG4gICAgICBzdGF0ZS5yZWNvcmQoc3RhdGUubWFya2VycywgJ21hcmtlcicsIHsgbGFiZWw6IGUuZGF0YS5sYWJlbC5zbGljZSgwLCAyMDApIH0pO1xuICAgIH0gZWxzZSBpZiAoZS5kYXRhLmtpbmQgPT09ICdzY2FuQmFycycpIHtcbiAgICAgIHZvaWQgeHR6LnNjYW5CYXJzKCk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbnN0IHJlcG9ydCA9IGJ1aWxkUmVwb3J0KHN0YXRlLCBkb20sIGF1ZGlvLmRlc2NyaWJlKCksIHh0eik7XG4gICAgICAgIGNvbnN0IHRhYklkID0gLyhcXGR7Myx9KSg/OlsvPyNdfCQpLy5leGVjKGxvY2F0aW9uLnBhdGhuYW1lKT8uWzFdID8/ICdwYWdlJztcbiAgICAgICAgY29uc3Qgc3RhbXAgPSBuZXcgRGF0ZSgpLnRvSVNPU3RyaW5nKCkucmVwbGFjZSgvWzouXS9nLCAnLScpLnNsaWNlKDAsIDE5KTtcbiAgICAgICAgcmVwbHkoeyB1Z3BhUHJvYmU6ICdyZXBseScsIGtpbmQ6ICdyZXBvcnQnLCBmaWxlTmFtZTogYHVncGEtcHJvYmUtJHt0YWJJZH0tJHtzdGFtcH0uanNvbmAsIGpzb246IEpTT04uc3RyaW5naWZ5KHJlcG9ydCkgfSk7XG4gICAgICB9IGNhdGNoIChlcnIpIHtcbiAgICAgICAgcmVwbHkoeyB1Z3BhUHJvYmU6ICdyZXBseScsIGtpbmQ6ICdlcnJvcicsIGRldGFpbDogYEJ1aWxkaW5nIHRoZSByZXBvcnQgZmFpbGVkOiAke1N0cmluZyhlcnIpfWAgfSk7XG4gICAgICB9XG4gICAgfVxuICB9KTtcblxuICAvLyA0IEh6LCBzbyB0aGUgcGFuZWwncyBsaXZlIHJlYWRvdXQgb2YgVUcncyBwbGF5ZXIga2VlcHMgdXAuXG4gIHdpbmRvdy5zZXRJbnRlcnZhbCgoKSA9PiByZXBseSh7IHVncGFQcm9iZTogJ3JlcGx5Jywga2luZDogJ3N0YXR1cycsIHNpbmNlTXM6IHN0YXRlLnN0YXJ0ZWRNcywgY291bnRzOiB7IC4uLnN0YXRlLmNvdW50cyB9LCB4dHo6IHsgLi4ueHR6LmxpdmUgfSB9KSwgMjUwKTtcbiAgY29uc29sZS5pbmZvKCdbVUcgUGxheS1BbG9uZ10gcHJvYmUgaXMgcmVjb3JkaW5nIG9uIHRoaXMgcGFnZScpO1xufVxuXG5mdW5jdGlvbiBidWlsZFJlcG9ydChzdGF0ZTogUHJvYmVTdGF0ZSwgZG9tOiBEb21SZWNvcmRlciwgYXVkaW86IHVua25vd24sIHh0ejogWHR6UmVjb3JkZXIpOiB1bmtub3duIHtcbiAgY29uc3QgcGFnZVN0b3JlID0gcmVhZFBhZ2VTdG9yZSgpO1xuICByZXR1cm4ge1xuICAgIHByb2JlVmVyc2lvbjogUFJPQkVfVkVSU0lPTixcbiAgICB1cmw6IGxvY2F0aW9uLmhyZWYsXG4gICAgdGl0bGU6IGRvY3VtZW50LnRpdGxlLFxuICAgIHN0YXJ0ZWRBdDogbmV3IERhdGUoc3RhdGUuc3RhcnRlZE1zKS50b0lTT1N0cmluZygpLFxuICAgIHNhdmVkQXQ6IG5ldyBEYXRlKCkudG9JU09TdHJpbmcoKSxcbiAgICBzdGFydGVkTXM6IE1hdGgucm91bmQoc3RhdGUuc3RhcnRlZE1zKSxcbiAgICB1c2VyQWdlbnQ6IG5hdmlnYXRvci51c2VyQWdlbnQsXG4gICAgY291bnRzOiBzdGF0ZS5jb3VudHMsXG4gICAga2luZENvdW50czogc3RhdGUua2luZENvdW50cyxcbiAgICB4dHo6IHsgLi4uKHh0ei5yZXBvcnQoKSBhcyBvYmplY3QpLCBldmVudHM6IHN0YXRlLnh0ekV2ZW50cyB9LFxuICAgIG1hcmtlcnM6IHN0YXRlLm1hcmtlcnMsXG4gICAgaW50ZXJhY3Rpb25zOiBzdGF0ZS5pbnRlcmFjdGlvbnMsXG4gICAgbmF2aWdhdGlvbnM6IHN0YXRlLm5hdmlnYXRpb25zLFxuICAgIHBhZ2VFcnJvcnM6IHN0YXRlLnBhZ2VFcnJvcnMsXG4gICAgd29ya2Vyc0FuZFdhc206IHN0YXRlLm1pc2MsXG4gICAgbmV0d29yazogc3RhdGUubmV0d29yayxcbiAgICBhdWRpbzogeyAuLi4oYXVkaW8gYXMgb2JqZWN0KSwgZXZlbnRzOiBzdGF0ZS5hdWRpb0V2ZW50cywgY2xvY2tTYW1wbGVzOiBzdGF0ZS5jbG9ja1NhbXBsZXMgfSxcbiAgICBtZWRpYTogeyBldmVudHM6IHN0YXRlLm1lZGlhRXZlbnRzIH0sXG4gICAgZG9tOiB7IC4uLihkb20uc3VtbWFyeSgpIGFzIG9iamVjdCksIGludmVudG9yeTogZG9tSW52ZW50b3J5KCkgfSxcbiAgICBmcmFtZXdvcmtzOiBwcm9iZUZyYW1ld29ya3MoZG9tKSxcbiAgICBnbG9iYWxzOiB7IGF0TG9hZDogc3RhdGUuZWFybHlHbG9iYWxzLCBhdFNhdmU6IHNuYXBzaG90R2xvYmFscygpLCBzZWFyY2g6IHNlYXJjaEdsb2JhbHMoKSB9LFxuICAgIHBhZ2VTdG9yZVNlYXJjaDogc2VhcmNoUGFnZVN0b3JlKHBhZ2VTdG9yZSksXG4gIH07XG59XG4iLCAiLy8gTUFJTi13b3JsZCBzY3JpcHQgb24gVUcgcGFnZXMgKFBST0RVQ1QubWQgXHUwMEE3Ny4xIFwidWctbWFpblwiKTogcHJvYmVzIGFuZCBob29rcyBvbmx5LFxuLy8gbm8gYXBwIGxvZ2ljLiBSdW5zIGF0IGRvY3VtZW50X3N0YXJ0LCBiZWZvcmUgVUcncyBvd24gc2NyaXB0cy5cbi8vIC0gVGhlIFVHIGJyaWRnZSAoc3JjL2FkYXB0ZXJzL3VnL21haW4vYnJpZGdlLnRzKSBhbHdheXMgcnVuczsgaXQgc3RheXMgaWRsZSBvbiBwYWdlc1xuLy8gICB3aXRob3V0IFVHJ3MgcGxheWVyLlxuLy8gLSBUaGUgVUcgcHJvYmUgc3RheXMgaW5lcnQgdW5sZXNzIGFybWVkIGZyb20gaXRzIHBhbmVsLlxuXG5pbXBvcnQgeyBVZ0JyaWRnZSB9IGZyb20gJy4uLy4uL2FkYXB0ZXJzL3VnL21haW4vYnJpZGdlJztcbmltcG9ydCB7IHByb2JlQXJtZWRBdCB9IGZyb20gJy4uLy4uL3NoYXJlZC9wcm9iZSc7XG5pbXBvcnQgeyBzdGFydFByb2JlIH0gZnJvbSAnLi9wcm9iZS9yZWNvcmRlcic7XG5cbnRyeSB7XG4gIG5ldyBVZ0JyaWRnZSgpLnN0YXJ0KCk7XG59IGNhdGNoIChlcnIpIHtcbiAgY29uc29sZS53YXJuKCdbVUcgUGxheS1BbG9uZ10gVUcgYnJpZGdlIGZhaWxlZCB0byBzdGFydCcsIGVycik7XG59XG5cbmlmIChwcm9iZUFybWVkQXQobG9jYWxTdG9yYWdlKSAhPT0gbnVsbCkge1xuICB0cnkge1xuICAgIHN0YXJ0UHJvYmUoKTtcbiAgfSBjYXRjaCAoZXJyKSB7XG4gICAgY29uc29sZS53YXJuKCdbVUcgUGxheS1BbG9uZ10gcHJvYmUgZmFpbGVkIHRvIHN0YXJ0JywgZXJyKTtcbiAgfVxufVxuIl0sCiAgIm1hcHBpbmdzIjogIjs7O0FBVU8sTUFBTSxpQkFBaUI7QUFPdkIsTUFBTSxrQkFBa0IsQ0FBQyxNQUM5QixPQUFPLE1BQU0sWUFBWSxNQUFNLFFBQVMsRUFBK0IsZUFBZTs7O0FDSGpGLE1BQU0sa0JBQWtCO0FBQ3hCLE1BQU0scUJBQXFCO0FBNEIzQixXQUFTLGFBQWEsT0FBcUM7QUFDaEUsUUFBSSxPQUFPLFVBQVUsWUFBWSxVQUFVLEtBQU0sUUFBTztBQUN4RCxVQUFNLElBQUk7QUFDVixXQUFPLE9BQU8sRUFBRSxpQkFBaUIsY0FBYyxPQUFPLEVBQUUsY0FBYyxZQUFZLFNBQVMsS0FBSyxtQkFBbUI7QUFBQSxFQUNySDtBQUdPLFdBQVMsa0JBQWtCLEtBQW9DO0FBQ3BFLFVBQU0sU0FBVSxJQUFnQyxlQUFlO0FBRS9ELFFBQUksQ0FBQyxNQUFNLFFBQVEsTUFBTSxLQUFLLE9BQU8sU0FBUyxNQUFNLFVBQVUsS0FBTSxRQUFPO0FBQzNFLFVBQU0sTUFBc0MsRUFBRSxLQUFLLEtBQUs7QUFFeEQsV0FBTyxLQUFLLENBQUMsQ0FBQyxRQUFRLEtBQUssSUFBSSxDQUFDLElBQUksS0FBSyxPQUFPLENBQUMsRUFBRSxHQUFHLENBQUMsR0FBRyxDQUFDLFFBQWlCO0FBQzFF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LGFBQWEsTUFBTTtBQUFBLE1BQ25CLFlBQVksTUFBTTtBQUFBLE1BQ2xCLGdCQUFnQixNQUFNO0FBQUEsTUFDdEIsU0FBUyxNQUFNO0FBQUEsTUFDZixPQUFPLEVBQUUsR0FBSSxPQUFrQixRQUFRLE1BQU0sYUFBYSxjQUFjLE1BQU0sYUFBYTtBQUFBLE1BQzNGLE9BQU8sRUFBRSxRQUFRLE1BQU0sWUFBWTtBQUFBLE1BQ25DLEtBQUssRUFBRSxHQUFJLElBQUksUUFBUSxHQUFjLFdBQVcsYUFBYSxFQUFFO0FBQUEsTUFDL0QsWUFBWSxnQkFBZ0IsR0FBRztBQUFBLE1BQy9CLFNBQVMsRUFBRSxRQUFRLE1BQU0sY0FBYyxRQUFRLGdCQUFnQixHQUFHLFFBQVEsY0FBYyxFQUFFO0FBQUEsTUFDMUYsaUJBQWlCLGdCQUFnQixTQUFTO0FBQUEsSUFDNUM7QUFBQSxFQUNGOzs7QUM5RUEsTUFBSTtBQUNGLFFBQUksU0FBUyxFQUFFLE1BQU07QUFBQSxFQUN2QixTQUFTLEtBQUs7QUFDWixZQUFRLEtBQUssNkNBQTZDLEdBQUc7QUFBQSxFQUMvRDtBQUVBLE1BQUksYUFBYSxZQUFZLE1BQU0sTUFBTTtBQUN2QyxRQUFJO0FBQ0YsaUJBQVc7QUFBQSxJQUNiLFNBQVMsS0FBSztBQUNaLGNBQVEsS0FBSyx5Q0FBeUMsR0FBRztBQUFBLElBQzNEO0FBQUEsRUFDRjsiLAogICJuYW1lcyI6IFsid2FsbE1zIiwgIndhbGxNcyIsICJ3YWxsTXMiLCAid2FsbE1zIiwgIlNDQU5fTUFYX1NURVBTIiwgIlNDQU5fU1RFUF9USU1FT1VUX01TIiwgInNsZWVwIiwgIndhbGxNcyJdCn0K
