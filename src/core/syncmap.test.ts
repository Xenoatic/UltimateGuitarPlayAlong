import { describe, expect, it } from 'vitest';
import { blankSyncMap, fingerprint, fingerprintMatches, mapStretch, normalizeSong, parseMapFile, parseSyncMap, recomputeAnchors, serializeMapLibrary, slotsFor, serializeSyncMap, songSpeedFactor, syncMapFileName, syncMapKey, SYNCMAP_SCHEMA, type Anchor, type SyncMap } from './syncmap';
import { buildTimeline } from './timeline';

// 12 bars of 4/4 at 120 bpm (2 s bars), tempo known.
const timeline = buildTimeline({ barStarts: Array.from({ length: 12 }, (_, i) => i * 2), endSec: 24, tempoBpm: 120 });

function map(over: Partial<SyncMap> = {}): SyncMap {
  return {
    schema: SYNCMAP_SCHEMA,
    ugTabId: '1',
    ugTabUrl: 'https://tabs.ultimate-guitar.com/tab/x/y-1',
    ugFingerprint: fingerprint(timeline),
    videoId: 'abcdefghijk',
    videoDurationSec: 60,
    isDefault: true,
    createdAt: '',
    updatedAt: '',
    tapMode: 'downbeat',
    offsets: { tapLatencyMs: 0, avOffsetMs: 0 },
    song: { speed: 'off', lyricsMs: 0, startSec: 0 },
    smoothing: 'strong',
    takes: [],
    anchors: [],
    sectionBreaks: [],
    unsyncedBars: [],
    notes: '',
    ...over,
  };
}

