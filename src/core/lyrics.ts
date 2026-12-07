// Timed lyrics and what to show when (PRODUCT.md §5.7, §6.6). Pure: no DOM.
//
// Lines are timed in tab time τ (seconds at 100% speed), from the UG tab's own lyrics. A line
// becomes current `lead` real seconds before its first syllable, so it can be read ahead
// (FR-L4); in tab time that lead is lead × the tab's speed. Syllables light up as they are sung.

export interface LyricSyllable {
  text: string;
  /** Tab time the syllable is sung, or null for text without a time. */
  sec: number | null;
  /** Starts a new word (a space before it). */
  wordStart: boolean;
}

export interface LyricLine {
  /** Tab time of the first timed syllable. */
  sec: number;
  /** Tab time of the last timed syllable. */
  lastSec: number;
  syllables: LyricSyllable[];
  /** The section it belongs to ("Verse 1"), if the source names one. */
  section: string | null;
}

/** The line's text, syllables joined into words. */
export const lineText = (line: LyricLine): string => line.syllables.map((s, i) => (i > 0 && s.wordStart ? ' ' : '') + s.text).join('');

export interface LyricsView {
  /** Index of the current line, or −1 before the first one (or in a long gap). */
  current: number;
  /** Index of the line to show next (−1 after the last). */
  next: number;
  /** How many syllables of the current line have been sung. */
  sung: number;
  /** 0–1 through the current line's singing (for a progress fill). */
  progress: number;
}

/** After a line's last syllable, it stays current this long (tab seconds, at 100%) if the next line is far off. */
export const LINE_HOLD_SEC = 2;
/** The last syllable of a line counts as sung for at most this long (tab seconds), for the progress fill. */
const SYLLABLE_TAIL_SEC = 0.5;

/** When a line has been sung: its last syllable plus that syllable's length (the line's typical syllable gap, at most SYLLABLE_TAIL_SEC). */
function sungEnd(line: LyricLine): number {
  const timed = line.syllables.filter((x) => x.sec !== null).length;
  const tail = timed > 1 ? Math.min(SYLLABLE_TAIL_SEC, (line.lastSec - line.sec) / (timed - 1)) : SYLLABLE_TAIL_SEC;
  return line.lastSec + tail;
}

/**
 * What to show at tab time `tauSec`. `leadTabSec` is the lead time already converted to tab
 * seconds (lead × speed). Lines must be sorted by `sec`.
 */
export function lyricsAt(lines: readonly LyricLine[], tauSec: number, leadTabSec: number): LyricsView {
  // The last line whose (start − lead) has passed.
  let lo = 0;
  let hi = lines.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]!.sec - leadTabSec <= tauSec) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (idx < 0) return { current: -1, next: lines.length ? 0 : -1, sung: 0, progress: 0 };
  // The next line shows early (as "next"), but takes over only once this one has been sung, or
  // when it really starts: close lines must not cut the current one off before its last words.
  while (idx > 0 && tauSec < lines[idx]!.sec && tauSec < sungEnd(lines[idx - 1]!)) idx--;
  const line = lines[idx]!;
  const following = lines[idx + 1];
  // A long instrumental gap after the line: drop it a little after it was sung.
  const doneAt = line.lastSec + LINE_HOLD_SEC;
  if (tauSec > doneAt && (!following || following.sec - leadTabSec > tauSec)) {
    return { current: -1, next: following ? idx + 1 : -1, sung: 0, progress: 0 };
  }
  let sung = 0;
  for (const s of line.syllables) {
    if (s.sec !== null && s.sec > tauSec) break;
    sung++;
  }
  if (tauSec < line.sec) sung = 0;
  // The fill runs with the singing: full once the last syllable has been sung (its length taken as
  // the line's typical syllable gap, at most SYLLABLE_TAIL_SEC), not when the next line starts.
  const end = following ? Math.min(following.sec, sungEnd(line)) : sungEnd(line);
  const progress = Math.min(1, Math.max(0, (tauSec - line.sec) / Math.max(0.001, end - line.sec)));
  return { current: idx, next: following ? idx + 1 : -1, sung, progress };
}
