// Bundles each extension entry point into dist/, copies static files (manifest etc.) and bundles
// the sync map files in maps/ into dist/maps/bundle.json (ROADMAP Phase 5c).
// Usage: node build.mjs [--watch]
import * as esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

const watch = process.argv.includes('--watch');
const outdir = 'dist';

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
await cp('static', outdir, { recursive: true });
await bundleMaps();

/**
 * Reads every .json file under maps/ (subfolders too), checks it is a sync map, and writes them all to
 * dist/maps/bundle.json with a hash of each file (to tell when a file changed under local edits).
 * A bad file fails the build, naming the file. The full check and any migration happen in the
 * extension (core/syncmap parseSyncMap).
 */
async function bundleMaps() {
  const files = [];
  const walk = async (dir) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.name.endsWith('.json')) files.push(p);
    }
  };
  await walk('maps');
  const seen = new Map();
  const out = [];
  for (const path of files.sort()) {
    const name = relative('maps', path).replaceAll('\\', '/');
    const text = await readFile(path, 'utf8');
    let map;
    try {
      map = JSON.parse(text);
    } catch (err) {
      throw new Error(`maps/${name}: not valid JSON (${err.message})`);
    }
    const bad = (why) => new Error(`maps/${name}: ${why}`);
    if (!/^ugpa\.syncmap\/[12]$/.test(map?.schema)) throw bad(`not a sync map (schema ${map?.schema})`);
    if (typeof map.ugTabId !== 'string' || typeof map.videoId !== 'string') throw bad('missing ugTabId or videoId');
    if (!Array.isArray(map.anchors)) throw bad('missing anchors');
    const key = `${map.ugTabId}:${map.videoId}`;
    if (seen.has(key)) throw bad(`same tab and video as maps/${seen.get(key)}`);
    seen.set(key, name);
    const hash = createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex').slice(0, 16);
    out.push({ file: name, hash, map });
  }
  await mkdir(join(outdir, 'maps'), { recursive: true });
  await writeFile(join(outdir, 'maps', 'bundle.json'), JSON.stringify({ schema: 'ugpa.mapbundle/1', files: out }));
  console.log(`maps: ${out.length} sync map file(s) bundled`);
}

/** @type {import('esbuild').BuildOptions} */
const options = {
  entryPoints: {
    'ug-main': 'src/content/ug-main/index.ts',
    'ug-content': 'src/content/ug/index.ts',
    'yt-embed': 'src/content/yt-embed/index.ts',
  },
  outdir,
  bundle: true,
  format: 'iife',
  target: 'chrome120',
  sourcemap: 'inline',
  legalComments: 'none',
  logLevel: 'info',
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log('Watching src/ for changes (static/ and maps/ are only copied at start).');
} else {
  await esbuild.build(options);
}
