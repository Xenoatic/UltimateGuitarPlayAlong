# UG Play-Along: Product Spec

> Draft v0.3 · 2026-12-05 · Phase 1 done · Phase 0 waiting for captures · Personal tool, not for the Chrome Web Store. Decisions from the Q&A are in §12.

## 1. Summary

UG Play-Along is a Chrome (Manifest V3) extension for playing along with the **real recording** of a song (a YouTube video) while reading an Ultimate Guitar **Official** or **Pro** tab. It keeps UG's tab cursor and the recording in time with each other.

You tap along once to build a per-song *sync map*. After that, UG's player is the clock and the video follows it, including speed changes, loops and seeks. Pitch stays the same. A floating lyrics window shows the current line.

## 2. Goals and non-goals

**Goals**

- **G1.** Sync any YouTube recording to a UG Official/Pro tab with a few minutes of tapping and light editing.
- **G2.** During playback, the tab cursor and the audio stay within about 30 ms of each other (p95), with no audible pitch change.
- **G3.** UG's own controls (play/pause, click-to-seek, loop, speed %) keep working, and the video follows them.
- **G4.** A floating, resizable video window and a lyrics window on the UG page.
- **G5.** The extension survives UG site changes: all UG-specific code lives in one adapter that diagnoses itself and says clearly what broke.

**Non-goals (v1)**

- Plain text tab and chord pages, which have no player.
- Automatic beat detection or auto-sync from audio.
- Sharing, multiple users, mobile.
- Downloading or ripping YouTube or UG content.
- Work to meet Chrome Web Store requirements.

## 3. Glossary

| Term | Meaning |
|---|---|
| **Tab time τ** | Position in the tab, in seconds at 100% speed, along the *performed* timeline (repeats expanded). |
| **Performed bar n** | Bar index in playback order, 0-based. A bar inside a repeat appears twice. Maps to (written bar, occurrence). |
| **T_n** | Tab time where performed bar *n* starts, from the tab's tempo map and time signatures. |
| **Video time v** | YouTube media time (`<video>.currentTime`), in seconds. |
| **V_n** | Video time where performed bar *n* starts, from taps. |
| **Anchor** | A (performed bar, beat, V) entry. A sync map is an ordered list of anchors. |
| **Stretch k_n** | (V_{n+1} − V_n) / (T_{n+1} − T_n): how much longer the recording's bar is than the tab's bar. |
| **UG speed s** | UG's speed setting as a factor (70% → 0.7). |
| **Tab-master mode** | Default. UG's player is the clock; the video's playbackRate is steered to follow it. |
| **Video-master mode** | Fallback. The video plays at a steady rate, and the extension moves UG's cursor to match. |

## 4. User flows

### 4.1 Sync a song for the first time

1. Open a UG Official/Pro tab. A small **Play-Along** launcher appears on the page.
2. Paste a YouTube URL. The floating video window opens.
3. Click **Record sync** and choose:
   - which bar the first tap is on (the list shows performed bars, e.g. "Bar 9 (2nd time)"), so intros and count-ins can be skipped;
   - the tap mode: downbeats (default) or every beat;
   - the recording speed (e.g. 100% or 75%, pitch preserved; slower can make taps more accurate).
4. Play the video and tap the tap key on each downbeat. A live counter shows the bar being tapped. Esc stops.
5. The extension cleans up the taps (§6.2) and opens the editor with suspicious bars flagged.
6. Preview with a click track (a click at every anchor) mixed over the video, starting from any bar. Fix flagged bars by nudging them or re-tapping a range.
7. The sync map is saved automatically for (UG tab id, YouTube video id).

### 4.2 Practice

1. Open the same UG tab. The extension finds the saved sync map(s) and loads the video. If there are several videos, you pick one.
2. Press UG's Play button. The video seeks to the matching position and follows UG: speed %, loops, clicks on other bars, pausing.
3. The lyrics window shows the current line and the next one.

### 4.3 Fix the sync later

Open the editor from the launcher. Nudge bars or sections, re-tap a range ("punch in"), undo or redo.

### 4.4 Set up lyrics

See §5.7 and §6.6.

### 4.5 Back up

Export one sync map or all of them as JSON. Import merges by (tab id, video id) and asks when there is a conflict.

## 5. Functional requirements

### 5.1 Video window

