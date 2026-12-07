import { describe, expect, it } from 'vitest';
import { lineText } from '../../core/lyrics';
import { parseUgLyrics } from './lyrics-markup';

// Made-up words in the shape of UG's markup (INVESTIGATION.md Q3).
const syl = (bar: number, beat: number, ms: number, text: string): string =>
  `[syllable data-measure-index="${bar}" data-beat-index="${beat}" data-time="${ms}"]${text}[/syllable]`;

const MARKUP = [
  '[Intro]',
  '[ch app="x02220"]A[/ch] [ch app="x00232"]D/F#[/ch]',
  '',
  '[Verse 1]',
  `[tab][ch app="x02220"]A[/ch]\n${syl(22, 0, 45892, '&quot;Hel')}${syl(22, 1, 46283, 'lo,&quot;')} ${syl(22, 2, 46544, 'said')} ${syl(22, 3, 46805, 'the')}[/tab]`,
  `${syl(23, 0, 47978, 'foo')} ${syl(23, 1, 48238, 'bar')}${syl(23, 2, 48499, 'baz')}`,
  '',
  '[Chorus]',
  `${syl(30, 0, 60000, 'sing')} ${syl(30, 1, 60500, 'it')}`,
].join('\n');

describe('UG lyrics markup', () => {
  const lines = parseUgLyrics(MARKUP);

  it('makes one line per lyric line, skipping chord lines and headers', () => {
    expect(lines.map(lineText)).toEqual(['"Hello," said the', 'foo barbaz', 'sing it']);
  });

  it('times lines in tab seconds and keeps each syllable time', () => {
    expect(lines[0]!.sec).toBeCloseTo(45.892, 9);
    expect(lines[0]!.lastSec).toBeCloseTo(46.805, 9);
    expect(lines[1]!.syllables.map((s) => s.sec)).toEqual([47.978, 48.238, 48.499]);
  });

  it('joins adjacent syllables into words', () => {
    expect(lines[1]!.syllables.map((s) => s.wordStart)).toEqual([true, true, false]);
  });

  it('remembers the section', () => {
    expect(lines.map((l) => l.section)).toEqual(['Verse 1', 'Verse 1', 'Chorus']);
  });

  it('handles markup with no lyrics', () => {
    expect(parseUgLyrics('[Intro]\n[ch app="x"]G[/ch]')).toEqual([]);
    expect(parseUgLyrics('')).toEqual([]);
  });
});
