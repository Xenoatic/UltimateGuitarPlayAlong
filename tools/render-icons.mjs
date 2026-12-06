// Draws the extension icon (an exploding electric guitar) as SVG and renders the PNG sizes
// Chrome needs with headless Chrome. Dev tool only: `node tools/render-icons.mjs`.
// Writes assets/icon.svg (full detail, for reference) and static/icons/icon{16,32,48,128}.png.
// Chrome path: CHROME_PATH, else the default Windows install.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SIZES = [16, 32, 48, 128];

// Deterministic jitter, so every run draws the same icon.
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const f = (n) => Number(n.toFixed(2));

/** A jagged starburst: `spikes` points alternating between outer and inner radius ranges. */
function burst(cx, cy, spikes, [rOutMin, rOutMax], [rInMin, rInMax], rotation, seed) {
  const rand = rng(seed);
  const pts = [];
  for (let i = 0; i < spikes * 2; i++) {
    const outer = i % 2 === 0;
    const a = rotation + (i * Math.PI) / spikes + (rand() - 0.5) * (Math.PI / spikes) * 0.5;
    const r = outer ? rOutMin + rand() * (rOutMax - rOutMin) : rInMin + rand() * (rInMax - rInMin);
    pts.push(`${f(cx + r * Math.cos(a))},${f(cy + r * Math.sin(a))}`);
  }
  return pts.join(' ');
}

/** A 4-point sparkle centred at (x, y). */
const sparkle = (x, y, r, fill) =>
  `<path d="M${x} ${y - r}L${f(x + r * 0.22)} ${f(y - r * 0.22)}L${x + r} ${y}L${f(x + r * 0.22)} ${f(y + r * 0.22)}L${x} ${y + r}L${f(x - r * 0.22)} ${f(y + r * 0.22)}L${x - r} ${y}L${f(x - r * 0.22)} ${f(y - r * 0.22)}Z" fill="${fill}" stroke="#14101c" stroke-width="1.2" stroke-linejoin="round"/>`;

// The guitar is drawn upright in local units (neck/body joint at 0,0; headstock up) and then
// rotated so it points to the top-right corner, with its body blowing apart in the burst.
const BODY =
  'M-5 -2C-9 -10 -21 -14 -21 -3C-21 4 -25 8 -25 20C-25 38 -13 48 0 48C13 48 25 38 25 22C25 10 18 8 18 2C18 -6 10 -6 5 -2Z';
// What is left of the body: everything above a jagged crack.
const KEEP = '-40,-90 40,-90 40,13 30,19 22,11 13,23 5,15 -3,25 -11,14 -19,21 -27,11 -40,17';
// Pieces of the lower body, flung outward (local coordinates, each with its own transform).
const SHARDS = [
  ['-29,14 -10,20 -17,27 -25,36', 'translate(-12 9) rotate(-22)'],
  ['-6,24 7,19 3,31 -2,44', 'translate(-1 18) rotate(12)'],
  ['11,21 28,15 24,24 17,37', 'translate(13 11) rotate(28)'],
  ['-15,37 -5,39 -13,49', 'translate(-16 25) rotate(-40)'],
  ['11,38 21,33 15,47', 'translate(14 26) rotate(35)'],
];