- **FR-V1.** A floating window on UG tab pages. Drag it by the title bar, resize it from the corner, minimize or close it. Its size and position are remembered.
- **FR-V2.** Accepts YouTube URLs in the forms `watch?v=`, `youtu.be/`, `shorts/` and `embed/`, with an optional start time.
- **FR-V3.** Playback rate can be any value in the clamp range, with ≥0.001 resolution, and pitch is preserved (`preservesPitch = true`).
- **FR-V4.** While playing, the window reports video time, rate and paused/buffering/ad state at ≥20 Hz. Each sample is timestamped where it is taken.
- **FR-V5.** Detects and reports "embedding disabled", ads and errors. Sync is suspended during ads.
- **FR-V6.** Taps still work when the video iframe has keyboard focus: the script in the iframe forwards the tap key with its timestamp.

### 5.2 Tap-sync recording

- **FR-T1.** Choose the first tap bar (from the performed bar list), the tap mode (downbeats or beats) and the recording speed.
- **FR-T2.** The tap key is configurable. The default is Space, which UG and YouTube don't receive while recording. Taps are timestamped from `KeyboardEvent.timeStamp` and converted to video time by interpolating the video time samples.
- **FR-T3.** A global tap-latency offset (ms), with an optional calibration step (tap along to a click).
- **FR-T4.** Raw taps are always kept, so the cleanup can be run again.
- **FR-T5.** Punch-in: re-record a range of bars without losing the rest.

### 5.3 Cleanup and editor

- **FR-E1.** Automatic cleanup: smoothing, inserting missed taps, removing double taps, flagging outliers (§6.2).
- **FR-E2.** Timeline editor. Bars are blocks on a video-time axis. It shows raw taps against anchors, the residual per bar and flags. You can zoom and scroll, and click to seek or preview.
- **FR-E3.** Editing:
  - nudge a bar by ±10 ms or ±50 ms, or shift a selected range;
  - pin or unpin anchors (pinned anchors survive re-smoothing);
  - insert a section break, so smoothing stops at a real tempo change;
  - mark a bar as unsynced.
- **FR-E4.** Every edit can be undone and redone.
- **FR-E5.** Preview with a click track at the anchor times, played over the video from any bar (Web Audio in the UG page).

### 5.4 Storage

- **FR-S1.** Sync maps live in `chrome.storage.local`, keyed by (UG tab id, YouTube video id). A tab can have several videos; one is marked as the default.
- **FR-S2.** Each map stores a fingerprint of the tab's structure: the performed bar count and a hash of the tempo and time-signature map. The extension warns when UG's tab has changed.
- **FR-S3.** JSON export and import, for one map or all of them, with a versioned schema and migrations.

### 5.5 Tab-master playback (default)

- **FR-P1.** UG play/pause → video play/pause. A UG seek or loop jump → video seek. UG speed *s* → the video rate scales by *s*.
- **FR-P2.** Rate steering: a feed-forward rate of *s × k_n* plus drift correction (§6.3). The video is not seeked for errors below the threshold (default 150 ms).
- **FR-P3.** The rate is clamped: 0.25–2.0 overall by default, and the correction adds at most ±4% on top of the feed-forward rate.
- **FR-P4.** Outside the synced range (before the first anchor or after the last), behaviour is configurable: extrapolate with the nearest *k*, or pause the video.
- **FR-P5.** **Audio setup profiles**, because your audio output varies. Each profile (e.g. "Wired", "Bluetooth", "Interface") stores an A/V offset (ms) and a tap latency (ms). A quick switch sits in the launcher and the HUD, and the last profile used is remembered.
- **FR-P6.** A HUD that can be switched on, showing the current bar, the error (ms), the rate and the number of seeks. A session trace can be exported for tuning.
- **FR-P7.** UG's own audio (backing track or synth) is **muted automatically** while the video plays and restored afterwards, if the adapter can control it. Otherwise the extension tells you to mute it yourself.

### 5.6 Video-master fallback

- **FR-F1.** A per-sync-map switch: "tab follows video". The video plays at a steady rate (your speed, pitch preserved). The extension maps *v* to *τ* through the sync map and moves UG's cursor through the adapter's control API.
- **FR-F2.** If UG can't be driven continuously, this mode falls back to seeking once per bar, or draws the extension's own cursor or bar highlight over the tab. Which of these is possible depends on Phase 0.

