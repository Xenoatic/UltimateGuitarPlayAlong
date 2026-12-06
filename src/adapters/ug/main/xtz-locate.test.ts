import { beforeEach, describe, expect, it } from 'vitest';
import { UG_CHUNK_GLOBAL, getWebpackRequire, locateXtz, resetXtzLocateCache } from './xtz-locate';

type Factory = (module: { exports: object }, exports: object, req: unknown) => void;

/** A minimal copy of webpack 5's JSONP runtime, as in UG's ug~runtime bundle. */
function fakeRuntime(modules: Record<string, Factory>) {
  const cache: Record<string, { exports: object }> = {};
  const executed: string[] = [];
  const req = Object.assign(
    (id: string): object => {
      if (cache[id]) return cache[id].exports;
      const m = (cache[id] = { exports: {} });
      executed.push(id);
      modules[id]!(m, m.exports, req);
      return m.exports;
    },
    { m: modules },
  );
  const installed: Record<string, 0> = {};
  const chunks: unknown[] = [];
  const callback = (parentPush: (d: unknown) => number, data: [string[], Record<string, Factory>, ((r: unknown) => void)?]): void => {
    const [ids, more, runtime] = data;
    if (ids.some((id) => installed[id] !== 0)) {
      Object.assign(modules, more);
      runtime?.(req);
    }
    parentPush(data);
    for (const id of ids) installed[id] = 0;
  };
  chunks.push = callback.bind(null, Array.prototype.push.bind(chunks)) as unknown as typeof chunks.push;
  return { win: { [UG_CHUNK_GLOBAL]: chunks }, req, executed };
}

const wasmModule = { onPlaybackPositionChanged: () => {} };
const serviceFactory = (initialized: boolean): Factory =>
  function (_m, exports) {
    const warning = 'XTZ API service is already initialized';
    const service = {
      async init() {
        return warning;
      },
      api: initialized ? { _xtzMainWasmModule: wasmModule, play() {} } : null,
      isInitialized: initialized,
      listeners: {},
      setListeners() {},
      clearListeners() {},
    };
    Object.defineProperty(exports, 'w', { enumerable: true, get: () => service });
  };
const other: Factory = (_m, exports) => Object.assign(exports, { x: 1 });

describe('locateXtz', () => {
  beforeEach(() => resetXtzLocateCache());

  it('reports a missing runtime', () => {
    expect(locateXtz({})).toEqual({ ok: false, reason: expect.stringContaining('webpack runtime not found') });
    // Runtime not loaded yet: plain array push, and nothing is left queued in it.
    const chunks: unknown[] = [];
    expect(getWebpackRequire({ [UG_CHUNK_GLOBAL]: chunks })).toBeNull();
    expect(chunks).toHaveLength(0);
  });

  it('finds the service by its factory text without running other modules', () => {
    const { win, req, executed } = fakeRuntime({ '1': other, '36462': serviceFactory(true), '7': other });
    req('36462'); // UG has already run it
    const r = locateXtz(win);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.module).toBe(wasmModule);
      expect(typeof r.api.play).toBe('function');
    }
    expect(executed).toEqual(['36462']);
  });

  it('waits for the module and for initialization', () => {
    const { win } = fakeRuntime({ '1': other });
    expect(locateXtz(win)).toEqual({ ok: false, reason: expect.stringContaining('not loaded') });
    resetXtzLocateCache(); // a second page (own runtime) in the same test
    const late = fakeRuntime({ '1': other, '36462': serviceFactory(false) });
    expect(locateXtz(late.win)).toEqual({ ok: false, reason: 'XTZ service not initialized yet' });
  });
});
