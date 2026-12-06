// Records fetch/XHR traffic, keeping response bodies of data requests (tab data,
// Guitar Pro files) so the adapter can be designed from the real formats.

import type { NetEntry, ProbeState } from './state';
import { MAX_BINARY_BODY, MAX_TEXT_BODY, MAX_TOTAL_BODY_BYTES, bodyPolicy, bytesToBase64, headOf, shortStack, wallMs } from './util';

const NETWORK_CAP = 3000;

export function installNetworkHooks(state: ProbeState): void {
  const absolute = (url: string): string => {
    try {
      return new URL(url, location.href).href;
    } catch {
      return url;
    }
  };

  const newEntry = (api: NetEntry['api'], method: string, url: string): NetEntry => {
    const entry: NetEntry = { id: state.counts.requests + 1, api, method: method.toUpperCase(), url: absolute(url), startMs: wallMs(), stack: shortStack(4) };
    state.counts.requests++;
    if (state.network.length < NETWORK_CAP) state.network.push(entry);
    return entry;
  };

  const keepText = (entry: NetEntry, text: string): void => {
    entry.size = text.length;
    if (text.length > MAX_TEXT_BODY || state.counts.bodyBytes + text.length > MAX_TOTAL_BODY_BYTES) {
      entry.note = 'body not kept (size cap)';
      return;
    }
    entry.body = text;
    entry.bodyEncoding = 'text';
    state.counts.bodyBytes += text.length;
    state.counts.bodies++;
  };

  const keepBinary = (entry: NetEntry, buffer: ArrayBuffer): void => {
    const bytes = new Uint8Array(buffer);
    entry.size = bytes.byteLength;
    entry.head = headOf(bytes);
    const encodedSize = Math.ceil(bytes.byteLength / 3) * 4;
    if (bytes.byteLength > MAX_BINARY_BODY || state.counts.bodyBytes + encodedSize > MAX_TOTAL_BODY_BYTES) {
      entry.note = 'body not kept (size cap)';
      return;
    }
    entry.body = bytesToBase64(bytes);
    entry.bodyEncoding = 'base64';
    state.counts.bodyBytes += encodedSize;
    state.counts.bodies++;
  };

  // --- fetch
  const originalFetch = window.fetch;
  window.fetch = function probeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    let entry: NetEntry | null = null;
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      entry = newEntry('fetch', method, url);
    } catch {
      /* never break the page */
    }
    const promise = originalFetch.call(window, input, init);
    if (entry) {
      const e = entry;
      promise.then(
        (res) => {
          try {
            e.endMs = wallMs();
            e.status = res.status;
            e.contentType = res.headers.get('content-type') ?? '';
            const policy = bodyPolicy(e.url, e.contentType);
            if (policy === 'meta-only') {
              const length = res.headers.get('content-length');
              if (length) e.size = Number(length);
              return;
            }
            const copy = res.clone();
            const read = policy === 'text' ? copy.text().then((t) => keepText(e, t)) : copy.arrayBuffer().then((b) => keepBinary(e, b));
            read.catch((err: unknown) => {
              e.note = `body read failed: ${String(err)}`;
            });
          } catch (err) {
            e.note = `probe error: ${String(err)}`;
          }
        },
        (err: unknown) => {
          e.endMs = wallMs();
          e.note = `request failed: ${String(err)}`;
        },
      );
    }
    return promise;
  };

  // --- XMLHttpRequest
  const xhrEntries = new WeakMap<XMLHttpRequest, NetEntry>();
  const originalOpen = XMLHttpRequest.prototype.open as (...args: unknown[]) => void;
  XMLHttpRequest.prototype.open = function probeOpen(this: XMLHttpRequest, ...args: unknown[]): void {
    try {
      xhrEntries.set(this, newEntry('xhr', String(args[0] ?? 'GET'), String(args[1] ?? '')));
    } catch {
      /* never break the page */
    }
    originalOpen.apply(this, args);
  } as typeof XMLHttpRequest.prototype.open;

  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function probeSend(this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null): void {
    const e = xhrEntries.get(this);
    if (e) {
      e.startMs = wallMs();
      this.addEventListener('loadend', () => {
        try {
          e.endMs = wallMs();
          e.status = this.status;
          e.contentType = this.getResponseHeader('content-type') ?? '';
          if (bodyPolicy(e.url, e.contentType) === 'meta-only') return;
          const type = this.responseType;
          if (type === '' || type === 'text') keepText(e, this.responseText);
          else if (type === 'json') keepText(e, JSON.stringify(this.response));
          else if (type === 'arraybuffer' && this.response) keepBinary(e, this.response as ArrayBuffer);
          else if (type === 'blob' && this.response) void (this.response as Blob).arrayBuffer().then((b) => keepBinary(e, b));
        } catch (err) {
          e.note = `body read failed: ${String(err)}`;
        }
      });
    }
    originalSend.call(this, body);
  };
}