### 5.7 Lyrics

- **FR-L1.** A floating lyrics window: draggable and resizable. The current line is highlighted karaoke-style, with an optional progress fill across the line, and the next line is shown below. Font size and opacity are adjustable.
- **FR-L2.** Lyric sources, in order of preference:
  1. **the UG tab's own lyrics: the primary source** (your call, 2026-12-05). They are aligned to beats, so no tapping is needed;
  2. pasted lyrics, with line starts tapped using the same tap engine (fallback for tabs without lyrics);
  3. time-synced lyrics from LRCLIB, searched by artist, title and duration, with an offset slider (fallback).
- **FR-L3.** Line timing is stored in the sync map, in video time (or tab position for source 1).
- **FR-L4.** **Lead time:** each line becomes current *before* it is sung, so you can read ahead. The default is 1.0 s, adjustable from 0 to 3 s in 0.1 s steps. The lead is in real seconds, so at 70% speed you still get the full lead to read.
- **FR-L5.** YouTube's own captions in the player are hidden while the lyrics window is on, with a setting to keep them. (The "lyrics" seen in Phase 1 testing were YouTube's captions.)

### 5.8 Settings

Tap key, tap latency, A/V offset, rate clamps, correction gain and horizon, seek threshold, out-of-range behaviour, default mode, window layouts, debug HUD.

## 6. Sync model

### 6.1 Data

For each performed bar (and each beat, in beat mode), the adapter supplies T (tab seconds at 100%) and the taps supply V. Between anchors the target is interpolated linearly in bar fraction by default. Monotone cubic interpolation is an option to soften the rate steps at bar lines.

### 6.2 Tap cleanup

Proposed algorithm. It is pure code in `src/core` with unit tests.

1. Assign taps to consecutive performed bars (or beats), starting at the chosen first bar.
2. For each interval compute the stretch *k_i* = Δtap / ΔT. Working in *k* instead of raw intervals means time-signature and tempo changes in the tab don't trigger false alarms.
3. Compare each *k_i* with the local median of its neighbours (±4):
   - about 2× → a missed tap: insert an interpolated tap and flag it;
   - two neighbouring intervals at about 0.5× each → a double tap: drop the tap that fits worse and flag it;
   - any other deviation over 25% → flag it for checking.
4. Smooth: for each bar *n*, fit a weighted local linear regression of tap time against T over ±3 bars (tricube weights). The fit never crosses a section break, and pinned anchors are left as they are. Averaging about 7 taps should cut 20–50 ms of jitter to roughly 10–20 ms.
5. Flag anchors where |tap − fit| > 60 ms.

The parameters are in settings. The algorithm is deterministic and covered by synthetic tests: jitter, drift, missed and double taps, tempo changes.

### 6.3 Rate controller (tab-master)

The controller ticks at about 10–20 Hz. All samples are converted to a common wall clock first (§6.4). Then:

- **Tab time now, τ(t):** from the adapter, interpolated between observations.
- **Target video time:** v\*(t) = interp(anchors, τ(t)) + A/V offset.
- **Video time now, v(t):** the latest sample plus rate × the sample's age.
- **Error:** e = v\* − v.
- **Feed-forward rate:** r_ff = s · k_n, where *k_n* is the stretch of the current bar.
- **Command:** r = clamp(r_ff · (1 + clamp(e / H, −c, +c)), r_min, r_max), with horizon H ≈ 3 s and c = 0.04. This is a proportional controller; add a small integral term if the traces show a steady bias.

Rules:

- Only send a new rate when |r − r_last| > 0.002, at most about 10 times a second, to avoid needless resampler changes.
- **Hard seek:** if |e| > 150 ms, or τ jumped (seek, loop, play start), stop correcting, seek the video to v\* plus the predicted seek latency, wait for `seeked` and playing, then resume.
  - *As built (Phase 4):* the seek is a **cue**: pause the video, seek it ahead of the tab by 1.5 × the learnt seek time + 0.1 s, wait for `seeked`, then send play just as the tab reaches that point (timed between ticks, early by the learnt play delay). The landing then doesn't depend on YouTube's seek time. A paused video already up to 1 s ahead of the tab is waited for instead of seeked. Right after a start the seek threshold is 400 ms for 1.5 s, so a small miss is fixed by the rate.
- UG paused → pause the video.
- UG count-in → hold the video until τ reaches the first bar, starting early by the seek latency.

