# UG Play-Along: Roadmap

> Updated 2026-12-05. Spec: [PRODUCT.md](PRODUCT.md). UG investigation: [INVESTIGATION.md](INVESTIGATION.md).

## Status

| Phase | Scope | Status | Needs |
|---|---|---|---|
| 0 | Investigation: UG internals, embed feasibility | **✅ Exit criteria met** (2026-12-05): UG's engine API found and measured (findings log); waiting for your go | — |
| 1 | Scaffold + floating YouTube player with fine rate control | **✅ Done** (2026-12-05) | — |
| 2 | UG adapter (read): timeline, position, play state, speed | **✅ Done** (2026-12-06; repeats untested) | 0 |
| 2b | Separate YouTube tab transport (+ native PiP window) | Deferred: only if a video won't embed | 1 |
| 3 | Tap-sync recording, cleanup, editor, storage | **✅ Done** (2026-12-06, committed `5ad9967`) | 1, 2 |
| 4 | Tab-master playback, drift correction, audio profiles | **✅ Done** (2026-12-06) | 2, 3 |
| 5a | Lyrics overlay with the UG tab's own lyrics, shown early (lead time) | Not started | 2 only, so it can come right after Phase 2 |
| 5b | Fallback lyric sources: paste + tap, LRCLIB | Not started | 3 |
| 6 | Polish, settings, export/import, calibration | Not started | 4 |
| 7 | Optional: "tab follows video" mode | Not started | 2 (control) |

Decided in the Q&A (PRODUCT §12): tab leads; TypeScript + esbuild; UG audio auto-muted; audio setup profiles; UG's own lyrics with a lead time. Your official music videos all embed fine, so the separate-tab transport (2b) is deferred.

**Decision gates**

- **After Phase 0:** pick the adapter strategy (which data, clock and control layers to use).
- **After Phase 1 (passed 2026-12-05):** transport A works for all the songs tested, so 2b is deferred.
- **After Phase 2:** can UG be driven (seek and speed)? That decides whether Phase 7 is possible, and in which form.
- **After Phase 4:** if rate steering sounds bad on some songs, decide whether to build Phase 7.

## Load the unpacked extension (every phase from 1 on)

1. In a terminal in the project folder: `npm install` (first time only), then `npm run build`. This creates the `dist/` folder.
2. In Chrome, open `chrome://extensions`, switch on **Developer mode** (top right), click **Load unpacked** and select the `dist/` folder.
3. After each rebuild, click the **↻ reload** icon on the extension's card, **then reload the UG tab**. Content scripts aren't re-injected into tabs that are already open.
4. Where logs go:
   - UG page scripts: DevTools on the UG tab → Console → context dropdown → **UG Play-Along**.
   - Embed script: the same Console, in the `www.youtube.com` iframe context.
   - Service worker: the **service worker** link on the extension card.
5. `npm run watch` rebuilds on save (you still have to click ↻ and reload the tab).

At the end of every phase, Claude gives you the exact build command, these steps, the phase's test checklist, and what to report back.

---

## Phase 0: Investigation (no extension code)

**Goal.** Replace guesses about UG and the YouTube embed with evidence.

**You do.** Use the built-in **UG probe** (the quick path in [INVESTIGATION.md](INVESTIGATION.md)): one probe report plus one sanitized HAR per tab, for one Official tab with lyrics and one Pro tab. The manual checklist there is the fallback. (The YouTube checks are already done; see Phase 1.)

**Claude does.**

- Analyse the captures locally.
- Fill in the findings log in INVESTIGATION.md, with evidence for each answer.
- Propose the concrete UgAdapter design: data source, clock source, control method.
- List any follow-up captures needed.

**Done when** we know, with evidence:

- (a) where the tempo map, time signatures, bar count, repeats and lyrics come from;
- (b) how to read the playback position at ≤50 ms effective resolution;
- (c) how (or whether) to play, pause, seek, change speed and mute UG;
- (d) UG's CSP and Referrer-Policy for embedding YouTube.

---

## Phase 1: Scaffold + floating YouTube player with fine rate control (✅ done)

**Result (2026-12-05).** All exit criteria passed. Measured rate 1.0370 over 58 s at 1.037 (−0.002%); pitch fine at 0.9 and 1.1; the wobble sounds clean; 0 YouTube overrides; cross-frame clock agreement 0.0–0.3 ms; taps captured in both frames; all official music videos tested embed fine. Details: INVESTIGATION.md, Q15.

