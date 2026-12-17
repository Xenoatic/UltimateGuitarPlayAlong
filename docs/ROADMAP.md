# UG Play-Along: Roadmap

> Updated 2026-12-07. Spec: [PRODUCT.md](PRODUCT.md). UG investigation: [INVESTIGATION.md](INVESTIGATION.md).
>
> How to read this: each phase lists its **steps** and its **tests**. `- [x]` = done, `- [ ]` = not yet.
> Steps are ticked when Claude has built them. Tests are ticked when **you** have tried them and they worked.

## Status

| Phase | Scope | Status |
|---|---|---|
| 0 | Investigation: UG internals, embed feasibility | ✅ Done (2026-12-05) |
| 1 | Floating YouTube player with fine rate control | ✅ Done (2026-12-05) |
| 2 | UG adapter: timeline, position, play state, speed | ✅ Done (2026-12-06); a tab with repeats still untested |
| 2b | Separate YouTube tab transport | ⏸ Deferred: only if a video won't embed |
| 3 | Tap-sync recording, cleanup, editor, storage | ✅ Done (2026-12-06) |
| 4 | Tab-master playback, drift correction, audio setups | ✅ Done (2026-12-06) |
| 5a | Lyrics window from the UG tab's own lyrics | ✅ Works (2026-12-06) |
| 5b | Other lyric sources: paste + tap, LRCLIB | ⏸ Deferred until after Phase 6 (your call) |
| 5c | One Sync window + map files in the repo | 🔨 Built, some tests left |
| Fixes | F1–F28 from your tests | 🔨 Built, some tests left |
| 8 | **Auto-map**: one button makes the sync map from the video's sound | 🔨 Started 2026-12-07 (your pick, before Phase 6) |
| 6 | Polish: options page, calibration, shortcuts | ⬜ Not started (partly covered by the fixes) |
| 7 | Optional: "tab follows video" mode | ⬜ Not started |

**Next:** Phase 8 (Auto-map): run ✨ Auto-map on your three tapped songs. Then Phase 6.

Decided in the Q&A (PRODUCT §12): the tab leads; TypeScript + esbuild; UG audio auto-muted; audio setup profiles; UG's own lyrics with a lead time.

## Load the extension

1. Claude runs the build after every change, so `dist/` is always current. (To build yourself: `npm install` once, then `npm run build`.)
2. In Chrome, open `chrome://extensions`, switch on **Developer mode**, click **Load unpacked** and pick the `dist/` folder.
3. After each change: click **↻ reload** on the extension's card, **then reload the UG tab**.
4. Logs: DevTools on the UG tab → Console → context dropdown → **UG Play-Along** (the embed logs in the `www.youtube.com` context).

---

## Phase 0: Investigation ✅

Goal: replace guesses about UG and the YouTube embed with evidence.

**Steps**
- [x] You captured probe reports and HAR files (one Official tab with lyrics, one Pro tab)
- [x] Claude analysed them and filled in the findings log (INVESTIGATION.md, Q1–Q16)
- [x] Adapter design decided: data source, clock source, control method

**Done when we know, with evidence**
- [x] Where the tempo map, time signatures, bar count, repeats and lyrics come from
- [x] How to read the playback position precisely (≤ 50 ms)
- [x] How to play, pause, seek, change speed and mute UG
- [x] Whether UG's page lets a YouTube embed in

---

## Phase 1: Floating YouTube player with fine rate control ✅

Goal: prove the video's speed can be steered finely, without changing pitch, inside a UG page.

**Steps**
- [x] Project scaffold (TypeScript, esbuild, Vitest, manifest)
- [x] Floating window: drag, resize, minimize, position remembered
- [x] Paste a YouTube link → the video plays in the window
- [x] Embed script: rate control with pitch kept, timestamped samples, ad and error detection, tap keys forwarded
- [x] Rate lab: rate slider, wobble test, live measurements

**Done when**
- [x] Rate 1.037 measured as 1.037 ± 0.002 over 60 s (measured: 1.0370)
- [x] No pitch change at 0.9 or 1.1
- [x] YouTube doesn't undo the rate (0 overrides seen)
- [x] Wobble test sounds clean
- [x] Works on your real songs (all official videos tested embed fine)

---

## Phase 2: UG adapter ✅

Goal: read the tab's time, bars, beats, play state and speed from UG's player.