### 6.4 Timing sources and clocks

- **Wall clock.** Everywhere it is `performance.timeOrigin + performance.now()`, in ms. This value can be compared across frames, including the cross-origin YouTube iframe. Every sample carries the timestamp of where it was taken, so messaging latency doesn't matter.
- **Video samples.** `currentTime`, `playbackRate` and a timestamp, at ≥20 Hz, plus one on each event (`play`, `pause`, `seeked`, `ratechange`, `waiting`).
- **Tab samples.** Whatever the adapter does best (§7.3). Between observations, τ = τ0 + s·(t − t0), corrected by an α-β filter.

### 6.5 Video-master mapping (fallback)

τ = interp⁻¹(anchors, v − offset). The extension then drives UG through `adapter.control` (seek, speed) or draws its own cursor overlay.

### 6.6 Lyrics timing

- **UG-embedded:** syllables or lines sit on beats → tab time → the display uses τ.
- **Pasted and tapped:** the line-start taps are in video time.
- **LRCLIB:** LRC timestamps are in recording time. A user offset (the video may have an intro) converts them to video time.
- **Display:** the current line is the last line with (start − lead) ≤ now, where *lead* is the FR-L4 lead time converted to that line's timebase: × UG speed *s* for tab time, × the current video rate for video time. Its progress is (now − start) / (next start − start), clamped to 0–1, so the fill only starts moving when the singing starts.

## 7. Architecture

```
┌──────────────── UG tab page (top frame, *.ultimate-guitar.com) ───────────────┐
│                                                                                 │
│  ug-main.js  [MAIN world, document_start]     ug-content.js  [isolated world]   │
│  probes & hooks only:            tagged       UgAdapter · SyncEngine · Recorder │
│  fetch/XHR taps, player     ── postMessage ─▶ Editor · Lyrics · overlays         │
│  objects, audio clock                         (Shadow DOM)                       │
│                                                     │  ▲                         │
│                                                     │  │ MessageChannel          │
│                                                     ▼  │ (VideoBridge)           │
│                             ┌──────────────────────────────────────┐            │
│                             │ <iframe src=youtube.com/embed/ID>    │ floating   │
│                             │   yt-embed.js [isolated, all_frames] │ window     │
│                             │   controls <video>, samples, keys    │            │
│                             └──────────────────────────────────────┘            │
└────────────────────────────────────────┬────────────────────────────────────────┘
                                         │ chrome.runtime
                              ┌──────────▼─────────┐  port  ┌──────────────────────────┐
                              │ service worker     │◀──────▶│ youtube.com/watch tab    │
                              │ storage · LRCLIB · │        │ yt-watch.js (fallback    │
                              │ relay              │        │ transport, same protocol)│
                              └────────────────────┘        └──────────────────────────┘
```

### 7.1 Components

| Component | Runs in | Responsibility |
|---|---|---|
| `ug-main` | UG page, MAIN world, `document_start` | Probes and hooks only: wrap fetch/XHR to capture tab data, find player objects, hook the audio clock if needed. Talks to `ug-content` by tagged `window.postMessage`. No app logic. |
| `ug-content` | UG page, isolated world | Orchestrator: UgAdapter, SyncEngine, recorder, editor, lyrics, overlays (Shadow DOM). |
| `yt-embed` | youtube.com/embed iframe, isolated, `all_frames` | VideoBridge server: controls `<video>`, sends samples, forwards tap keys, detects ads and errors. |
| `yt-watch` | youtube.com/watch tab (fallback transport) | The same VideoBridge server. |
| Service worker | Extension | Storage helpers, LRCLIB fetch, relay for the watch-tab transport, export/import downloads. |
| Options page | Extension | Settings, library of sync maps, import/export. |
| `core` | Library bundled into the above | Pure logic: timeline, interpolation, cleanup, controller, LRC parser, schema and migrations. |

### 7.2 VideoBridge protocol (both transports)

- **Handshake.** The embed script sends `{type: 'ugpa:hello'}` to its parent with targetOrigin set to the UG origin. The parent replies by transferring a `MessageChannel` port, and all further traffic uses that port. The watch-tab transport sends the same messages over a `chrome.runtime` port through the service worker.
- **Commands:** `load(videoId, startSec)` · `play` · `pause` · `seek(vSec)` · `setRate(rate)` · `setVolume(v)`.
- **Events:** `sample{wallMs, vSec, rate, paused, buffering}` · `state{ready | ad | ended | error(code)}` · `key{code, wallMs}` (forwarded tap key).

