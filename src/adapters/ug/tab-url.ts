// UG tab page URLs (INVESTIGATION.md Q13): https://tabs.ultimate-guitar.com/tab/<artist>/<slug>-<id>,
// e.g. …/tab/the-waitresses/christmas-wrapping-official-4609304. The id is the trailing number.

const UG_HOST_RE = /(^|\.)ultimate-guitar\.com$/;
const TAB_PATH_RE = /^\/tab\/[^/]+\/[^/]*?-(\d{3,})\/?$/;

/** The UG tab id of a tab page URL, or null for any other page. */
export function parseUgTabId(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!UG_HOST_RE.test(u.hostname)) return null;
  return TAB_PATH_RE.exec(u.pathname)?.[1] ?? null;
}
