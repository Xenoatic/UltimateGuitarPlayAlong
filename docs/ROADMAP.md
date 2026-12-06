# UG Play-Along: Roadmap

> Updated 2026-12-05. Spec: [PRODUCT.md](PRODUCT.md). UG investigation: [INVESTIGATION.md](INVESTIGATION.md).

## Status

| Phase | Scope | Status | Needs |
|---|---|---|---|
| 0 | Investigation: UG internals, embed feasibility | **▶ Waiting for your captures** | — |
| 1 | Scaffold + floating YouTube player with fine rate control | **✅ Done** (2026-12-05) | — |
| 2 | UG adapter (read): timeline, position, play state, speed | Next, once captures arrive | 0 |
| 2b | Separate YouTube tab transport (+ native PiP window) | Deferred: only if a video won't embed | 1 |
| 3 | Tap-sync recording, cleanup, editor, storage | Not started | 1, 2 |
| 4 | Tab-master playback, drift correction, audio profiles | Not started | 2, 3 |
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

**You do.** Follow [INVESTIGATION.md](INVESTIGATION.md): sanitized HAR captures, saved page, console snippet output, screenshots and a short questionnaire, for one Official tab and one Pro tab. Also the quick YouTube checks (embed availability, rate test).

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

## Phase 2: UG adapter (read)

**Goal.** Reliable tab time τ, the performed timeline, play state and speed, from UG, behind the `UgAdapter` interface.

**Build**

- `src/adapters/ug/`: data, clock and (if found) control probes, as designed in Phase 0.
- `ug-main` (MAIN world) hooks as required.
- Performed-timeline builder in `core`: repeats, voltas, D.S./coda, tempo and time-signature changes. Unit tests use fixtures taken from your captures.
- **Diagnostics overlay:**
  - shows tab id, bar count, the current performed bar (written bar + occurrence), beat, τ, speed and play state;
  - shows which probe layers are active;
  - **Copy diagnostics** button.
- **Metronome check:** a Web Audio click on every beat computed from τ. If it lines up with UG's cursor and backing track at 100% and 70%, the timeline and the clock are right.
- Probe the control functions (play, pause, seek, speed, mute) and report which work.

**Done when**

- On 2 Official tabs and 1 Pro tab (at least one with repeats and a tempo or time-signature change), the overlay's bar and beat match UG's cursor for the whole song.
- The metronome check sounds aligned at 100% and 70%. Estimated τ error < 30 ms.
- A speed change is reflected within 100 ms. A seek or loop jump is detected within 100 ms.
- The adapter says clearly which layer failed when you break it (e.g. on a non-Official tab).

**Your test checklist:** the same three tabs. Play the song through with the metronome check on, at 100% and 70%, then loop a section and click other bars. Report any bar where the overlay disagrees with UG.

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

**Build**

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