### 7.3 UG adapter

This is an interface sketch. The final shape is decided after Phase 0.

- `detect()` → capabilities: which data, clock and control probes worked, and the adapter version.
- `getTabInfo()` → id, artist, title, tracks, URL.
- `getTimeline()` → performed bars `{writtenBar, occurrence, startSec, durSec, timeSig, tempoBpm, beats[]}`.
- `onPosition(cb)` → `{tauSec, bar, beat, playing, speed, wallMs, quality}`.
- `control?` → `play()`, `pause()`, `seek(bar, beat)`, `setSpeed(s)`, `mute()`.
- `getLyrics?()` → lyrics aligned to beats.

**Layered strategy.** Use the best layer that works, and report which one is in use:

1. **Data:** tab data from the page store (`.js-store` JSON) or from captured network responses (JSON or a Guitar Pro file).
2. **Clock:** a player state object (React/Vue internals or globals); failing that, an audio clock (a backing-track `<audio>` or Web Audio scheduling); failing that, cursor DOM changes plus interpolation from the tempo model.
3. **Control:** player methods; failing that, synthetic events on UG's own UI (play button, bar click, speed menu); failing that, keyboard shortcuts.

**Fails loudly.** The adapter shows a status badge and a **Copy diagnostics** button. The report it produces can be pasted to Claude when UG changes its site.

### 7.4 Planned permissions

- `storage`.
- Host permissions: `*://*.ultimate-guitar.com/*`, `https://www.youtube.com/*`, `https://www.youtube-nocookie.com/*`, `https://lrclib.net/*`.
- Content scripts as in §7.1.
- `declarativeNetRequest` only if Phase 1 shows that UG's CSP blocks the embed.

## 8. Key decisions

### D1. How to get fine-grained control of the YouTube video

**Facts**

- The IFrame Player API's `setPlaybackRate()` only accepts the player's supported rates (fixed steps), which is too coarse for continuous steering. Setting `<video>.playbackRate` directly accepts any value, and Chrome preserves pitch by default (`preservesPitch`).
- A content script with `all_frames: true` and a matching host pattern is injected into the cross-origin `youtube.com/embed/*` iframe. That gives direct access to the `<video>` element.
- YouTube embeds now require an HTTP Referer. An embed hosted inside an extension page fails with **Error 153**, because Chrome sends no Referer from there. An iframe inserted into the UG page's own DOM is requested by the UG page, so UG's referrer is sent (subject to UG's `Referrer-Policy`, to be verified).
- Video owners can disable embedding, which is common for label and VEVO music videos. Those videos won't play in any embed, only on youtube.com.

**Options compared**

| | **A. Floating embed on the UG page** + script in the embed frame | **B. Separate YouTube tab** + script on the watch page |
|---|---|---|
| UX | ✅ One page, floating resizable window (your preference) | ❌ Two tabs or windows to arrange side by side |
| Fine rate control | ✅ Direct `<video>` access | ✅ Same |
| Videos with embedding disabled | ❌ Won't play | ✅ Plays |
| Referer / Error 153 | ✅ If the iframe is inserted into UG's DOM (verify UG's Referrer-Policy). ❌ If hosted in an extension page | n/a |
| UG page CSP | ❓ UG's `frame-src` must allow youtube.com (verify; workaround: a declarativeNetRequest rule) | n/a |
| Messaging | MessageChannel, sub-millisecond | Relayed through the service worker, a few ms. Timestamped samples make this fine |
| Background throttling | None (same visible page) | The YouTube tab is in the background. Tabs playing audio are mostly exempt, but this needs testing; a separate window is safer |
| Ads | Possible pre-rolls | Same, more often on watch pages |
| Keyboard | Clicking the iframe steals focus; the embed script forwards the tap key | Focus is split across windows |
| Exposure to YouTube UI changes | Lower: the embed player is plain | Higher: the watch page changes often |

**Decision: A as the primary transport.** Phase 1 verified it on 2026-12-05: every official music video you tried played in the floating window. **B is deferred:** it gets built only when a video you need refuses to embed (Phase 2b). Both sit behind the VideoBridge protocol, so the sync engine doesn't care which one is in use.

