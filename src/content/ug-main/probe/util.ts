// Helpers for the UG probe. Everything here must be safe to call on arbitrary page
// objects: no getters are invoked while searching, and nothing ever throws into UG's code.

export const wallMs = (): number => performance.timeOrigin + performance.now();

const WORDY_KEY_RE =
  /tempo|bpm|measure|beat|signature|lyric|syllable|cursor|playback|position|speed|tick|repeat|volta|coda|segno|backing|metronome|count_?in|timeline|duration/i;
// "bar" as a word part (bar, bars, barIndex, currentBar, bar_count) but not toolbar/sidebar/barcode.
const BAR_KEY_RE = /^bars?(?:[A-Z_0-9]|$)|[a-z0-9_]Bars?(?:[A-Z_0-9]|$)|_bars?(?:_|$)/;

/** Keys that hint at timing, structure, playback or lyrics. */
export function isInterestingKey(key: string): boolean {
  return WORDY_KEY_RE.test(key) || BAR_KEY_RE.test(key);
}

/** A short description of a value: primitives verbatim (truncated), objects as Ctor{keys}. */
export function describe(value: unknown, max = 100): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'number':
    case 'boolean':
    case 'bigint':
      return String(value);
    case 'string':
      return JSON.stringify(value.length > max ? `${value.slice(0, max)}…` : value);
    case 'undefined':
      return 'undefined';
    case 'symbol':
      return value.toString();
    case 'function':
      return `function ${(value as { name?: string }).name || '(anonymous)'}`;
    default:
      break;
  }
  if (Array.isArray(value)) return `array×${value.length}`;
  if (ArrayBuffer.isView(value)) return `${value.constructor.name}(${value.byteLength} bytes)`;
  let ctor = 'Object';
  let keys: string[] = [];
  try {
    ctor = (value as { constructor?: { name?: string } }).constructor?.name || 'Object';
    keys = Object.keys(value as object);
  } catch {
    // exotic object (cross-origin window, revoked proxy, …)
  }
  return `${ctor}{${keys.slice(0, 12).join(',')}${keys.length > 12 ? ',…' : ''}}`;
}

/** CSS-like path of an element (up to `depth` levels), for reports. */
export function selectorPath(el: Element | null, depth = 6): string {
  const parts: string[] = [];
  for (let e = el; e && parts.length < depth && e.tagName !== 'HTML'; e = e.parentElement) {
    const classes = (e.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 2);
    parts.unshift(e.tagName.toLowerCase() + (e.id ? `#${e.id}` : '') + classes.map((c) => `.${c}`).join(''));
  }
  return parts.join(' > ');
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(binary);
}

/** First bytes as hex and printable ASCII (file-type signatures: "BCFZ", "PK", "FICHIER GUITAR PRO", …). */
export function headOf(bytes: Uint8Array, n = 24): { hex: string; ascii: string } {
  const head = [...bytes.subarray(0, n)];
  return {
    hex: head.map((b) => b.toString(16).padStart(2, '0')).join(' '),
    ascii: head.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join(''),
  };
}

export const MAX_TEXT_BODY = 3_000_000;
export const MAX_BINARY_BODY = 2_000_000;
export const MAX_TOTAL_BODY_BYTES = 40_000_000;

const TRACKER_HOST_RE =
  /google|doubleclick|facebook|amplitude|sentry|hotjar|segment|mixpanel|criteo|adnxs|taboola|outbrain|pubmatic|rubiconproject|amazon-adsystem|scorecardresearch|quantserve|onesignal|clarity\.ms|tiktok|snapchat|bing\.com|yandex|twitter|pinterest|reddit|cookielaw|onetrust|cloudflareinsights|newrelic|nr-data|datadoghq|intercom|branch\.io|appsflyer|adsrvr|casalemedia|openx|indexww|smartadserver|teads|moatads|doubleverify|adsafeprotected/i;

export type BodyPolicy = 'text' | 'binary' | 'meta-only';

/** Which response bodies the probe keeps. `url` must be absolute. */
export function bodyPolicy(url: string, contentType: string): BodyPolicy {
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    return 'meta-only';
  }
  if (TRACKER_HOST_RE.test(host)) return 'meta-only';
  if (/^(audio|video|image|font)\/|event-stream|multipart/i.test(contentType)) return 'meta-only';
  if (/json|text\/|javascript|xml|html/i.test(contentType)) return 'text';
  return 'binary';
}

/** Call stack of the code that made a request (skipping the probe's own frames). */
export function shortStack(skip = 3, lines = 6): string {
  return (new Error().stack ?? '')
    .split('\n')
    .slice(skip, skip + lines)
    .map((s) => s.trim())
    .join(' | ');
}

