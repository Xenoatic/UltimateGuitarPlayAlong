import { describe as group, expect, it } from 'vitest';
import { bodyPolicy, bytesToBase64, describe, headOf, isInterestingKey, searchObject, wrapMethod } from './util';

group('isInterestingKey', () => {
  it.each(['tempo', 'bpm', 'measures', 'timeSignature', 'lyrics', 'cursorX', 'playbackRate', 'bar', 'bars', 'barIndex', 'currentBar', 'bar_count', 'count_in', 'beats'])(
    'accepts %s',
    (key) => expect(isInterestingKey(key)).toBe(true),
  );
  it.each(['toolbar', 'sidebar', 'barcode', 'title', 'user', 'avatar'])('rejects %s', (key) => expect(isInterestingKey(key)).toBe(false));
});

group('describe', () => {
  it('summarises values without dumping them', () => {
    expect(describe(12.5)).toBe('12.5');
    expect(describe('x'.repeat(5), 3)).toBe('"xxx…"');
    expect(describe([1, 2, 3])).toBe('array×3');
    expect(describe({ a: 1, b: 2 })).toBe('Object{a,b}');
    expect(describe(new Uint8Array(4))).toBe('Uint8Array(4 bytes)');
    expect(describe(function play() {})).toBe('function play');
    expect(describe(null)).toBe('null');
  });
});

group('bytes', () => {
  it('base64-encodes and shows the head', () => {
    const bytes = new TextEncoder().encode('BCFZ\u0001rest');
    expect(bytesToBase64(bytes)).toBe(btoa('BCFZ\u0001rest'));
    expect(headOf(bytes, 6)).toEqual({ hex: '42 43 46 5a 01 72', ascii: 'BCFZ.r' });
  });
});

group('bodyPolicy', () => {
  it('keeps tab data and drops trackers and media', () => {
    expect(bodyPolicy('https://tabs.ultimate-guitar.com/api/tab/1', 'application/json; charset=utf-8')).toBe('text');
    expect(bodyPolicy('https://cdn.example.com/song.gp', 'application/octet-stream')).toBe('binary');
    expect(bodyPolicy('https://www.google-analytics.com/collect', 'text/plain')).toBe('meta-only');
    expect(bodyPolicy('https://cdn.example.com/track.mp3', 'audio/mpeg')).toBe('meta-only');
    expect(bodyPolicy('not a url', 'text/plain')).toBe('meta-only');
  });
});

group('searchObject', () => {
  it('finds interesting keys at depth, survives cycles and never runs getters', () => {
    let getterRan = false;
    const root: Record<string, unknown> = {
      store: { player: { state: { currentBar: 12, tempo: 120 } } },
      list: [{ beats: 4 }, { beats: 3 }, { beats: 2 }, { beats: 1 }],
      map: new Map([['lyrics', 'la la']]),
    };
    Object.defineProperty(root, 'speed', { enumerable: true, get: () => { getterRan = true; return 1; } });
    root.self = root;

    const { hits, truncated } = searchObject(root, 'window.app');
    const paths = hits.map((h) => h.path);
    expect(paths).toContain('window.app.store.player.state.currentBar');
    expect(paths).toContain('window.app.store.player.state.tempo');
    expect(paths).toContain('window.app.list[0].beats');
    expect(paths).not.toContain('window.app.list[3].beats'); // only the first 3 elements
    expect(paths).toContain('window.app.map.lyrics');
    expect(hits.find((h) => h.path === 'window.app.speed')?.value).toBe('"(getter)"');
    expect(getterRan).toBe(false);
    expect(truncated).toBe(false);
  });

  it('respects maxDepth', () => {
    const { hits } = searchObject({ a: { b: { tempo: 1 } } }, 'r', { maxDepth: 1 });
    expect(hits).toEqual([]);
  });
});

group('wrapMethod', () => {
  it('runs hooks and the original, and swallows hook errors', () => {
    class Thing {
      add(a: number, b: number): number {
        return a + b;
      }
    }
    const seen: unknown[] = [];
    wrapMethod(Thing.prototype, 'add', {
      before: (_self, args) => seen.push(args),
      after: () => {
        throw new Error('hook bug');
      },
    });
    expect(new Thing().add(2, 3)).toBe(5);
    expect(seen).toEqual([[2, 3]]);
  });
});