**B can still give a floating window.** The `<video>` on the YouTube tab can be shown in Chrome's native picture-in-picture window, which floats always on top and can be resized. You open it from Chrome's media controls in the toolbar, or with the YouTube page's right-click → Picture in picture. It is the same element, so rate control keeps working. To verify in Phase 2b: PiP plus rate control together, and whether entering PiP needs a click on the YouTube tab itself.

### D2. Which clock is the master

**Decision: tab-master (decided 2026-12-05, "whatever is the easiest").** It is the easiest option, for these reasons:

- It only needs to **read** UG: timeline, position, play state and speed. Driving UG's player is the biggest unknown in the project, and tab-master avoids it.
- UG's own features (speed %, loop, count-in, auto-scroll, click-to-seek) keep working natively. The video just follows them.

The cost:

- The recording is continuously time-stretched to the tab's metronomic tempo map. Expressive timing (push/pull, rubato) gets flattened.
- Rates other than 1 can cause mild stretching artifacts.
- Fermatas or bars in the recording that aren't in the tab produce rate spikes. These are handled by the clamps and hard seeks, or by marking the bars as unsynced.

**Prior art does the opposite.** Songsterr and alphaTab make the media the master and move their own cursor. They can, because they own the renderer. For us, video-master needs a UG adapter that can *write*. Its feasibility is decided at the end of Phase 2, and it is built in Phase 7 as the fallback mode.

### D3. Stack

- TypeScript (strict), bundled with **esbuild** into one file per entry point.
- No runtime dependencies. **Vitest** (dev only) for `core` tests.
- Vanilla DOM with **Shadow DOM** for overlays, so UG's CSS can't leak in. Canvas for the editor timeline.

Why: MV3 content scripts can't load ES modules directly, so there are several entry points to bundle. esbuild does that as a single fast dev dependency. Types pay for themselves on the protocol and adapter contracts. Confirmed in the Q&A. `@types/chrome` is the only other dev dependency.

### D4. Storage

`chrome.storage.local`. Sync maps are a few KB each; the default quota is 10 MB.

## 9. Risks and unknowns

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| R1 | UG renders the notation on canvas, so there is no DOM cursor to observe | Clock layer 3 is unavailable | Data and clock layers 1–2; found in Phase 0 |
| R2 | UG exposes position only coarsely (per beat or bar) | Jittery τ | Interpolate with the tempo model plus an α-β filter |
| R3 | Repeats and jumps (D.S., coda, voltas) | Wrong T_n | A performed timeline with (written bar, occurrence); test fixtures from captures |
| R4 | Embedding disabled on some music videos (all the official videos you tested on 2026-12-05 embedded fine) | No video in transport A | Deferred transport B (Phase 2b), with native PiP as the floating window; or pick another upload (lyric video, "Topic" art track) |
| R5 | YouTube resets `playbackRate` (ads, quality switch, its own UI) | Drift, rate fights | Re-apply on `ratechange`; detect the ad state and pause sync |
| R6 | Frequent rate changes cause audible artifacts | Sound quality | Rate hysteresis, smooth interpolation; listening test in Phase 1 |
| R7 | Error 153 or UG's CSP blocks the embed | Transport A blocked | Insert the iframe into UG's DOM; DNR rule for the CSP; fall back to B |
| R8 | UG changes its site | Adapter breaks | Isolated adapter, self-tests, a diagnostics dump to paste to Claude |
| R9 | Output latency (Bluetooth: often 150–250 ms); your setup varies | Audio feels late | Audio setup profiles with A/V offset and tap latency (FR-P5), plus calibration |
| R10 | The tab and the recording differ (live version, extra bars) | Rate spikes or seeks | "Unsynced" bars, section breaks; v2 idea: anchors that allow video jumps |
| R11 | Autoplay policy in the iframe | `play()` rejected | `allow="autoplay"` on the iframe; first play triggered by a user gesture |
| R12 | UG navigates between pages without reloading (SPA) | Stale state | Watch for URL changes and re-initialize the adapter |
| R13 | MV3 service worker gets suspended | Transport B and LRCLIB calls drop | Keep the worker stateless; long-lived ports; retries |

## 10. Prior art