**Steps**
- [x] MAIN-world bridge: finds UG's engine, hooks it, polls its clock ~30 Hz
- [x] Adapter: tab clock (fitted line, measured rate, jump detection) and bar/beat timeline, cached per tab
- [x] **UG link** window: each layer's status, bar/beat/time/speed, **Scan bars**, metronome check, control tests, Copy diagnostics
- [x] Video window remembers the last video per tab

**Done when**
- [x] Bar and beat match UG's cursor on 2 tabs (Father Christmas, Christmas Wrapping, incl. 6/4 and 3/4 bars)
- [x] Metronome check lines up (at 0 ms offset)
- [x] Speed changes, bar clicks and loop jumps show up straight away
- [x] We know which control tests work (play, pause, seek, speed work; UG's speed display doesn't follow)
- [ ] A tab with **repeats** (repeat signs, voltas) also matches; none available yet (findings Q17)

---

## Phase 2b: Separate YouTube tab transport ⏸

Deferred: build it when a video you need says "Playback on other websites has been disabled".

**Steps**
- [ ] Script on `youtube.com/watch` with the same video bridge as the embed
- [ ] Relay through the service worker
- [ ] "Open in YouTube tab" (automatic when embedding is disabled), and pairing with an open YouTube tab
- [ ] Native picture-in-picture so the video floats over the UG page
- [ ] Warning when Chrome throttles the background tab

**Done when**
- [ ] An embed-blocked video plays and follows the tab, in the background and in PiP

---

## Phase 3: Tap-sync recording, cleanup, editor ✅

Goal: make a good sync map in a few minutes.

**Steps**
- [x] Cleanup of taps (jitter, missed and double taps) and the map format
- [x] Record: tap along, Esc/Stop ends, saved automatically
- [x] Preview clicks over the video
- [x] Video per tab: the last video loads by itself; **Synced videos** list
- [x] Editor: bar timeline, Fix selection, Use my taps, Smoothing, nudge, punch-in, pin, section break, unsynced, Undo/Redo
- [x] Edits saved at once in Chrome's storage

**Done when**
- [x] Synthetic tests: anchors within 15 ms RMS at ±40 ms tap jitter; missed and double taps repaired
- [x] On a real song, the preview clicks line up after cleanup
- [x] Edits survive a page reload

---

## Phase 4: Tab-master playback ✅

Goal: press UG's Play and the recording follows, tightly, at any UG speed.

**Steps**
- [x] Sync engine: rate steering, seeks only on big errors or jumps, cueing for clean starts
- [x] Playback loop: UG clock + video samples → engine → video
- [x] UG muted while the video plays, restored on pause
- [x] Audio setups (A/V offset + tap latency), switchable from the launcher
- [x] Readout (error, rate, seeks) and trace export
- [x] Fixes from your first test: beat/bar mix-up detection, speed feed-forward, intro tempo

**Done when**
- [x] Full song at 100% and 70% stays in time (typical error 2–20 ms)
- [x] A loop repeats cleanly ("very very accurate", 2026-12-07)
- [x] Clicking another bar re-syncs quickly (~0.3 s)
- [x] Pause and resume: no drift builds up

---

## Phase 5a: Lyrics window ✅

Goal: karaoke-style current and next line, from the UG tab's own lyrics, a little before they're sung.

**Steps**
- [x] Lyrics read from UG's own data (no extra requests)
- [x] Lines and words grouped; section labels kept
- [x] Lyrics window: current line lit word by word, progress bar, next line
- [x] ⚙ settings: text size, background, lead time (default 1 s), hide YouTube captions
- [x] Timing offset, all songs and per song (F1)
- [x] Progress fill runs over the sung part; the next line waits until the current one is sung (F18)

**Done when**
- [x] Each line appears about the lead time before it's sung, at 100% and 70% ("really good")
- [x] The line that cut off early (close next line) now stays until it's sung (F18, see Fixes)

---

## Phase 5b: Other lyric sources ⏸

Deferred until after Phase 6 (your call, 2026-12-07). For tabs with no UG lyrics.

**Steps**
- [ ] Paste lyrics + tap the line starts
- [ ] LRCLIB search with a candidate picker and an offset

---

## Phase 5c: One Sync window + map files in the repo

Goal: make a map from one window, and keep maps as files in the repo so they ship with the extension.

