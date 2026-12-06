// Workers, WebAssembly, SPA navigations and page errors.

import type { ProbeState } from './state';
import { wrapMethod } from './util';

export function installMiscHooks(state: ProbeState): void {
  // Workers: the player might keep time or parse tab files off the main thread.
  for (const name of ['Worker', 'SharedWorker'] as const) {
    const Original = window[name] as unknown as (new (...args: unknown[]) => object) | undefined;
    if (!Original) continue;
    (window as unknown as Record<string, unknown>)[name] = new Proxy(Original, {
      construct(target, args, newTarget) {
        try {
          state.record(state.misc, `${name}.new`, { url: String(args[0]).slice(0, 300) });
        } catch {
          /* ignore */
        }
        return Reflect.construct(target, args, newTarget) as object;
      },
    });
  }

  // WebAssembly: a compiled player engine or audio time-stretcher would show up here.
  const wasm = WebAssembly as unknown as Record<string, unknown>;
  for (const method of ['instantiate', 'instantiateStreaming', 'compile', 'compileStreaming']) {
    const original = wasm[method];
    if (typeof original !== 'function') continue;
    wasm[method] = function (this: unknown, ...args: unknown[]) {
      try {
        const source = args[0];
        const detail = source instanceof Response ? source.url : ArrayBuffer.isView(source) || source instanceof ArrayBuffer ? `${source.byteLength} bytes` : typeof source;
        state.record(state.misc, `WebAssembly.${method}`, { source: String(detail).slice(0, 300) });
      } catch {
        /* ignore */
      }
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    };
  }

  // SPA navigation (Q13): does moving between tabs reload the page?
  const onNavigate = (kind: string) => (_self: unknown, args: unknown[]): void => {
    state.counts.navigations++;
    state.record(state.navigations, kind, { url: String(args[2] ?? location.href).slice(0, 300) });
  };
  wrapMethod(History.prototype, 'pushState', { before: onNavigate('pushState') });
  wrapMethod(History.prototype, 'replaceState', { before: onNavigate('replaceState') });
  window.addEventListener('popstate', () => {
    state.counts.navigations++;
    state.record(state.navigations, 'popstate', { url: location.href });
  });

  // Page errors: also shows whether the probe itself disturbed anything.
  window.addEventListener('error', (e) => {
    state.counts.pageErrors++;
    state.record(state.pageErrors, 'error', { message: String(e.message).slice(0, 300), source: `${e.filename}:${e.lineno}` });
  });
  window.addEventListener('unhandledrejection', (e) => {
    state.counts.pageErrors++;
    state.record(state.pageErrors, 'unhandledrejection', { reason: String(e.reason).slice(0, 300) });
  });
}
