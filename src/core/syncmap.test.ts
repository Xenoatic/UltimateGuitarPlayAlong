import { describe, expect, it } from 'vitest';
import { fingerprint, fingerprintMatches, parseSyncMap, recomputeAnchors, slotsFor, syncMapKey, SYNCMAP_SCHEMA, type SyncMapV1 } from './syncmap';
import { buildTimeline } from './timeline';

// 12 bars of 4/4 at 120 bpm (2 s bars), tempo known.
const timeline = buildTimeline({ barStarts: Array.from({ length: 12 }, (_, i) => i * 2), endSec: 24, tempoBpm: 120 });

function map(over: Partial<SyncMapV1> = {}): SyncMapV1 {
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
    firstTapBar: 2,
    recordRate: 1,
    offsets: { tapLatencyMs: 0, avOffsetMs: 0 },
    rawTaps: [],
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

  it('recomputes anchors from raw taps, from the first tap bar, minus the tap latency', () => {
    // Bars 2–11 at video 10 + (T − 4) · 1.05, tapped 30 ms late.
    const rawTaps = Array.from({ length: 10 }, (_, i) => ({ bar: i + 2, beat: 0, vSec: 10 + i * 2 * 1.05 + 0.03 }));
    const r = recomputeAnchors(map({ rawTaps, offsets: { tapLatencyMs: 30, avOffsetMs: 0 } }), timeline);
    expect(r.anchors.map((a) => a.bar)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    r.anchors.forEach((a, i) => expect(a.vSec).toBeCloseTo(10 + i * 2.1, 6));
  });

  it('keeps pinned anchors through a recompute', () => {
    const rawTaps = Array.from({ length: 10 }, (_, i) => ({ bar: i + 2, beat: 0, vSec: 10 + i * 2 }));
    const anchors = [{ bar: 5, beat: 0, vSec: 16.2, src: 'manual' as const, pinned: true, flag: null }];
    const r = recomputeAnchors(map({ rawTaps, anchors }), timeline);
    expect(r.anchors.find((a) => a.bar === 5)).toMatchObject({ vSec: 16.2, pinned: true, src: 'manual' });
  });

  it('validates stored maps', () => {
    expect(parseSyncMap(map()).ok).toBe(true);
    expect(parseSyncMap({ ...map(), schema: 'ugpa.syncmap/9' })).toMatchObject({ ok: false });
    expect(parseSyncMap({ ...map(), anchors: [{ bar: 1, beat: 0, vSec: 'x' }] })).toMatchObject({ ok: false, reason: 'bad anchor' });
    expect(parseSyncMap(null)).toMatchObject({ ok: false });
  });
});
