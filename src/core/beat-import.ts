// Imported downbeats: a plain-text list of video times (seconds), one bar each, made outside the
// extension (e.g. by an audio beat tracker). They are used like a recording's taps.
//
// Format: numbers separated by newlines, commas, spaces or tabs. A line's text after '#' is a
// comment. Times must be ≥ 0 and strictly increasing.

export type BeatImportResult = { ok: true; times: number[] } | { ok: false; reason: string };

export function parseBeatTimes(text: string): BeatImportResult {
  const times: number[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const body = lines[i]!.replace(/#.*/, '').trim();
    if (!body) continue;
    for (const token of body.split(/[\s,;]+/)) {
      if (!token) continue;
      const t = Number(token);
      if (!Number.isFinite(t) || t < 0) return { ok: false, reason: `Line ${i + 1}: "${token}" isn't a time in seconds.` };
      const prev = times[times.length - 1];
      if (prev !== undefined && t <= prev) return { ok: false, reason: `Line ${i + 1}: ${t} isn't after the previous time (${prev}).` };
      times.push(t);
    }
  }
  if (times.length < 4) return { ok: false, reason: `Only ${times.length} time(s) found: need at least 4.` };
  return { ok: true, times };
}
