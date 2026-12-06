// Globals UG's scripts put on window, and a search through them (and the page
// store) for timing/structure/lyrics keys.

import { describe, searchObject, type SearchHit } from './util';

/** Third-party globals not worth searching. */
const NOISY_GLOBAL_RE = /^(dataLayer|google_tag|googletag|gtag|ga|fbq|_fbq|pbjs|__tcfapi|__cmp|__uspapi|__gpp|OneTrust|Optanon|Sentry|__SENTRY__|amplitude|mixpanel|hj|_hj|webpackChunk|__REACT_DEVTOOLS|__VUE_DEVTOOLS|grecaptcha|apstag|_comscore|COMSCORE|clarity|onesignal)/i;

export function nonStandardGlobals(): string[] {
  const frame = document.createElement('iframe');
  frame.style.display = 'none';
  document.documentElement.append(frame);
  const standard = new Set(Object.getOwnPropertyNames(frame.contentWindow ?? {}));
  frame.remove();
  return Object.getOwnPropertyNames(window).filter((k) => !standard.has(k));
}

export function snapshotGlobals(): unknown[] {
  return nonStandardGlobals().map((key) => {
    let value: unknown;
    try {
      value = (window as unknown as Record<string, unknown>)[key];
    } catch {
      value = '(unreadable)';
    }
    return { key, value: describe(value, 80) };
  });
}

const skipDomAndWindows = (v: object): boolean => v instanceof Node || v === window || v instanceof Window || v instanceof Event;

export function searchGlobals(): { hits: SearchHit[]; searched: string[]; truncated: string[] } {
  const hits: SearchHit[] = [];
  const searched: string[] = [];
  const truncated: string[] = [];
  for (const key of nonStandardGlobals()) {
    if (NOISY_GLOBAL_RE.test(key)) continue;
    let value: unknown;
    try {
      value = (window as unknown as Record<string, unknown>)[key];
    } catch {
      continue;
    }
    if (!value || (typeof value !== 'object' && typeof value !== 'function')) continue;
    searched.push(key);
    const result = searchObject(value, `window.${key}`, { maxDepth: 5, maxNodes: 15_000, maxHits: 150, skip: skipDomAndWindows });
    hits.push(...result.hits);
    if (result.truncated) truncated.push(key);
    if (hits.length > 1500) break;
  }
  return { hits, searched, truncated };
}

export function searchPageStore(store: unknown): { hits: SearchHit[]; truncated: boolean } | null {
  if (!store) return null;
  const { hits, truncated } = searchObject(store, 'store', { maxDepth: 9, maxNodes: 60_000, maxHits: 600 });
  return { hits, truncated };
}
