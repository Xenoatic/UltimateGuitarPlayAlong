import { describe, expect, it } from 'vitest';
import { parseTimeParam, parseYouTubeUrl } from './youtube-url';

const ID = 'dQw4w9WgXcQ';

describe('parseYouTubeUrl', () => {
  it.each([
    [ID],
    [`https://www.youtube.com/watch?v=${ID}`],
    [`https://youtube.com/watch?feature=share&v=${ID}`],
    [`youtube.com/watch?v=${ID}`],
    [`https://m.youtube.com/watch?v=${ID}`],
    [`https://music.youtube.com/watch?v=${ID}&list=RDAMVM`],
    [`https://youtu.be/${ID}`],
    [`https://www.youtube.com/shorts/${ID}`],
    [`https://www.youtube.com/embed/${ID}?rel=0`],
    [`https://www.youtube-nocookie.com/embed/${ID}`],
    [`https://www.youtube.com/live/${ID}`],
  ])('accepts %s', (input) => {
    expect(parseYouTubeUrl(input)).toEqual({ videoId: ID, startSec: 0 });
  });

  it('reads start times', () => {
    expect(parseYouTubeUrl(`https://youtu.be/${ID}?t=95`)?.startSec).toBe(95);
    expect(parseYouTubeUrl(`https://www.youtube.com/watch?v=${ID}&t=1m35s`)?.startSec).toBe(95);
    expect(parseYouTubeUrl(`https://www.youtube.com/embed/${ID}?start=42`)?.startSec).toBe(42);
    expect(parseYouTubeUrl(`https://www.youtube.com/watch?v=${ID}#t=10s`)?.startSec).toBe(10);
  });

  it.each([
    [''],
    ['not a url'],
    ['https://example.com/watch?v=dQw4w9WgXcQ'],
    ['https://www.youtube.com/watch?v=short'],
    ['https://www.youtube.com/channel/UC123'],
  ])('rejects %j', (input) => {
    expect(parseYouTubeUrl(input)).toBeNull();
  });
});

describe('parseTimeParam', () => {
  it.each([
    ['90', 90],
    ['90s', 90],
    ['1m30s', 90],
    ['1h2m3s', 3723],
    ['2m', 120],
    ['12.5', 12.5],
    ['garbage', 0],
    ['', 0],
  ])('%j → %d', (input, expected) => {
    expect(parseTimeParam(input)).toBe(expected);
  });
});