function svg(size, detail) {
  const full = detail === 'full';
  const ink = '#14101c';
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 128 128">`);
  out.push('<defs>');
  out.push('<radialGradient id="core" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#ffffff"/><stop offset="0.45" stop-color="#fff6b0"/><stop offset="1" stop-color="#ffd93b" stop-opacity="0"/></radialGradient>');
  out.push(`<clipPath id="keep"><polygon points="${KEEP}"/></clipPath>`);
  out.push('</defs>');

  // Explosion: dark rim for contrast on any toolbar, then red → orange → yellow → white core.
  const cx = 56;
  const cy = 72;
  out.push(`<polygon points="${burst(cx, cy, 15, [52, 56], [34, 40], -0.2, 7)}" fill="#e8361b" stroke="${ink}" stroke-width="${full ? 2.5 : 4}" stroke-linejoin="round"/>`);
  out.push(`<polygon points="${burst(cx, cy, 13, [40, 45], [27, 31], 0.1, 11)}" fill="#ff8a1c"/>`);
  out.push(`<polygon points="${burst(cx, cy, 11, [28, 32], [18, 21], -0.35, 23)}" fill="#ffd23b"/>`);
  out.push(`<circle cx="${cx}" cy="${cy}" r="20" fill="url(#core)"/>`);

  out.push('<g transform="translate(71 60) rotate(40)">');
  const body = '#1d6cf2';
  const white = `stroke="#ffffff" stroke-width="${full ? 2.2 : 4}" stroke-linejoin="round"`;
  const under = `fill="${ink}" stroke="${ink}" stroke-width="${full ? 5.5 : 9}" stroke-linejoin="round"`;
  // Flying body shards (behind the guitar): dark underlay, then the shard with a white edge.
  // Sharp corners (miter) so they read as shards, not rounded "play" triangles.
  const shardUnder = `fill="${ink}" stroke="${ink}" stroke-width="${full ? 4 : 6}" stroke-linejoin="miter"`;
  const shardWhite = `stroke="#ffffff" stroke-width="${full ? 1.5 : 2.5}" stroke-linejoin="miter"`;
  for (const [points, transform] of SHARDS.slice(0, full ? SHARDS.length : 3)) {
    out.push(`<polygon points="${points}" transform="${transform}" ${shardUnder}/>`);
    out.push(`<polygon points="${points}" transform="${transform}" fill="${body}" ${shardWhite}/>`);
  }
  // Remaining body, cut along the crack. The outline is drawn on the clipped shape too.
  out.push(`<g clip-path="url(#keep)"><path d="${BODY}" ${under}/><path d="${BODY}" fill="${body}" ${white}/>`);
  if (full) {
    // Pickguard, pickups and bridge.
    out.push('<path d="M-11 1C-14 8 -14 15 -12 23L12 23C14 15 13 8 10 1C4 -1 -5 -1 -11 1Z" fill="#f4efe6"/>');
    out.push(`<rect x="-6" y="4" width="12" height="3.2" rx="1.2" fill="${ink}"/>`);
    out.push(`<rect x="-6" y="11" width="12" height="3.2" rx="1.2" fill="${ink}"/>`);
    out.push('<rect x="-7" y="18" width="14" height="3" rx="1" fill="#9aa3ad"/>');
  }
  out.push('</g>');
  if (full) {
    // Snapped strings curling out of the crack.
    out.push('<path d="M-2 20C-8 28 2 33 -7 42M2 20C9 27 1 33 12 40M0 20C-1 30 5 34 1 46" fill="none" stroke="#ffffff" stroke-width="1" stroke-linecap="round"/>');
  }
  // Neck, frets, headstock and tuners.
  out.push(`<rect x="-4.2" y="-45" width="8.4" height="${full ? 46 : 47}" rx="1" fill="#5a3418" stroke="${ink}" stroke-width="${full ? 1.4 : 2.5}"/>`);
  if (full) {
    for (let y = -40; y <= -4; y += 6) out.push(`<line x1="-4" y1="${y}" x2="4" y2="${y}" stroke="#e8dcc0" stroke-width="0.9"/>`);
    out.push('<path d="M-1.6 -45V0M1.6 -45V0" stroke="#ffffff" stroke-opacity="0.75" stroke-width="0.6"/>');
  }
  out.push(`<path d="M-5.5 -44L-7.5 -61Q0 -68 7.5 -61L5.5 -44Z" fill="${ink}" stroke="#ffffff" stroke-width="${full ? 1.8 : 3.5}" stroke-linejoin="round"/>`);
  if (full) {
    for (const [x, y] of [[-9.5, -57], [-9.5, -50.5], [9.5, -57], [9.5, -50.5]]) out.push(`<circle cx="${x}" cy="${y}" r="2" fill="#e9e9ee" stroke="${ink}" stroke-width="0.8"/>`);
  }
  out.push('</g>');

  // Sparks flying out of the blast.
  if (size >= 32) {
    out.push(sparkle(18, 30, 7, '#fff6b0'));
    out.push(sparkle(104, 100, 8, '#fff6b0'));
    out.push(sparkle(22, 108, 5, '#ffffff'));
    if (full) {
      out.push(sparkle(96, 66, 4, '#ffffff'));
      out.push('<path d="M10 70L2 68M14 88L5 94M40 118L37 126M84 112L90 120" stroke="#14101c" stroke-width="4.5" stroke-linecap="round"/><path d="M10 70L2 68M14 88L5 94M40 118L37 126M84 112L90 120" stroke="#ffd23b" stroke-width="2.5" stroke-linecap="round"/>');
    }
  }
  out.push('</svg>');
  return out.join('');
}

function pngSize(file) {
  const b = readFileSync(file);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

const root = new URL('..', import.meta.url);
const iconsDir = new URL('static/icons/', root);
const assetsDir = new URL('assets/', root);
mkdirSync(iconsDir, { recursive: true });
mkdirSync(assetsDir, { recursive: true });
writeFileSync(new URL('icon.svg', assetsDir), svg(128, 'full'));

// `--preview <dir>`: also render 512 px versions of both detail levels there, to inspect.
const previewIdx = process.argv.indexOf('--preview');
const previewDir = previewIdx > 0 ? process.argv[previewIdx + 1] : null;

const work = mkdtempSync(join(tmpdir(), 'ugpa-icons-'));
const render = (size, detail, file, px = size) => {
  const page = join(work, `${detail}${size}.html`);
  writeFileSync(page, `<!DOCTYPE html><html><head><style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block}</style></head><body>${svg(px, detail)}</body></html>`);
  execFileSync(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${join(work, 'profile')}`, '--force-device-scale-factor=1', '--default-background-color=00000000',
    `--window-size=${px},${px}`, `--screenshot=${file}`, pathToFileURL(page).href,
  ], { stdio: 'ignore' });
  const [w, h] = pngSize(file);
  console.log(`${file} ${w}×${h}${w === px && h === px ? '' : '  ← WRONG SIZE'}`);
};
try {
  for (const size of SIZES) {
    render(size, size >= 48 ? 'full' : 'simple', new URL(`icon${size}.png`, iconsDir).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  }
  if (previewDir) {
    render(128, 'full', join(previewDir, 'preview-full-512.png'), 512);
    render(32, 'simple', join(previewDir, 'preview-simple-512.png'), 512);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
