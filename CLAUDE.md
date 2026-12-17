# CLAUDE.md

## What this is

**UG Play-Along**: a personal Chrome MV3 extension that syncs a YouTube recording of a song to an Ultimate Guitar **Official/Pro** tab. The user taps downbeats once to build a sync map. During playback, UG's player is the master clock, and the video's `playbackRate` (pitch preserved) is steered so the recording stays in time with the tab cursor. It also has a floating lyrics window. The tool is for the user's own use only and is not for the Chrome Web Store.

## Current status

**Phase 1 is done** (2026-12-05: the floating player and fine rate control are proven; see ROADMAP). **Phase 0**: exit criteria met (2026-12-05): the probe reports and UG's public bundles revealed and measured the player engine's API (findings log Q1–Q16, adapter design decided). **Phase 2** (UG adapter) is done (2026-12-06): bars, beats and the clock match UG on two tabs; repeats are still untested (findings Q17). **Phase 3** (tap-sync, cleanup, editor, video per tab) is done (2026-12-06, `5ad9967`). **Phase 4** (tab-master playback: `core/sync-engine`, playback loop, Play window, audio setups, auto-mute, trace export) is done (2026-12-06): typical error 2–20 ms on the user's song, 70% and bar jumps fine. **Phase 5a** (lyrics window from the UG tab's own lyrics) works (2026-12-06, user: "really good"); **5b is deferred** (user's call). **Phase 5c** (one Sync window + map files in `maps/`, schema `ugpa.syncmap/2` with takes) is built (2026-12-06) and waiting for the user's test. **Fixes F1–F22** (ROADMAP "Fixes from your tests"; steps and tests are checkboxes there: tick tests only when the user confirms) are built (2026-12-07) and in use: song settings saved in the map (`song` field: speed off/auto/%, lyrics ms, no-map start; since 2026-12-17 in the Sync window, and the delay is per audio setup only: `offsets.avOffsetMs` is folded into the bars on load and always 0), count-in, follow readout + Details in the Video window, free run with no map, bulk Import maps… / Export all, Save to maps/ (File System Access: this map / new only / all overwrite), Delete bars, Move map, Set tempo, Hide all; video and UG pause/play together; loops confirmed "very very accurate" (user, 2026-12-07). Committed 2026-12-07 with Phases 5a/5c and the first three map files in `maps/`. **Next:** the user's remaining tests from the F-list checklist. Update this line when a phase completes.

**Decided in the Q&A (2026-12-05, PRODUCT §12):**

- Tab-master ("whatever is the easiest").
- TypeScript + esbuild.
- UG audio auto-muted during playback.
- Audio setup profiles (output varies).
- The user mostly syncs official music videos. All of those tested embed fine, so the separate-tab transport (Phase 2b) is deferred until a video won't embed.
- Git: commit locally; push to origin (GitHub) only when the user asks.
- Lyrics: the UG tab's own lyrics are the primary source, shown with a lead time (default 1.0 s, real seconds) so each line appears before it is sung. YouTube captions are hidden while the lyrics window is on. A UG-lyrics overlay can come right after Phase 2 (Phase 5a).

## Docs (read before working)

- [docs/PRODUCT.md](docs/PRODUCT.md): spec, glossary, sync math (§6), architecture (§7), decisions D1–D4, risks.
- [docs/ROADMAP.md](docs/ROADMAP.md): phases, exit criteria, test checklists, the "load unpacked" steps.
- [docs/INVESTIGATION.md](docs/INVESTIGATION.md): the capture checklist for the user, plus the **findings log**, the source of truth for UG internals.

## How we work

1. **One phase at a time** (ROADMAP.md). Don't start the next phase until the user confirms the current phase's exit criteria pass.
2. **Investigate before building.** Never guess UG internals (selectors, globals, data fields, endpoints). Use only facts in the INVESTIGATION.md findings log, each with evidence. If a fact is missing, tell the user exactly what to capture.
3. **End every phase** with: the build command; the load-unpacked steps (chrome://extensions → Developer mode → Load unpacked → `dist/`; ↻ reload the extension and the UG tab after rebuilding); the phase's test checklist; what to report back.
4. Keep changes small and reviewable. **Ask before adding any runtime dependency.** Dev dependencies stay minimal (typescript, esbuild, vitest).
5. When the user brings captures, analyse them locally and record the conclusions in the findings log.

## Architecture rules

- `src/core/`: pure TypeScript with no DOM and no `chrome.*`. All sync math lives here: timeline, interpolation, tap cleanup, rate controller, LRC parsing, schema migrations. Unit-tested with Vitest using synthetic clocks.
- `src/adapters/ug/`: the **only** place that knows about UG (URLs, selectors, globals, data shapes, hooks). Everything else talks to the `UgAdapter` interface (PRODUCT §7.3). Every probe reports success or failure to the diagnostics overlay, and failures are loud, never silent.
- The MAIN-world script (`ug-main`) contains only probes and hooks, and talks to the isolated world by tagged `window.postMessage`. No app logic there.
- Video access goes only through the **VideoBridge** protocol (PRODUCT §7.2). Transport A is the embed iframe (primary); transport B is a separate youtube.com/watch tab (fallback). The sync engine must not care which one is in use.
- Overlays (video window, editor, lyrics, HUD) live in **Shadow DOM**. Never depend on UG's CSS. Window geometry is remembered.
- Tab-master mode: correct drift by adjusting the rate; seek the video only when the error exceeds the threshold (default 150 ms) or the tab position jumps.

## Conventions

- Unit suffixes in names: `…Sec` for media and tab seconds (float), `…Ms` for wall-clock milliseconds.
- Wall clock = `performance.timeOrigin + performance.now()`. It can be compared across frames. Every sample is timestamped where it is taken, not where it is received.
- `bar` means **performed** bar index: 0-based, repeats expanded. Use `writtenBar` + `occurrence` for notation positions.
- Storage key `syncmap:<ugTabId>:<videoId>` (local edits; `syncmapbase:…` = the map file's hash they were made on), schema id `ugpa.syncmap/<n>` (now /2). Bumping the schema requires a migration in `core` with a test. Map files in `maps/` are the shared copies; the extension can't write them (Export → the user moves the file).
- TypeScript strict, ES2022, latest stable Chrome only. No `eval`, no remote code, no telemetry.

## Commands

`npm install` · `npm run build` (outputs `dist/`, the folder to load unpacked; `dist/` is committed so people can download it ready-made: run the build before every commit) · `npm run watch` · `npm test` (Vitest) · `npm run typecheck` (tsc)

Run typecheck and tests before telling the user a phase is ready. Claude can't run Chrome here, so in-browser behaviour is verified by the user with the phase's test checklist.

## Layout

```
static/manifest.json        copied to dist/ by build.mjs
build.mjs                   esbuild: one IIFE bundle per entry point
src/core/                   pure logic + *.test.ts (youtube-url, samples, tab-clock = UG clock fit,
                            timeline = bars/beats + locate, tap-cleanup = §6.2, syncmap = schema /2 (takes) + migration +
                            recompute + file format, syncmap-edit = edits + takes + undo history, map-layers = bundled file vs
                            local edits, sync-engine = tab-master controller §6.3, lyrics = timed lines + lyricsAt, …)
src/shared/                 protocol.ts (VideoBridge), clock.ts, storage.ts
src/content/ug/             UG page content script: index.ts (launcher), video-client, video-state (video clock), video-window,
                            sync-window (THE mapping window: status strip, record, canvas editor, export/import),
                            sync-recorder (takes, preview clicks, import downbeats), sync-session (map + undo, shared),
                            map-store (bundled map files + local edits), playback (tab-master loop, mute, trace),
                            player-panel (right edge: video/lyrics on-off, audio setup + its delay, more options, troubleshooting; replaced the launcher and the Audio window 2026-12-17), song-settings (speed, lyrics ms, no-map start: in the Sync window, saved in the map), playback-hud (follow readout, shown in the Video window), map-import (bulk import, Export all), profiles (audio setups), lyrics-window (karaoke lyrics),
                            diagnostics (UG link window), metronome (ClickScheduler +
                            metronome), rate-lab (Phase 1 only),
                            probe-panel, tap-capture, ui/ (floating windows, Shadow DOM)
src/content/ug-main/        MAIN-world script (document_start): always starts the UG bridge; probe/ =
                            UG probe recorder, inert unless armed via localStorage 'ugpa.probe.armedAt'
src/content/yt-embed/       VideoBridge server inside the youtube.com/embed iframe
src/adapters/adapter.ts     the UgAdapter interface (PRODUCT §7.3) everything else uses
src/adapters/ug/            the only UG-specific code: adapter.ts (isolated world, UgPageAdapter),
                            protocol.ts (bridge messages), tab-url.ts, lyrics-markup.ts (UG's lyrics markup), main/bridge.ts (MAIN-world hooks,
                            polling, scans, control), main/xtz-locate.ts (finds UG's player engine)
maps/                       sync map files (one .json per tab + video), bundled by build.mjs into dist/maps/bundle.json
static/icons/               extension icons (PNG), rendered from tools/render-icons.mjs (also writes assets/icon.svg)
```

## Environment

Windows 11, PowerShell, VS Code, Chrome stable. The user has a UG Pro account; Claude has no UG access, so all UG evidence comes from the user's captures.

## Privacy

`investigation/captures/` (probe reports, HAR files, saved pages, console logs) is git-ignored and may contain the user's account data. Read these files locally only. Never quote large chunks of them back, and never send their contents to external services. The LRCLIB client sends a generic client name, never user details.

## Known gotchas

- YouTube embeds need a Referer (**Error 153**). Insert the iframe into the UG page's DOM; don't host it inside an extension page.
- Video owners can disable embedding (common for label music videos). Use the transport B fallback.
- The IFrame API's `setPlaybackRate` is too coarse. Set `<video>.playbackRate` directly from the embed content script, with `preservesPitch = true`.
- YouTube can reset the rate (ads, quality changes). Re-apply on `ratechange` and suspend sync while an ad is showing.
- Space toggles play on both UG and YouTube. While recording, catch the tap key in the capture phase and call `preventDefault`/`stopPropagation`. A click on the iframe steals focus, so the embed script forwards tap keys with timestamps.
- Repeats, voltas and D.S./coda mean the written bar order ≠ the playback order. Always work on the performed timeline.
- UG may navigate without a full reload (to be confirmed, Q13). Re-initialize the adapter on URL changes.
- UG's engine: key everything on `sec` (tab time), never on `measureIndex` (it depends on the selected part). The bar scan only covers UG's loop region while the loop is on. Measure the tab rate from samples; don't trust the nominal speed (the engine glitched once after speed changes while paused). The bar step skips bars with no notes (rest blocks), rewind fires no position event, and the "next bit" step moves note by note (findings Q17).
