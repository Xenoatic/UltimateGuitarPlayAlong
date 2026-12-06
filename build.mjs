// Bundles each extension entry point into dist/ and copies static files (manifest etc.).
// Usage: node build.mjs [--watch]
import * as esbuild from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';

const watch = process.argv.includes('--watch');
const outdir = 'dist';

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
await cp('static', outdir, { recursive: true });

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
  console.log('Watching src/ for changes (static/ is only copied at start).');
} else {
  await esbuild.build(options);
}
