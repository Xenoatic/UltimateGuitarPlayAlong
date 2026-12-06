export interface YouTubeRef {
  videoId: string;
  startSec: number;
}

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/**
 * Parses the YouTube link forms we accept (FR-V2): watch?v=, youtu.be/, shorts/,
 * embed/, live/, music.youtube.com, m.youtube.com, or a bare 11-character video id.
 * Reads the start time from t= or start=. Returns null for anything else.
 */
export function parseYouTubeUrl(input: string): YouTubeRef | null {
  const text = input.trim();
  if (VIDEO_ID_RE.test(text)) return { videoId: text, startSec: 0 };

  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }

  const host = url.hostname.replace(/^(www|m|music)\./, '');
  const parts = url.pathname.split('/').filter(Boolean);
  let id: string | null = null;
  if (host === 'youtu.be') {
    id = parts[0] ?? null;
  } else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (parts[0] === 'watch') id = url.searchParams.get('v');
    else if (['embed', 'shorts', 'live', 'v'].includes(parts[0] ?? '')) id = parts[1] ?? null;
  }
  if (!id || !VIDEO_ID_RE.test(id)) return null;

  const t = url.searchParams.get('t') ?? url.searchParams.get('start') ?? /(?:^|[#&])t=([^&]+)/.exec(url.hash)?.[1] ?? null;
  return { videoId: id, startSec: t ? parseTimeParam(t) : 0 };
}

/** "90", "90s", "1m30s", "1h2m3s" → seconds. Unparseable → 0. */
export function parseTimeParam(t: string): number {
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t);
  if (!m || !(m[1] || m[2] || m[3])) return 0;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}
