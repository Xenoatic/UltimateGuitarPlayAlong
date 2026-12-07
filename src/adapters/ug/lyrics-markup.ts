// UG's lyrics markup (INVESTIGATION.md Q3): the `lyrics` string of the tab's
// /v1/tab/pro/meta response. Lines are separated by newlines; section headers are lines like
// "[Verse 1]"; chord lines hold [ch app="…"]G[/ch] tags; [tab]…[/tab] wraps a chord line and its
// lyric line. Sung text is in timed syllables:
//   [syllable data-measure-index="22" data-beat-index="0" data-time="45892"]Hel[/syllable]
// data-time is in ms of tab time. Syllables separated by a space start a new word; adjacent ones
// belong to the same word.

import type { LyricLine, LyricSyllable } from '../../core/lyrics';

const SYLLABLE_RE = /\[syllable([^\]]*)\]([\s\S]*?)\[\/syllable\]/g;
const SECTION_RE = /^\s*\[([^\]="/]+)\]\s*$/;
const TAGS = new Set(['tab', 'ch', 'syllable']);

const ENTITIES: Record<string, string> = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' };
const decode = (s: string): string => s.replace(/&(amp|quot|#39|apos|lt|gt|nbsp);/g, (m) => ENTITIES[m] ?? m);

/** Removes chords and other tags from text between syllables. */
const stripTags = (s: string): string => s.replace(/\[ch[^\]]*\][\s\S]*?\[\/ch\]/g, '').replace(/\[\/?[a-z]+[^\]]*\]/g, '');

const attr = (attrs: string, name: string): string | null => {
  const m = new RegExp(`${name}="([^"]*)"`).exec(attrs);
  return m ? m[1]! : null;
};

/**
 * Text between syllables: any words in it become untimed syllables. Returns whether the next
 * syllable starts a new word (the gap ends in whitespace; an empty gap joins the two).
 */
function gapSyllables(gap: string, out: LyricSyllable[]): boolean {
  const text = decode(stripTags(gap));
  text.split(/\s+/).filter(Boolean).forEach((word, i) => {
    out.push({ text: word, sec: null, wordStart: out.length === 0 || i > 0 || /^\s/.test(text) });
  });
  return /\s$/.test(text);
}

export function parseUgLyrics(markup: string): LyricLine[] {
  const lines: LyricLine[] = [];
  let section: string | null = null;
  for (const raw of markup.split(/\r?\n/)) {
    const header = SECTION_RE.exec(raw);
    if (header && !TAGS.has(header[1]!.trim().toLowerCase())) {
      section = header[1]!.trim();
      continue;
    }
    const syllables: LyricSyllable[] = [];
    let last = 0;
    let timed = 0;
    SYLLABLE_RE.lastIndex = 0;
    for (let m = SYLLABLE_RE.exec(raw); m; m = SYLLABLE_RE.exec(raw)) {
      const spaceBefore = gapSyllables(raw.slice(last, m.index), syllables);
      last = m.index + m[0].length;
      const text = decode(stripTags(m[2]!)).trim();
      const ms = Number(attr(m[1]!, 'data-time'));
      if (!text) continue;
      const sec = Number.isFinite(ms) && attr(m[1]!, 'data-time') !== null ? ms / 1000 : null;
      if (sec !== null) timed++;
      syllables.push({ text, sec, wordStart: syllables.length === 0 || spaceBefore });
    }
    if (timed === 0) continue; // a chord line, or text with no times
    gapSyllables(raw.slice(last), syllables);
    const times = syllables.map((s) => s.sec).filter((s): s is number => s !== null);
    lines.push({ sec: Math.min(...times), lastSec: Math.max(...times), syllables, section });
  }
  return lines.sort((a, b) => a.sec - b.sec);
}
