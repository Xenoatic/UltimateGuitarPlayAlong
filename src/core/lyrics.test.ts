import { describe, expect, it } from 'vitest';
import { lyricsAt, LINE_HOLD_SEC, type LyricLine } from './lyrics';

const line = (times: number[], section: string | null = null): LyricLine => ({
  sec: times[0]!,
  lastSec: times[times.length - 1]!,
  syllables: times.map((sec, i) => ({ text: `s${i}`, sec, wordStart: true })),
  section,
});

// Two lines close together, then a long instrumental gap before the third.
const LINES = [line([10, 10.5, 11]), line([12, 12.5]), line([40, 41])];

describe('lyricsAt', () => {
  it('shows nothing current before the first line, with it as next', () => {
    expect(lyricsAt(LINES, 5, 1)).toMatchObject({ current: -1, next: 0 });
  });

  it('makes a line current `lead` early, with nothing sung yet', () => {
    expect(lyricsAt(LINES, 9.2, 1)).toMatchObject({ current: 0, next: 1, sung: 0, progress: 0 });
    expect(lyricsAt(LINES, 8.8, 1).current).toBe(-1);
  });

  it('lights syllables as they are sung', () => {
    expect(lyricsAt(LINES, 10.6, 1).sung).toBe(2);
    expect(lyricsAt(LINES, 11, 0.5)).toMatchObject({ current: 0, sung: 3 });
  });

  it('moves to the next line early by the lead, but not before this one is sung', () => {
    // Line 1 starts at 12 (lead 1 s: due at 11), but line 0 is sung until 11.5.
    expect(lyricsAt(LINES, 11.1, 1)).toMatchObject({ current: 0, next: 1 });
    expect(lyricsAt(LINES, 11.6, 1).current).toBe(1);
    // A gap after the line: the lead applies in full.
    expect(lyricsAt(LINES, 39.1, 1).current).toBe(2);
  });

  it('switches when the next line really starts, even if this one is still being sung', () => {
    const tight = [line([10, 11, 12]), line([12.2, 12.6])];
    expect(lyricsAt(tight, 12.1, 1).current).toBe(0);
    expect(lyricsAt(tight, 12.2, 1).current).toBe(1);
  });

  it('drops a line during a long gap, showing the next one coming', () => {
    expect(lyricsAt(LINES, 12.5 + LINE_HOLD_SEC + 1, 1)).toMatchObject({ current: -1, next: 2 });
    expect(lyricsAt(LINES, 39.5, 1).current).toBe(2);
  });

  it('fills the progress with the singing, full once the last syllable is sung', () => {
    // Line 0: syllables at 10, 10.5, 11 (gap 0.5): full at 11.5, though the next line is at 12.
    expect(lyricsAt(LINES, 10.75, 0).progress).toBeCloseTo(0.5, 6);
    expect(lyricsAt(LINES, 11.5, 0).progress).toBe(1);
  });

  it('has no next line after the last', () => {
    expect(lyricsAt(LINES, 40.5, 1)).toMatchObject({ current: 2, next: -1 });
  });

  it('the lead in tab time scales with the speed (1 s at 70% = 0.7 tab s)', () => {
    expect(lyricsAt(LINES, 9.25, 0.7).current).toBe(-1);
    expect(lyricsAt(LINES, 9.35, 0.7).current).toBe(0);
  });
});
