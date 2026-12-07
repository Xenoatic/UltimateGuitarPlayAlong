import { describe, expect, it } from 'vitest';
import { resolveLayers } from './map-layers';
import { SYNCMAP_SCHEMA, type SyncMap } from './syncmap';

const map = (vSec: number): SyncMap => ({
  schema: SYNCMAP_SCHEMA,
  ugTabId: '1',
  ugTabUrl: '',
  ugFingerprint: { performedBars: 2, timelineHash: 'x' },
  videoId: 'v',
  videoDurationSec: null,
  isDefault: true,
  createdAt: '',
  updatedAt: '',
  tapMode: 'downbeat',
  offsets: { tapLatencyMs: 0, avOffsetMs: 0 },
  song: { speed: 'off', lyricsMs: 0, startSec: 0 },
  smoothing: 'strong',
  takes: [],
  anchors: [{ bar: 0, beat: 0, vSec, src: 'fit', pinned: false, flag: null }],
  sectionBreaks: [],
  unsyncedBars: [],
  notes: '',
});

describe('map layers (bundled file vs local edits)', () => {
  const file = { hash: 'h1', map: map(1) };

  it('uses the file when there are no local edits, and nothing when there is neither', () => {
    expect(resolveLayers(null, file, null)).toEqual({ source: 'bundled', useLocal: false, dropLocal: false });
    expect(resolveLayers(null, null, null).source).toBe('none');
  });

  it('a local map with no file is local', () => {
    expect(resolveLayers(map(2), null, null)).toEqual({ source: 'local', useLocal: true, dropLocal: false });
  });

  it('drops a local copy that is the same as the file (e.g. after exporting it into maps/)', () => {
    expect(resolveLayers(map(1), file, null)).toEqual({ source: 'bundled', useLocal: false, dropLocal: true });
  });

  it('local edits on the current file are "edited"; on an older file (or none known) a conflict', () => {
    expect(resolveLayers(map(2), file, 'h1').source).toBe('edited');
    expect(resolveLayers(map(2), file, 'h0').source).toBe('conflict');
    expect(resolveLayers(map(2), file, null).source).toBe('conflict');
  });
});