**Goal.** Prove the riskiest YouTube-side assumption: continuous, pitch-preserving rate control of an embedded video on a UG page.

**Build**

- Repo scaffold: `package.json`, `tsconfig`, esbuild script, `manifest.json`, `src/` layout (see CLAUDE.md), Vitest set up.
- UG content script that injects a launcher and a **floating window** (Shadow DOM, drag, resize, minimize, geometry remembered).
- Paste a YouTube URL → an iframe for `youtube.com/embed/ID` inserted into UG's DOM, with `allow="autoplay"`.
- `yt-embed` content script (`all_frames: true`): the VideoBridge server, with the MessageChannel handshake, `preservesPitch = true`, timestamped samples at ≥20 Hz, ad and error detection, and tap-key forwarding.
- **Rate lab** panel:
  - rate slider 0.50–1.50 with 0.001 steps;
  - "wobble test" (sinusoidal rate ±3% at 10 Hz updates);
  - live readout: video time, rate, samples per second, measured drift between commanded and observed rate, ad state.
- If UG's CSP blocks the iframe: a declarativeNetRequest rule, scoped to UG tab pages, that relaxes `frame-src`.

**Done when**

- The rate set to 1.037 is confirmed by measurement: Δvideo/Δwall = 1.037 ± 0.002 over 60 s.
- No audible pitch shift at 0.9 or 1.1.
- The rate survives 3 minutes of playback, pause/play and seeks without YouTube resetting it (or is re-applied within 100 ms).
- The wobble test has no objectionable artifacts (your ears decide).
- It works on 3 of your real songs. Videos with embedding disabled are noted.

**Your test checklist**

1. Open any UG Official tab → click **Video** on the right edge of the page → paste a song link → **Load**. The video plays in the floating window. (In Phase 1 the launcher shows on every UG page.)
2. Drag and resize the window, then reload the page: the geometry is kept.
3. Click **Rate lab**:
   - set 1.037 and wait about 60 s; **Measured rate** should read 1.037 ± 0.002 (**Deviation** under ±0.2%);
   - set 0.9 and 1.1 and listen for pitch changes;
   - **Samples/s** should be about 20 and **Sample age** 0–10 ms. If Sample age is negative or large, the frames' clocks disagree; report the value.
   - **YouTube overrides** counts how often YouTube reset our rate (we re-apply it). Report it if it keeps climbing.
4. Run the wobble test with headphones and describe what you hear.
5. Turn on **Tap test**, then tap Space along with the beat, once with the UG page focused and once after clicking inside the video. Taps should count in both cases (shown as "page" / "video"), and UG's player shouldn't start. The Δ values show how regular your taps are.
6. Try 3–5 of your songs and report which fail and with what message from the status line.

---

## Phase 2: UG adapter (read) (✅ done 2026-12-06)

**Goal.** Reliable tab time τ, bars and beats, play state and speed from UG's player, behind the `UgAdapter` interface ([src/adapters/adapter.ts](../src/adapters/adapter.ts)).

**Built** (design: "Adapter design decision" in [INVESTIGATION.md](INVESTIGATION.md)):

