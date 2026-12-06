// Finds UG's player engine ("xtz") from the page's MAIN world.
//
// Evidence (docs/INVESTIGATION.md, findings Q2/Q3; UG bundles of 2026-12-05):
// - UG's front end is webpack 5. Its runtime patches self.webpackChunkug_react_i18n_es6.push:
//   for a pushed [chunkIds, modules, callback] whose chunk ids are not loaded yet, it calls
//   callback(__webpack_require__), and __webpack_require__.m holds every loaded module factory.
// - One module is the "XTZ API service" { init, api, isInitialized, listeners, setListeners,
//   clearListeners }. Its factory contains XTZ_SERVICE_MARKER (a log text, survives minifying),
//   so we never depend on webpack's numeric module ids or minified export names.
// - service.api wraps the WASM engine: play(countdown), pause(), setPlayPositionByTime(sec),
//   requestPlaybackSecond(), setPlaybackSpeed(x), … each calling _wasmCallSafe(name, …).
// - api._xtzMainWasmModule is the Emscripten Module. The engine calls back into JS through its
//   properties, looked up at call time: onPlaybackPositionChanged(sec, ?, page, measure, event,
//   staff), onPlaybackSecondResponse(sec), onPlaybackStatusChanged(status; 0 = playing), …

export const UG_CHUNK_GLOBAL = 'webpackChunkug_react_i18n_es6';
export const XTZ_SERVICE_MARKER = 'XTZ API service is already initialized';

export interface WebpackRequire {
  (id: string): unknown;
  m: Record<string, unknown>;
}

export type XtzModule = Record<string, unknown>;

/** The player wrapper. Methods are checked at runtime before use: UG can change them. */
export interface XtzApi {
  _wasmCallSafe?: (name: string, returnType: string, argTypes: string[], args: unknown[]) => unknown;
  _xtzMainWasmModule?: XtzModule | null;
  _xtzAudioModule?: { audioContext?: unknown } | null;
  [method: string]: unknown;
}

export interface XtzService {
  api: XtzApi | null;
  isInitialized: boolean;
  listeners: Record<string, unknown>;
  setListeners: (...args: unknown[]) => void;
}

export type XtzLocateResult =
  | { ok: true; service: XtzService; api: XtzApi; module: XtzModule }
  | { ok: false; reason: string };

export function isXtzService(value: unknown): value is XtzService {
  if (typeof value !== 'object' || value === null) return false;
  const s = value as Record<string, unknown>;
  return typeof s.setListeners === 'function' && typeof s.listeners === 'object' && 'api' in s && 'isInitialized' in s;
}

/** Borrows webpack's require function through the chunk array, or null if the runtime isn't there yet. */
export function getWebpackRequire(win: object): WebpackRequire | null {
  const chunks = (win as Record<string, unknown>)[UG_CHUNK_GLOBAL];
  // Before the runtime loads, push is the plain Array one, and our entry would sit in the queue.
  if (!Array.isArray(chunks) || chunks.push === Array.prototype.push) return null;
  const box: { req: WebpackRequire | null } = { req: null };
  // A chunk id that is never real, so the runtime always runs the callback.
  chunks.push([[`ugpa-${Date.now()}-${Math.random()}`], {}, (req: unknown) => {
    if (typeof req === 'function' && typeof (req as { m?: unknown }).m === 'object') box.req = req as WebpackRequire;
  }]);
  return box.req;
}

/**
 * The id of the module whose factory contains `marker`, or null. Reads factory source only.
 * With `skip`, ids already in it are not read again and every id read is added (for polling).
 */
export function findModuleId(req: WebpackRequire, marker: string, skip?: Set<string>): string | null {
  for (const id of Object.keys(req.m)) {
    if (skip?.has(id)) continue;
    skip?.add(id);
    const factory = req.m[id];
    if (typeof factory !== 'function') continue;
    let source: string;
    try {
      source = Function.prototype.toString.call(factory);
    } catch {
      continue;
    }
    if (source.includes(marker)) return id;
  }
  return null;
}

let cachedRequire: WebpackRequire | null = null;
let serviceModuleId: string | null = null;
/** Module ids already searched for the marker (factories don't change once registered). */
let searchedIds = new Set<string>();

/**
 * Locates the XTZ service, its api and the Emscripten Module. Call it only once UG's player
 * exists (canvas#xtz_canvas), so the service module has already run and require() just
 * returns its exports. Failures carry a reason for the diagnostics overlay.
 */
export function locateXtz(win: object): XtzLocateResult {
  // Cached: every getWebpackRequire() call leaves an entry in UG's chunk array.
  const req = (cachedRequire ??= getWebpackRequire(win));
  if (!req) return { ok: false, reason: `webpack runtime not found (${UG_CHUNK_GLOBAL})` };
  serviceModuleId ??= findModuleId(req, XTZ_SERVICE_MARKER, searchedIds);
  if (serviceModuleId === null) return { ok: false, reason: 'XTZ service module not loaded (yet?)' };
  let exports: unknown;
  try {
    exports = req(serviceModuleId);
  } catch (err) {
    return { ok: false, reason: `require(${serviceModuleId}) threw: ${String(err)}` };
  }
  if (typeof exports !== 'object' || exports === null) return { ok: false, reason: 'XTZ service module has no exports' };
  const service = Object.values(exports).find(isXtzService);
  if (!service) return { ok: false, reason: 'XTZ service object not found in its module (shape changed?)' };
  if (!service.isInitialized || !service.api) return { ok: false, reason: 'XTZ service not initialized yet' };
  const module = service.api._xtzMainWasmModule;
  if (typeof module !== 'object' || module === null) return { ok: false, reason: 'api._xtzMainWasmModule missing' };
  return { ok: true, service, api: service.api, module };
}

/** For tests: forget the cached module id. */
export function resetXtzLocateCache(): void {
  cachedRequire = null;
  serviceModuleId = null;
  searchedIds = new Set();
}