- **Songsterr** has YouTube sync. Users report that the tab follows the video, and that slowing the speed slows the video too. They describe the sync as "usually pretty close", not perfect. The implementation isn't public. Optionally, capturing a Songsterr page's network traffic would show their sync-point format (see INVESTIGATION.md, step 7).
- **alphaTab** (open-source tab renderer and player) has an external-media mode in which the media is the master: the app pushes media time to the player about every 50 ms. Sync points pin bars to media times, and the markers between them are placed by the notation's tempo. Sync points address bars by **index + occurrence**, which is how it handles repeats. Position is normalized by `playbackRate`, so speed changes don't shift it. Its media sync editor is a good model for ours: drag markers, Alt+arrows nudge 10 ms (Shift: 100 ms), undo and redo.
- **Soundslice** syncs YouTube and audio with syncpoints and can guess syncpoints automatically.
- **Takeaway.** Everyone who owns their renderer makes the video the master. We don't own UG's renderer, which is why tab-master (with a read-only adapter) is the lower-risk default here.

## 11. Sync map format (schema v1, draft)

```json
{
  "schema": "ugpa.syncmap/1",
  "ugTabId": "3711242",
  "ugTabUrl": "https://tabs.ultimate-guitar.com/tab/artist/song-official-3711242",
  "ugFingerprint": { "performedBars": 112, "timelineHash": "sha256:…" },
  "videoId": "XXXXXXXXXXX",
  "videoDurationSec": 241.3,
  "isDefault": true,
  "createdAt": "2026-12-05T10:00:00Z",
  "updatedAt": "2026-12-05T10:20:00Z",
  "tapMode": "downbeat",
  "firstTapBar": 4,
  "offsets": { "tapLatencyMs": 0, "avOffsetMs": 0 },
  "rawTaps": [ { "bar": 4, "beat": 0, "vSec": 12.345 } ],
  "anchors": [ { "bar": 4, "beat": 0, "vSec": 12.351, "src": "fit", "pinned": false, "flag": null } ],
  "sectionBreaks": [ 48 ],
  "unsyncedBars": [],
  "lyrics": {
    "source": "lrclib",
    "offsetMs": -350,
    "lines": [ { "vSec": 20.1, "text": "…" } ]
  },
  "notes": ""
}
```

`bar` is always a **performed** bar index. `src` is one of `fit`, `manual`, `interpolated` or `inserted`.

## 12. Decisions from the Q&A (2026-12-05)

| # | Question | Answer | Consequence |
|---|---|---|---|
| Q&A-1 | Which clock leads? | "Whatever is the easiest" | Tab-master (D2). "Tab follows video" stays an optional Phase 7. |
| Q&A-2 | Audio output | Varies | Audio setup profiles with a quick switch (FR-P5), built in Phase 4. |
| Q&A-3 | UG's own audio during playback | Mute automatically | FR-P7. |
| Q&A-4 | Stack | TypeScript + esbuild | D3. |
| Q&A-5 | UG account | Pro/paid | Captures come from a working interactive player. |
| Q&A-6 | Typical videos | Official music videos | Every one you tested embeds fine in Phase 1, so transport B is deferred (D1, R4). |
| Q&A-7 | Start Phase 1 before the captures? | Yes | Phase 1 runs alongside Phase 0. |
| Q&A-8 | Version control | Local git repo | Captures and HAR files are git-ignored. Nothing is pushed. |

**Still open:** the tap key. The default is Space (kept from UG and YouTube while recording) and it is configurable, so this needs no answer now.

## 13. References

- alphaTab, audio and video sync: https://alphatab.net/docs/guides/audio-video-sync
- alphaTab, media sync editor: https://alphatab.net/docs/guides/media-sync-editor
- Chromium extensions group, YouTube embed Error 153 in extension pages: https://groups.google.com/a/chromium.org/g/chromium-extensions/c/OUJad0q-d_g
- Simon Willison, fixing Error 153 (Referrer-Policy): https://til.simonwillison.net/youtube/fixing-153-embed
- BassBuzz forum, "Syncing actual songs with Ultimate Guitar" (Songsterr behaviour): https://forum.bassbuzz.com/t/syncing-actual-songs-with-ultimate-guitar/57559
- UG help center, tab tools: https://help.ultimate-guitar.com/en/articles/14880177-what-are-tab-tools-and-how-to-use-them
- LRCLIB API: https://lrclib.net/docs (`/api/get`, `/api/search`)