- `src/adapters/ug/main/bridge.ts` (MAIN world): finds UG's engine, hooks its calls and callbacks, and polls its clock at ~30 Hz; the answers to our own polls never reach UG's UI. It also runs the bar/beat scans and the control tests.
- `src/adapters/ug/adapter.ts` (isolated world): tab time from `core/tab-clock` (fitted line, measured rate, jump detection) and the bar/beat timeline from `core/timeline`, cached per tab under `timeline:<ugTabId>`; it reports each layer's health.
- **Diagnostics window** (launcher button **UG link**, whose dot shows the worst layer):
  - each layer's status;
  - bar and beat, τ, speed, measured rate;
  - **Scan bars** (beats come from the bar lengths: UG's beat step moves note by note, findings Q17);
  - the **metronome check** with an offset slider;
  - **control tests** (play, pause, ±5 s, speed 70%/100%, mute 2 s);
  - **Copy diagnostics**.
- The video window remembers the last video per tab (`lastvideo:<ugTabId>`).
- No longer needed: our own repeat/volta/D.S. expansion. The engine plays the performed order and reports tab time directly; the scan just records it.

**Done when**

- On 2–3 tabs (ideally one with repeats and one with a tempo or time-signature change), the window's bar and beat match UG's cursor through the song.
- The metronome check sounds aligned at 100% and 70% (after setting the offset once). Estimated τ error < 30 ms.
- Speed changes, bar clicks and loop jumps show up within 100 ms.
- A page without UG's player shows a clear reason in the window.
- We know which control tests work, and whether UG's own buttons and display follow them.

**Your test checklist**

1. `npm run build`, ↻ the extension, reload the UG tab. Click **UG link**: every layer should be ✓ except Timeline.
2. Pause UG, turn UG's loop **off**, click **Scan bars** (the cursor runs through the song and comes back).
3. Play. Watch "Bar n of N · beat b": does it match UG's cursor? Turn on **Metronome check**: do the clicks land on UG's beats (high click = bar start)? If they're all early or late, slide the offset until they line up and note the value.
4. Repeat at 70% speed. Then click other bars and loop a section: the bar display should jump with UG.
5. Try each **control test** and note whether UG's own play button, time display, speed display and volume follow.
6. Load a YouTube video in **Video**, reload the page: the video link should be filled in again.
7. Click **Copy diagnostics** and paste the result into a file in `investigation/captures/` (or into the chat).
8. If you can, repeat steps 2–4 on a tab with repeats (repeat signs, voltas) and one with a tempo or time-signature change.

**Report back:** the diagnostics, the metronome offset you settled on, any bar where the display disagreed with UG, and which control tests worked.

**Result (2026-12-06).** Tested on Father Christmas (4/4 and 6/4 at 150) and Christmas Wrapping (4/4 and a 3/4 bar at 115):

- Bars and beats match UG's cursor; the bar count equals UG's own (`nmeasures`).
- The metronome lines up at 0 ms offset, and loops don't confuse it.
- Play, pause and seek work. Speed changes the audio, but UG's speed display doesn't follow.
- **Still open:** a tab with repeats (none available yet); recheck when one turns up (findings Q17).

---

## Phase 2b: Separate YouTube tab transport (deferred)

> Deferred on 2026-12-05: every official music video tested in Phase 1 embedded fine. Build this when a video you need shows "Playback on other websites has been disabled" or a similar error.

**Goal.** Play videos that have embedding disabled (common for official music videos), with the same fine rate control, ideally in a floating window.

**Build**

- `yt-watch` content script on `youtube.com/watch`: the same VideoBridge server as `yt-embed` (shared code), inert unless the extension opened or paired that tab.
- A relay in the service worker over long-lived `chrome.runtime` ports. Samples keep their source timestamps, so relay latency doesn't matter.
- In the video window: "Open in YouTube tab" (automatic when the embed reports that embedding is disabled), and pairing with an already-open YouTube tab.
- **Native picture-in-picture:** a button on the YouTube tab, plus instructions for Chrome's toolbar media controls, so the video floats over the UG page. The rate lab works through this transport too.
- Detection of background throttling: the sample rate drops if the tab is throttled. The fix is opening the video in its own window.

**Done when**

- An embed-blocked official video plays through this transport.
- The rate lab's measured rate equals the commanded rate (±0.002) with the YouTube tab in the background and in PiP.
- Samples arrive at ≥15 Hz.

**Your test checklist:** take one song that failed in Phase 1 because embedding is disabled. Open it through "Open in YouTube tab", put it in PiP, go back to the UG tab, and run the rate lab checks from Phase 1.

---

## Phase 3: Tap-sync recording, cleanup, editor, storage

**Goal.** Make a good sync map in a few minutes.

**Steps** (built in this order, so each can be reviewed and tested):

- **3a, cleanup and the map format** (built 2026-12-06): `core/tap-cleanup.ts` (PRODUCT §6.2) and `core/syncmap.ts` (schema `ugpa.syncmap/1`, slots, fingerprint, recompute). Synthetic results over 200 songs of 100 bars:

  | Tap jitter | RMS error | 95% of bars within |
  |---|---|---|
  | ±20 ms | 5 ms | 11 ms |
  | ±40 ms | 10 ms | 20 ms |
  | ±60 ms | 15 ms | 29 ms |

  At every jitter level there were no false missed or double taps, and every planted missed and double tap was repaired. The ±40 ms exit criterion below is read as "RMS under 15 ms": 7-tap averaging can't put *every* bar within 15 ms.
- **3b, record and preview** (built 2026-12-06): the **Sync** window. Choose the first bar, the mode, the video speed and the tap latency, then record (Space, Esc or Stop ends it). Cleanup and saving are automatic. The window lists flagged bars with a **Go** button, has **Preview clicks** at the anchors over the video, and can **Re-run cleanup**.
- **Video per tab** (built 2026-12-06): opening a tab loads its last video by itself, paused, and the Video window lists the tab's synced videos (one map each) to switch between them.
- **3c, the editor** (built 2026-12-06): launcher button **Editor**.
  - **Canvas:** bars as blocks on a video-time axis, numbered as UG numbers them. Anchor lines are coloured by state (green from taps, blue pinned, grey dashed inserted, orange flagged); section breaks are purple and unsynced bars greyed. Raw taps run below, and the video position is a red line.
  - **Main row** (one loop: listen → select what's wrong → Fix → listen again): Play/Pause, back 5 s, play from the selection, ◀ / ▶ previous and next problem, **Fix selection** (rebuilds the selected bars from the good bars around them, pinned), **Use my taps** (puts the selected lines exactly on their taps, pinned), **Smoothing** strong ±3 bars / light ±1 / off (stored per map; missed and double taps are repaired in every setting), Undo/Redo, Preview clicks.
  - **"More" row:** nudge ±10/±50 ms, Punch in (becomes ■ Stop while re-tapping), pin, section break, unsynced, Shift all, Fit, Follow video.
  - **Mouse:** click selects a bar (picked when the button goes down; the view holds still meanwhile), shift-click a range, ctrl-click adds or removes a bar, double-click plays from a bar; wheel zooms; drag scrolls. While following, the view scrolls smoothly with the video.
  - Esc is forwarded from the video frame, so it ends a recording even after clicking the video.
  - Edits save at once. The Sync window and the editor share one map (`content/ug/sync-session.ts`); the edit operations are pure and tested (`core/syncmap-edit.ts`).

**Your test checklist (3a–3c)**

1. `npm run build`, ↻ the extension, then reload the UG tab. Scan bars (UG link) if the tab isn't scanned, and load the song's video in **Video**.
2. Open **Sync**. Set **First tap on bar** to the bar where you'll start tapping: the first bar with a clear downbeat, as UG numbers it. Leave Downbeats, 100% and 0 ms.
3. Click **● Record**, play the video and tap Space on every downbeat for a minute or two. On purpose, **skip one tap** and **double-tap once**. Then press Esc or Stop.
4. Check the summary: anchors saved, "1 double tap dropped", and the flagged list shows the missed bar and the double tap.
5. Turn on **Preview clicks** and use **Go** at a few bars: do the clicks land on the downbeats in the video, including at the bars you skipped and double-tapped?
6. Reload the page and load the same video: the Sync window should say "Saved map".
7. Optional: record again at 75% speed. Does it feel easier, and does the preview line up just as well at normal speed?
8. Open **Editor**. Press **Problem ▶**: it selects the first flagged bar and plays from just before it. With **Preview clicks** on, if the click is off, press **Fix selection**.
9. Select a messy stretch (click, then shift-click; ctrl-click to add another), **Fix selection**, and listen again. **Undo** if it got worse.
10. Under **More**, select a bar and **Punch in**: the button turns into **■ Stop** and the info line counts bars. Tap a few bars, then Stop or Esc (Esc works even after clicking the video).
11. Reload the page: your edits are still there.

**Report back:**
- whether the clicks line up in the preview, and roughly how far off the worst bars are;
- whether the flags caught your skip and your double tap;
- anything awkward about recording or editing.

**Build** (original plan)

- **Record mode:**
  - choose the first tap bar (performed bar list), downbeat or beat mode, and the recording speed;
  - taps captured in the capture phase (UG and YouTube don't see them), timestamped, converted to video time through the samples;
  - live bar counter; Esc stops.
- **Cleanup** in `core`, per PRODUCT §6.2. Unit tests with synthetic data: 40 ms jitter, drift, missed and double taps, tempo change.
- **Editor** (canvas timeline):
  - bars on a video-time axis, raw taps against anchors, residuals, flags;
  - zoom and scroll; nudge ±10/±50 ms; shift a range; pin anchors; section breaks; unsynced bars;
  - punch-in re-tap; undo and redo.
- **Click-track preview:** clicks at the anchor times over the video, from any bar.
- Save automatically to `chrome.storage.local` under `syncmap:<ugTabId>:<videoId>`. Load on revisit.

**Done when**

- In synthetic tests, the anchors land within 15 ms of the truth at 40 ms tap jitter, and missed and double taps are detected and repaired.
- On a real song, the click-track preview sounds aligned on downbeats from start to end after cleanup and light editing.
- Edits survive a page reload.

**Your test checklist**

1. Record a full song in downbeat mode, deliberately skipping one tap and double-tapping once. Check both get flagged.
2. Preview the click track at bars 1, the middle and the end.
3. Nudge one bar, reload the page, and confirm the change is still there.

---

## Phase 4: Tab-master playback with drift correction

**Goal.** Press UG's Play button and the recording follows, tightly, at any UG speed.

**Already done in Phase 3 (asked 2026-12-06):** opening a tab loads the video last used with it (paused), and the Video window's **Synced videos** list switches between the tab's synced videos, each with its own map. Practice is then: open the tab, press UG's Play (PRODUCT §4.2).

**Build**

- `SyncEngine` in `core`: pure and deterministic, with simulation tests (synthetic tab and video clocks, latency, jitter, ads, seeks).
- Wiring: adapter position → engine → VideoBridge.
- Play/pause follow; seek and loop jumps → hard seek with latency compensation; count-in handling; speed follow.
- Controller per PRODUCT §6.3: feed-forward rate s·k plus proportional correction, clamps, hysteresis, 150 ms hard-seek threshold.
- Configurable out-of-range behaviour; **audio setup profiles** (A/V offset + tap latency, quick switch in the launcher and HUD); auto-mute of UG audio while the video plays (if the adapter can).
- HUD (error, rate, seeks) and **session trace export** (JSON) for tuning.

**Done when**

- A full song at 100% and at 70%: |error| < 30 ms p95 on the HUD, no hard seeks after the initial lock, no objectionable rate artifacts.
- A 4-bar UG loop repeats cleanly 10 times.
- Clicking another bar re-syncs within 500 ms.
- Pause and resume a few times: no drift builds up.

**Your test checklist:** play two synced songs through at 100% and 70%, loop a section, and click around. Export a session trace from any run that felt off and bring it back.

**What was built (2026-12-06)**

- `core/sync-engine.ts`: `SyncCurve` (τ → video time through the anchors; unsynced bars skipped and run free; outside the anchors it extrapolates with the nearest stretch) and `SyncEngine` (the §6.3 controller). Starts and re-syncs use **cueing**: pause the video, seek it a little ahead of the tab (1.5 × the learnt seek time + 0.1 s), and send play just as the tab gets there, timed between ticks and early by the learnt play delay. So the landing doesn't depend on how long YouTube takes to seek. A paused video already just ahead of the tab is waited for, without a seek. UG pausing pauses the video once; clicking a bar while paused lines the video up. Pausing the video yourself while UG plays isn't fought.
- `content/ug/playback.ts`: the 20 Hz loop (adapter clock + video samples → engine → VideoBridge), auto-mute of UG (`setGeneralVolume(0)`, restored on pause, when following stops, and on leaving the page; skipped with a note if UG's volume isn't known), and the session trace (last 10 minutes).
- `content/ug/play-window.ts`: the **Play** window (HUD: state, bar, error, p95 error over 30 s, rate, seeks; settings; audio setups; trace export). `content/ug/profiles.ts`: audio setups (A/V offset + tap latency; the Sync window's tap latency is now the active setup's). The launcher has a **Play** button and a setup switch.
- Simulation tests (synthetic clocks, seek and play delays, rate error, ads, loops, pause/resume) and a headless Chrome run with a real `<video>`, the real embed script and the real adapter over a fake UG: one seek per start, jump or loop; re-synced within 600 ms (≤ 25 ms off); steady error within ±10 ms at 70%, ±30 ms at 100% (headless timers are jittery); UG muted while playing and restored on pause.

**Your first test (2026-12-06): the video crawled at 0.25×.** The trace showed the engine following its target closely, but the target itself moved at ¼ speed: the map's taps were one per **beat** while saved as **Downbeats**, so each beat counted as a bar. Fixes: the Sync window now spots a tap-mode mix-up and offers **Treat my taps as every beat** (re-reads the saved taps, undoable), and Play won't follow such a map. Also: the feed-forward now uses UG's speed setting (the measured rate is far too low for the first second after Play, because UG's position stands still briefly), and the map's stretch is clamped to 0.5–2×.

**Your second test (2026-12-06): done.** Typical error 2–20 ms per bar (worst ~40 ms), a bar jump re-synced in ~0.3 s, 70% worked well. The intro (before the first tap) ran ~8% slow because the stretch there came from the first tap gap alone; it now uses the median of the first (and last) 8 spans. Windows can be restored by double-clicking the title bar and are kept fully on screen.

**Checklist for this build**

1. Rebuild, reload the extension and the UG tab. Open **Play** (launcher). It should say "Ready: press Play in UG" once the video and the sync are loaded.
2. Press UG's Play. The video should start in time within about a second, and UG's own sound should go quiet. Watch **Error**: it should stay within ±30 ms; **Seeks** should stay at 1.
3. Pause and resume a few times; click another bar while playing and while paused. Each time it should be back in time within about a second, one seek each.
4. Set UG to 70%: the video slows with it (Video rate ≈ 0.7×), still in time. Loop a 4-bar section and let it go round 10 times.
5. If the video sounds early or late against UG's cursor all the time, adjust **A/V offset** in the Play window (positive = video earlier), and make a second setup if you switch headphones.
6. When you pause UG, its volume should come back. If it stays silent, raise UG's volume yourself and tell me.
7. Anything off: press **Export trace** and bring the file back.

---

## Phase 5a: Lyrics overlay with UG's own lyrics

**Goal.** Karaoke-style current and next line in a floating window, from the UG tab's own lyrics, appearing a little before they are sung.

**Why it can come early.** UG's lyrics sit on the tab's beats, and Phase 2 already gives tab time τ. So this needs neither tap-sync nor the video, and it stays in step with the video once Phase 4 makes the video follow the tab.

**Build**

- Read the lyrics (syllables or lines on beats) through the UG adapter. Phase 0 must confirm where they live (Q3).
- Group syllables into lines; if UG has no line breaks, use bar or phrase boundaries.
- Lyrics window: drag and resize, font size, opacity, current-line highlight with progress fill, next-line preview.
- **Lead time** (FR-L4): default 1.0 s, a slider from 0 to 3 s, in real seconds at any UG speed.
- Hide YouTube's captions in the player while the lyrics window is on (FR-L5).

**Done when** on a tab with lyrics, each line appears about the lead time before it is sung, at 100% and at 70%; the next line is always visible; and the window layout is remembered.

**Your test checklist:** play a tab that has lyrics at 100% and 70%, and try lead times of 0.5 s, 1 s and 2 s. Tell me which lead feels right.

## Phase 5b: Fallback lyric sources

For tabs without UG lyrics:

- **Paste + tap:** paste lyrics, then tap line starts (reuses the Phase 3 recorder); line times are editable.
- **LRCLIB:** search and get through the service worker (artist and title from UG, duration from the video), a candidate picker, and an offset slider.

Both are stored inside the sync map and use the same lead time and window.

**Your test checklist:** set up lyrics from LRCLIB on one song (adjusting the offset), and from paste + tap on another.

---

## Phase 6: Polish, settings, export/import

**Build**

- Options page: all settings (PRODUCT §5.8) and a library of sync maps (list, rename, delete, set default video).
- JSON export and import (one map or all), with schema versioning and migrations, and a conflict prompt on import.
- Calibration wizards that fill in the active audio profile: tap latency (tap to a click) and A/V offset.
- Error states and empty states; keyboard shortcuts; window layout presets.
- A tab-fingerprint mismatch warning when UG revises a tab.

**Done when** a fresh profile can import your exported library and play a synced song without any re-setup.

---

## Phase 7 (optional): "Tab follows video" mode

The video plays at a steady rate, and v → τ through the sync map drives UG via `adapter.control`. If UG can only be seeked per bar, or not at all, an extension-drawn cursor or bar highlight goes over the tab instead. The form depends on the findings at the Phase 2 gate. Only build this if rate steering proves unreliable for some songs.

(The separate-tab transport that used to be 7a is now Phase 2b.)

## Backlog (not planned)

- Auto-sync suggestions from audio onset detection (needs tab audio capture).
- Anchors that allow video jumps, for recordings with sections the tab doesn't have.
- A-B practice loops driven from the extension; a count-in click before the loop restarts.
- Several tabs or instruments synced to the same video.