**Steps**
- [x] One map model: every recording and punch-in is a "take" (schema `ugpa.syncmap/2`); old maps migrate by themselves
- [x] Readable label on each map ("Artist – Song")
- [x] One **Sync** window (replaces Sync + Editor): status strip (UG link + Scan bars, Video, Map), Record from bar N, the editor
- [x] **More** row: Import downbeats…, Import map…, Start over, Diagnostics
- [x] Launcher: Video · Sync · Audio · Lyrics · audio setup · UG link · Dev
- [x] Map files in `maps/` (one `.json` per tab + video), checked and bundled by the build
- [x] Your edits layered over a bundled map: "your edits", "file changed" → Use the file / Keep mine, Revert
- [x] Export map (downloads the file, named for `maps/`)
- [x] Import map (describes it, refuses another tab's map, asks before replacing yours, Undo)
- [x] Save straight into the `maps/` folder, no download step (F19)

**Your tests**
- [x] Scan, record, punch in, fix and smooth a map from the Sync window alone
- [x] Maps saved into `maps/` and committed (Father Christmas, Run Rudolph Run, Christmas Wrapping)
- [ ] Map light: says "bundled" for a map from `maps/`; "your edits" after an edit; back to bundled after Revert
- [ ] Remove the extension, load `dist/` again: the bundled maps are there and playback follows them
- [ ] Import a map someone else made: it says what it is; on the wrong UG tab it refuses; over your map it asks first, Undo brings yours back
- [ ] Punch-ins survive a smoothing change, and playback doesn't jump after punch-ins (F3, F4)

---

## Fixes from your tests (F1–F28)

**Steps**: what was built (all done).

Song settings (Audio window → **Song settings**, saved in the map so they travel with map files):
- [x] **F1. Lyrics timing:** per song (Song settings → Lyrics) and for all songs (Lyrics ⚙ → Timing)
- [x] **F2. Song speed:** Off / Auto (from the map) / Set %. UG plays at its speed × the song speed. UG's own speed display keeps showing your practice speed; Video → Details shows both
- [x] **F5. Song delay:** ±5 ms buttons, adjustable while playing
- [x] **F3. Punch-ins kept** when smoothing changes
- [x] **F4. No jumping after punch-ins** (lead-in taps skipped, backwards anchors ignored)

Recording and launcher:
- [x] **F6. Tap mode:** "Every beat" is the default; "Downbeats" renamed "Beat 1 of each bar only"
- [x] **F7. Clearer launcher:** "Audio: Default" picker; the Play button is now **Audio**
- [x] **F8. Count-in:** checkbox in the Sync window; one bar of clicks at the song's tempo (UG tempo × song speed × record speed)

Video window:
- [x] **F9. Follow readout** under the video; **Details ▸** (collapsed) holds the link box, synced videos, map buttons and the numbers
- [x] **F10. Free run:** a video with no map (or bars not scanned) still plays from UG's time, with a ⚠ warning. Song settings → No-map start; Audio → "Play videos with no sync" turns it off
- [x] **F11. Bulk import, no rebuild:** Import maps… (many files, or an Export all file) and Export all

Editing the map (Sync window):
- [x] **F12. Delete bars:** select → Delete (button or key); Undo brings them back
- [x] **F13. Move the map:** Map chip → "starts at bar [n] Move"
- [x] **F14. Set tempo:** Bars [a]–[b] [bpm] → Set tempo

Playback together (2026-12-07):
- [x] **F15. Pause the video → UG pauses; play the video → UG starts at the matching point**
- [x] **F16. UG muted during the video's lead-in**, not only once the video starts
- [x] **F17. No click needed on the video before the first play** (the video starts muted and stops at once when it loads, after YouTube's player says it's ready)
- [x] **F21. The video no longer starts by itself when the page loads**

Lyrics:
- [x] **F18. Progress fill** runs over the sung part; the next line takes over only once the current line is sung

Map files and windows:
- [x] **F19. Save to maps/ ▾** (Sync window): This map / New maps only (skip existing) / All maps, overwrite / Choose folder…
- [x] **F20. Hide all / Show all** windows (launcher)
- [x] **F22. Scan maps folder** (Video → Details): adds every map file in the folder (subfolders too) to Chrome, no build needed. For people you share the extension with
- [x] **F23. Typing in our boxes moved UG** (digits are UG shortcuts): keys typed in the extension's boxes stop at its windows
- [x] **F24. From this bar on: ◀50 ◀10 10▶ 50▶** (Sync window): moves the bar playing now and everything after it, no selection needed
- [x] **F25. + bar before / + bar after** (Sync window, Map chip): adds the tab's next bar at the tempo beside it, no punch-in needed
- [x] **F26. The video plays on after the tab ends** (outro, reverb) instead of stopping with UG; pausing the video or playing UG ends that
- [x] **F27. Start loop on Christmas Wrapping** (trace 2026-12-08): when YouTube took longer to start than to seek, every cue landed too close and the engine re-cued forever (1,789 seeks, never played). The cue now allows for the start-up time, and plays anyway after 5 cues in a row
- [x] **F28. Stop video playback** (launcher, under Hide all): UG plays on its own with its own sound, e.g. to work on a section; click again to turn the video back on

**Your tests**
- [x] F1: lyrics timing tuned (about 410 ms on your song)
- [x] F4: loops and playback accurate
- [ ] F1: on another song, is the lyrics number about the same (~410 ms)? If so, tell Claude: it may be a bug, not the song
- [x] F2: Speed **Set 104** (fixed 2026-12-07: it only applied after touching UG's speed menu) on Father Christmas; Details shows "UG speed: 100% shown × song speed 104.0%"; change UG to 70% and it follows; try **Auto** (should be near 104%)
- [ ] F5: Delay +50 (seemed to do nothing 2026-12-07; likely masked by the F2 bug; test again, a big value like +300 makes it obvious): UG sounds about 50 ms behind the recording; kept after a reload
- [ ] F6/F7: launcher reads Video · Sync · Audio · Lyrics · Audio: Default; new maps start in "Every beat"
- [ ] Video speed in the Sync window (record speed) slows the video while recording (failed 2026-12-07; the embed now re-applies the rate every 50 ms; test again)
- [ ] F8: Count-in on a first recording: one bar of clicks, then the video. On a punch-in, the clicks land on the bar before
- [ ] F9: Video window shows one status line and **Details ▸**
- [ ] F10: a video with no map plays along with the ⚠ "No sync map…" warning
- [ ] F11: Export all, then Import maps… that file elsewhere: the summary lists what was added
- [ ] F12: Delete a bar or two; Undo; change Smoothing: they stay deleted
- [ ] F13: Move a map recorded "from bar 1" to start at bar 6: playback follows the chart
- [ ] F14: Set tempo on the intro bars: starting UG at bar 1 lines the intro up
- [ ] F15: pause the video → UG pauses; press play on the video → UG starts at the same point
- [ ] F16: no UG sound leaks before the video starts
- [x] F17: after a page reload (fixed 2026-12-07: the video is primed muted once YouTube's player is ready), UG's Play starts the video with no click on it first
- [x] F18: the line that cut off early (next line close behind) now fills fully before moving on
- [x] F19: Save to maps/ → All maps, overwrite writes all three songs; New maps only skips existing ones
- [ ] F20: Hide all hides every window; Show all brings them back
- [ ] F21: reloading the page leaves the video paused
- [x] F22: put a map file in `maps/`, Video → Details → **Scan maps folder** (pick the folder the first time): the note says it was added
- [ ] F23: type numbers in the BPM or "starts at bar" box: UG's cursor stays put
- [ ] F24: while playing, press 10▶ a few times: the bars before stay, the rest move; Undo works
- [ ] F25: + bar before / + bar after add one bar each press, at the right tempo
- [ ] F26: let UG play to the end of the tab: the video carries on to its own end
- [ ] F27: Christmas Wrapping: UG's Play starts the video at once and it follows
- [ ] F28: Stop video playback → UG alone with its sound; turn on → the video follows again

---

## Phase 8: Auto-map

Goal: a button in the Sync window that makes the whole map from the video's sound, with no tapping. You fix any wrong guess with the existing tools (Move map, Fix selection, Delete, Set tempo, punch-in).

Decided (2026-12-07): fully automatic, including where bar 1 is; our own analysis code in `src/core` (no library). How it works: while the video plays once (at 2× if that works), the YouTube frame records its sound. The extension finds the beats, guided by the tempo and bar lengths UG already gives us, then lines the tab's bars up with them. The result is saved as a take, like your taps.

**Steps**
- [x] 1. Audio capture test: Sync → More → **Test audio capture** (records 6 s at 1× and 4 s at 2×, reports level, gaps and timing)
- [x] 2. Record a whole song's sound at 2× (no pitch correction: plain resampling keeps the onsets sharp)
- [x] 3. Onset detection: where notes start, plus a bass version for downbeats (`core/auto-map`, unit-tested)
- [x] 4. Beat tracking near the tab's tempo (`core/auto-map`, unit-tested: steady, speeding up, a 3/4 bar)
- [x] 5. Line the tab's beats up with them: bar 1 where the music starts, beat 1 from the bass accents
- [x] 6. **✨ Auto-map** button (Sync window, record row): saves the result as an every-beat take; with a map already there, compares and asks first
- [x] 6b. Every tab beat placed in order, judged against the local tempo, so none can be skipped (Father Christmas slipped twice without it)
- [x] 6c. Breaks: bars with no beats heard are flagged as problems ("after a break: check beat 1"), smoothing stops at them, and beat 1 is found again after each from the bass and **chord changes**
- [x] 6d. Sync window: ◀ beat / beat ▶ moves the bar lines from the selected bar on by one beat (manual fallback, undoable)
- [x] 6e. Break check: Problem ▶ on the bar after a break turns on Preview clicks, plays into it and asks "◀ One beat earlier / ✓ Beat 1 is right / One beat later ▶" (✓ clears the problem). Why: on Father Christmas the sound can't tell beat 1 after the break (checked against the song file: bass, chord changes and the sung syllables all point the wrong way or nowhere), so Auto-map's answer there needs your ear
- [x] 6f. "From this bar on: ◀50 ◀10 10▶ 50▶" in the Sync window: moves the bar playing now (or the selected bar when paused) and everything after it, taps included; no selection needed
- [ ] 7. Accuracy check against your three tapped maps, and the capture delay measured from them (Father Christmas, Run Rudolph Run, Christmas Wrapping)

**Your tests**
- [x] Step 1: Test audio capture says ✓ at 1× and 2× (2026-12-07: −18 dB, 0 gaps, video moved exactly 1.00× and 2.00×)
- [ ] Auto-map on your three tapped songs: close to your maps?
- [x] Auto-map on a new song: playable after at most a couple of fixes (2026-12-07, you: "automap seems to be good, it's not too hard to adjust it")

---

## Phase 6: Polish

**Steps**
- [x] Export and import of the whole library (done as F11, F19, F22)
- [x] Warning when UG changed the tab since the map was made (done in 5c: the Sync window's status strip)
- [x] Player panel (2026-12-17): one panel on the right edge replaces the launcher buttons and the Audio window: video on/off, lyrics, audio setup with its delay (◀50 ◀10 [ms] 10▶ 50▶), Hide all, More options, Make or fix sync maps…, Troubleshooting. Song settings moved to Sync → Song settings; the per-song delay is gone (folded into the map's bars on load; all map files had 0)
- [ ] Sync window redesign (you, 2026-12-07: "the interface is just awful"): too many buttons in rows, useful ones (Shift all, nudges) hidden under More. Later; practising comes first
- [ ] Options page: all settings, and a map library (list, rename, delete, set default video)
- [ ] Calibration wizards: tap latency (tap to a click) and A/V offset
- [ ] Better error and empty states
- [ ] Keyboard shortcuts
- [ ] Window layout presets

**Your tests (player panel)**
- [ ] Right-edge buttons: Hide/Show windows, Play-Along (opens/closes the panel, with the status dots), Stop video (UG works normally; click again to play along)
- [ ] Panel: Video On/Off, Show/Hide video and lyrics work
- [ ] Switching audio setup changes the delay; ◀50 ◀10 10▶ 50▶ step it and it sticks per setup
- [ ] Sync → Song settings: UG speed and lyrics timing still work and are saved with the map

**Done when**
- [ ] A fresh Chrome profile can import your library and play a synced song without any setup

---

## Phase 7 (optional): "Tab follows video" mode

Only if steering the video's rate sounds bad on some songs.

**Steps**
- [ ] The video plays at a steady rate, and the sync map drives UG's position
- [ ] If UG can't be driven finely enough: an extension-drawn cursor over the tab instead

---

## Backlog (not planned)

- (Auto-sync from audio is now Phase 8)
- Anchors that allow video jumps, for recordings with sections the tab doesn't have
- A-B practice loops driven from the extension, with a count-in before each restart
- Several tabs or instruments synced to the same video
- **TIDAL as a music source** (your request, 2026-12-07). Needs a new transport and an investigation first: can its playback rate be set with pitch kept, can its position be read precisely, can it be embedded?
- Automatic map backup to the `maps/` folder
- Per-word lyrics timing readout (for debugging a line that cuts off)
- "Bar 1 is here" button for free run