export interface SearchHit {
  path: string;
  value: string;
}

export interface SearchOptions {
  maxDepth?: number;
  maxNodes?: number;
  maxHits?: number;
  /** Objects not to descend into (DOM nodes, windows, …). */
  skip?: (value: object) => boolean;
}

/**
 * Breadth-first search of an object graph for interesting keys (isInterestingKey).
 * Reads only data properties (getters are reported, never invoked), looks at the
 * first 3 elements of arrays and the first 20 entries of Maps, and handles cycles.
 */
export function searchObject(root: unknown, rootPath: string, opts: SearchOptions = {}): { hits: SearchHit[]; nodes: number; truncated: boolean } {
  const { maxDepth = 5, maxNodes = 30_000, maxHits = 300, skip = () => false } = opts;
  const hits: SearchHit[] = [];
  const seen = new WeakSet<object>();
  const queue: [unknown, string, number][] = [[root, rootPath, 0]];
  let nodes = 0;

  for (let head = 0; head < queue.length; head++) {
    const [value, path, depth] = queue[head]!;
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) continue;
    const obj = value as object;
    if (seen.has(obj)) continue;
    seen.add(obj);
    try {
      if (skip(obj)) continue;
    } catch {
      continue;
    }
    if (++nodes > maxNodes) return { hits, nodes, truncated: true };

    let entries: [string, unknown][];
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
      if (depth < maxDepth && typeof child === 'object') queue.push([child, childPath, depth + 1]);
    }
  }
  return { hits, nodes, truncated: false };
}

function childEntries(obj: object): [string, unknown][] {
  if (Array.isArray(obj)) return obj.slice(0, 3).map((v, i): [string, unknown] => [String(i), v]);
  if (ArrayBuffer.isView(obj)) return [];
  if (obj instanceof Map) {
    const out: [string, unknown][] = [];
    for (const [k, v] of obj) {
      if (out.length >= 20) break;
      out.push([String(k), v]);
    }
    return out;
  }
  if (typeof obj === 'function') return [];
  const descriptors = Object.getOwnPropertyDescriptors(obj);
  return Object.keys(descriptors).map((k): [string, unknown] => {
    const d = descriptors[k]!;
    return [k, 'value' in d ? d.value : '(getter)'];
  });
}

// --- Hooking helpers: run our code, then always the original; never throw into the page.

/** Wraps an own method of `proto`. `after` receives the original's return value. */
export function wrapMethod(
  proto: object | undefined,
  name: string,
  hooks: { before?: (self: unknown, args: unknown[]) => void; after?: (self: unknown, args: unknown[], result: unknown) => void },
): void {
  if (!proto || !Object.prototype.hasOwnProperty.call(proto, name)) return;
  const original = (proto as Record<string, unknown>)[name];
  if (typeof original !== 'function') return;
  const wrapped = function (this: unknown, ...args: unknown[]): unknown {
    try {
      hooks.before?.(this, args);
    } catch {
      /* ignore */
    }
    const result = (original as (...a: unknown[]) => unknown).apply(this, args);
    try {
      hooks.after?.(this, args, result);
    } catch {
      /* ignore */
    }
    return result;
  };
  Object.defineProperty(proto, name, { ...Object.getOwnPropertyDescriptor(proto, name), value: wrapped });
}

/** Wraps the setter of an own accessor property of `proto`. */
export function wrapSetter(proto: object | undefined, prop: string, onSet: (self: unknown, value: unknown) => void): void {
  const d = proto && Object.getOwnPropertyDescriptor(proto, prop);
  if (!proto || !d?.set) return;
  const set = d.set;
  Object.defineProperty(proto, prop, {
    ...d,
    set(this: unknown, value: unknown) {
      try {
        onSet(this, value);
      } catch {
        /* ignore */
      }
      set.call(this, value);
    },
  });
}

/** Wraps the getter of an own accessor property of `proto`. */
export function wrapGetter(proto: object | undefined, prop: string, onGet: (self: unknown, value: unknown) => void): void {
  const d = proto && Object.getOwnPropertyDescriptor(proto, prop);
  if (!proto || !d?.get) return;
  const get = d.get;
  Object.defineProperty(proto, prop, {
    ...d,
    get(this: unknown) {
      const value: unknown = get.call(this);
      try {
        onGet(this, value);
      } catch {
        /* ignore */
      }
      return value;
    },
  });
}

export const round = (n: number, digits = 4): number => Math.round(n * 10 ** digits) / 10 ** digits;