describe('syncmap', () => {
  it('builds the storage key', () => {
    expect(syncMapKey('4609304', 'dQw4w9WgXcQ')).toBe('syncmap:4609304:dQw4w9WgXcQ');
  });

  it('lists slots per tap mode', () => {
    expect(slotsFor(timeline, 'downbeat')).toHaveLength(12);
    const beats = slotsFor(timeline, 'beat');
    expect(beats).toHaveLength(48);
    expect(beats[5]).toEqual({ bar: 1, beat: 1, tSec: 2.5 });
  });

  it('notices when the tab changed', () => {
    const m = map();
    expect(fingerprintMatches(m, timeline)).toBe(true);
    const longer = buildTimeline({ barStarts: Array.from({ length: 13 }, (_, i) => i * 2), endSec: 26, tempoBpm: 120 });
    expect(fingerprintMatches(m, longer)).toBe(false);
    const shifted = buildTimeline({ barStarts: Array.from({ length: 12 }, (_, i) => i * 2.01), endSec: 24.12, tempoBpm: 120 });
    expect(fingerprintMatches(m, shifted)).toBe(false);
  });

  it('recomputes anchors from a take, from its first bar, minus the tap latency', () => {
    // Bars 2–11 at video 10 + (T − 4) · 1.05, tapped 30 ms late.
    const taps = Array.from({ length: 10 }, (_, i) => 10 + i * 2 * 1.05 + 0.03);
    const r = recomputeAnchors(map({ takes: [{ bar: 2, beat: 0, taps }], offsets: { tapLatencyMs: 30, avOffsetMs: 0 } }), timeline);
    expect(r.anchors.map((a) => a.bar)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    r.anchors.forEach((a, i) => expect(a.vSec).toBeCloseTo(10 + i * 2.1, 6));
  });

  it('keeps pinned anchors through a recompute', () => {
    const taps = Array.from({ length: 10 }, (_, i) => 10 + i * 2);
    const anchors = [{ bar: 5, beat: 0, vSec: 16.2, src: 'manual' as const, pinned: true, flag: null }];
    const r = recomputeAnchors(map({ takes: [{ bar: 2, beat: 0, taps }], anchors }), timeline);
    expect(r.anchors.find((a) => a.bar === 5)).toMatchObject({ vSec: 16.2, pinned: true, src: 'manual' });
  });

  it('validates stored maps', () => {
    expect(parseSyncMap(map()).ok).toBe(true);
    // An old per-song delay is folded into the bars: same playback, delay 0.
    const delayed = map({ takes: [{ bar: 0, beat: 0, taps: [10, 12] }], anchors: [{ bar: 0, beat: 0, vSec: 10, src: 'fit', pinned: false, flag: null }] });
    delayed.offsets = { tapLatencyMs: 0, avOffsetMs: 250 };
    const folded = parseSyncMap(delayed);
    expect(folded.ok && folded.migrated).toBe(true);
    if (folded.ok) {
      expect(folded.map.offsets.avOffsetMs).toBe(0);
      expect(folded.map.anchors[0]!.vSec).toBeCloseTo(delayed.anchors[0]!.vSec + 0.25, 9);
      expect(folded.map.takes[0]!.taps[1]).toBeCloseTo(12.25, 9);
      expect(folded.map.song.lyricsMs).toBe(delayed.song.lyricsMs + 250);
    }
    expect(parseSyncMap({ ...map(), schema: 'ugpa.syncmap/9' })).toMatchObject({ ok: false });
    expect(parseSyncMap({ ...map(), anchors: [{ bar: 1, beat: 0, vSec: 'x' }] })).toMatchObject({ ok: false, reason: 'bad anchor' });
    expect(parseSyncMap(null)).toMatchObject({ ok: false });
  });

  it('migrates /1 maps: the recording and its punch-ins become takes, anchors kept', () => {
    const { takes: _t, smoothing: _s, ...rest } = map();
    const v1 = {
      ...rest,
      schema: 'ugpa.syncmap/1',
      firstTapBar: 2,
      recordRate: 0.75,
      rawTaps: [{ bar: 2, beat: 0, vSec: 10 }, { bar: 3, beat: 0, vSec: 12 }],
      punches: [{ bar: 6, beat: 0, taps: [20, 22] }],
      anchors: [{ bar: 2, beat: 0, vSec: 10, src: 'fit', pinned: false, flag: null }],
    };
    const r = parseSyncMap(v1);
    expect(r).toMatchObject({ ok: true, migrated: true });
    if (!r.ok) return;
    expect(r.map.schema).toBe(SYNCMAP_SCHEMA);
    expect(r.map.smoothing).toBe('strong');
    expect(r.map.takes).toEqual([{ bar: 2, beat: 0, taps: [10, 12], rate: 0.75 }, { bar: 6, beat: 0, taps: [20, 22] }]);
    expect(r.map.anchors).toHaveLength(1);
    expect(r.map).not.toHaveProperty('rawTaps');
    expect(r.map).not.toHaveProperty('firstTapBar');
  });

  it('writes a map file that reads back the same, and the same content gives the same text', () => {
    const taps = Array.from({ length: 10 }, (_, i) => 10 + i * 2.1 + 1e-7);
    const m = map({ label: 'Band – Song', takes: [{ bar: 2, beat: 0, taps }] });
    m.anchors = recomputeAnchors(m, timeline).anchors;
    const text = serializeSyncMap(m);
    const back = parseSyncMap(JSON.parse(text));
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(serializeSyncMap(back.map)).toBe(text);
    expect(back.map.anchors[3]!.vSec).toBeCloseTo(m.anchors[3]!.vSec, 4);
    // One anchor per line.
    expect(text.split(/\n/).filter((l) => l.includes('"src"'))).toHaveLength(10);
  });

  it('names map files after the song, tab and video', () => {
    expect(syncMapFileName({ label: 'The Kinks – Father Christmas', ugTabId: '4609304', videoId: 'abcdefghijk' })).toBe('the-kinks-father-christmas-4609304-abcdefghijk.json');
    expect(syncMapFileName({ ugTabId: '1', videoId: 'v' })).toBe('1-v.json');
  });
});

describe('song settings (F1, F2, F5, F10)', () => {
  // The band plays 4% faster than UG's tempo: video bar n at 3 + n · 2 / 1.04.
  const fast = (n: number): number => 3 + (n * 2) / 1.04;
  const anchors: Anchor[] = Array.from({ length: 12 }, (_, bar) => ({ bar, beat: 0, vSec: fast(bar), src: 'fit', pinned: false, flag: null }));

  it('reads maps without song settings as the defaults, and keeps them through a file round trip', () => {
    const { song: _drop, ...old } = map();
    const parsed = parseSyncMap(old);
    expect(parsed.ok && parsed.map.song).toEqual({ speed: 'off', lyricsMs: 0, startSec: 0 });
    const withSong = map({ song: { speed: 104, lyricsMs: 40, startSec: 1.25 } });
    const back = parseSyncMap(JSON.parse(serializeSyncMap(withSong)));
    expect(back.ok && back.map.song).toEqual({ speed: 104, lyricsMs: 40, startSec: 1.25 });
  });

  it('replaces broken song values with the defaults', () => {
    expect(normalizeSong({ speed: 'fast', lyricsMs: 'x' })).toEqual({ speed: 'off', lyricsMs: 0, startSec: 0 });
    expect(normalizeSong({ speed: 1000 }).speed).toBe('off');
    expect(normalizeSong({ speed: 'auto' }).speed).toBe('auto');
  });

  it("measures the recording's stretch and turns it into a UG speed factor", () => {
    const m = map({ anchors });
    expect(mapStretch(m, timeline)).toBeCloseTo(1 / 1.04, 6);
    expect(songSpeedFactor({ ...m, song: { speed: 'auto', lyricsMs: 0, startSec: 0 } }, timeline)).toBe(1.04);
    expect(songSpeedFactor({ ...m, song: { speed: 104, lyricsMs: 0, startSec: 0 } }, null)).toBe(1.04);
    expect(songSpeedFactor(m, timeline)).toBe(1); // off
    expect(songSpeedFactor({ ...map(), song: { speed: 'auto', lyricsMs: 0, startSec: 0 } }, timeline)).toBe(1); // no bars: no change
    expect(songSpeedFactor(null, timeline)).toBe(1);
  });

  it('ignores anchors that go backwards when measuring the stretch', () => {
    const bad = anchors.map((a) => (a.bar === 5 ? { ...a, vSec: 0, flag: 'order' as const } : a));
    expect(mapStretch(map({ anchors: bad }), timeline)).toBeCloseTo(1 / 1.04, 6);
  });

  it('makes a blank map that holds only settings', () => {
    const b = blankSyncMap({ ugTabId: '1', ugTabUrl: 'u', videoId: 'v', videoDurationSec: null, timeline: null, tapMode: 'beat', tapLatencyMs: 0, now: 'n' });
    expect(b.takes).toEqual([]);
    expect(b.ugFingerprint.performedBars).toBe(0);
    const parsed = parseSyncMap(JSON.parse(serializeSyncMap(b)));
    expect(parsed.ok).toBe(true);
  });
});

describe('map files with many maps (F11)', () => {
  const a = map({ videoId: 'aaaaaaaaaaa', label: 'A' });
  const b = map({ ugTabId: '2', videoId: 'bbbbbbbbbbb', label: 'B' });

  it('reads a single map, a list, a library and the build bundle', () => {
    expect(parseMapFile(a).maps.map((m) => m.videoId)).toEqual(['aaaaaaaaaaa']);
    expect(parseMapFile([a, b]).maps).toHaveLength(2);
    expect(parseMapFile({ schema: 'ugpa.maplibrary/1', maps: [a, b] }).maps).toHaveLength(2);
    expect(parseMapFile({ schema: 'ugpa.mapbundle/1', files: [{ file: 'x.json', hash: 'h', map: b }] }).maps[0]!.ugTabId).toBe('2');
  });

  it('reports broken entries and keeps the good ones', () => {
    const r = parseMapFile([a, { schema: 'nope' }]);
    expect(r.maps).toHaveLength(1);
    expect(r.problems[0]).toMatch(/map 2: unknown schema/);
  });

  it('round-trips an Export all file', () => {
    const text = serializeMapLibrary([a, b]);
    const r = parseMapFile(JSON.parse(text));
    expect(r.problems).toEqual([]);
    expect(r.maps.map(serializeSyncMap)).toEqual([a, b].map(serializeSyncMap));
  });
});
