import { describe, expect, it } from 'vitest';
import { parseUgTabId } from './tab-url';

describe('parseUgTabId', () => {
  it('reads the id of a tab page', () => {
    expect(parseUgTabId('https://tabs.ultimate-guitar.com/tab/the-waitresses/christmas-wrapping-official-4609304')).toBe('4609304');
    expect(parseUgTabId('https://tabs.ultimate-guitar.com/tab/artist/song-tabs-123456/?x=1#top')).toBe('123456');
  });

  it('ignores other pages and sites', () => {
    expect(parseUgTabId('https://www.ultimate-guitar.com/explore')).toBeNull();
    expect(parseUgTabId('https://tabs.ultimate-guitar.com/tab/artist')).toBeNull();
    expect(parseUgTabId('https://example.com/tab/a/b-123456')).toBeNull();
    expect(parseUgTabId('not a url')).toBeNull();
  });
});
