# UG Play-Along: Phase 0 Investigation

UG has no public API for its Official/Pro tab player, and Claude can't log in to UG. So you capture what the page does in your logged-in browser, and Claude analyses it locally. This file has two parts:

- **Part 1: the capture checklist (for you).** About 30–45 minutes.
- **Part 2: the findings log (filled in by Claude).** It is the source of truth for every UG-specific fact the adapter relies on.

The console snippets below are read-only. They only inspect the page and print results; they change nothing on the page or your account.

---

# Part 1: Capture checklist

## Privacy and file handling

- Save everything to **`investigation/captures/`** in this project. That folder is git-ignored. Claude reads the files locally and never uploads them anywhere.
- Use Chrome's **sanitized** HAR export (the default "Export HAR (sanitized)…"). It strips cookies and auth headers. Do **not** turn on "Allow to generate HAR with sensitive data".
- The page data can still include your UG username or profile info. That is fine locally; just don't share the files elsewhere.

## Quick path: the UG probe (recommended)

The extension has a built-in recorder, the **UG probe**. While armed, it records:

- the tab data UG downloads (JSON, Guitar Pro files);
- how the player makes sound and keeps time (Web Audio scheduling, `<audio>` elements, speed changes);
- what changes on the page while it plays (to find the cursor);
- your clicks on UG's controls;
- what the page's framework knows about the player components;
- UG's page data store and globals, searched for tempo, bar and lyrics fields.

Probe **v2** also connects to UG's player engine directly (see Q6). It records every call UG's buttons make to the engine and every event the engine sends back, and reads the engine's clock while playing. The panel shows a live line ("UG player: connected ✓ · playing · 23.45 s · bar index 11 · speed …") so you can see it working.

It saves all of this as one JSON report, replacing the console snippets, screenshots and most of the questionnaire below. The probe only observes: it wraps the functions UG uses and passes every call straight through, and it runs only after you arm it. **The panel's buttons don't control UG**, with one exception: the "Step through all bars" test moves UG's cursor bar by bar and then back.

For an Official tab with lyrics (a second tab is optional):

1. Reload the extension: `npm run build`, ↻ on the extension card, then reload the UG tab.
2. Click **UG probe** on the right edge of the page and follow the steps in the panel (Arm & reload; play, 70% speed, click a later bar, loop, using UG's own buttons; "Step through all bars"; open UG's own video if the tab has one; Save report). No HAR is needed.
3. Move the report into `investigation/captures/`, then click **Disarm** (it also expires on its own after 2 hours).

## Manual path (fallback, only if the probe can't be used)

## Step 0: Pick two test tabs (both paths)

1. **An Official tab that shows lyrics under the notation** (UG's lyrics are the primary lyric source). Ideally it also has repeats (repeat signs or voltas) and a tempo or time-signature change. Example URL shape: `…/tab/<artist>/<song>-official-<id>`.
2. **A Pro (Guitar Pro) tab**, URL ending in `…-guitar-pro-<id>`.

Write both URLs into `investigation/captures/notes.md`.

## Step 1: Network capture (HAR), once per test tab

1. Open the tab page while logged in. Press **F12** → **Network** panel.
2. Tick **Preserve log** and **Disable cache**. The filter should be **All**.
3. Reload with **Ctrl+R**. Wait until the player is ready (backing track loaded).
4. Do these actions slowly, about 5 seconds apart, and jot down the order and the clock time of each in `notes.md`:
   1. Play from the start for about 10 s → **Pause**.
   2. Set the speed to **70%** → Play about 5 s → Pause.
   3. Click a bar further down (seek) → Play about 5 s.
   4. Turn on **loop** for a few bars if it exists; let it loop twice.
   5. Mute or unmute the backing track, or switch backing track ↔ synth, if possible.
   6. Pause.
5. In the Network panel, click the **download arrow** (Export HAR) → **Export HAR (sanitized)…**. Save it as `investigation/captures/official-<tabid>.har` (or `pro-<tabid>.har`).
6. Before closing DevTools, click the first request (the page document) → **Headers**. Copy the **Response Headers**, especially `content-security-policy` and `referrer-policy`, into `notes.md`.

The HAR holds the tab data and the player's JavaScript bundles. From these Claude can find where the tempo map comes from and how the player keeps time.

## Step 2: Save the live page, once per test tab

After playing for a few seconds: **Ctrl+S** → "Webpage, Complete" → `investigation/captures/official-<tabid>.html`. This saves the rendered DOM, including the player markup.

## Step 3: Console snippets

Open **Console** on the tab page (top frame; the context dropdown says "top") and paste each snippet. To save the output, right-click in the console → **Save as…** → `investigation/captures/<official|pro>-console.log`. One log file per tab is fine; run the snippets in order.

### A. Page data store map

Prints the structure of UG's embedded page data. It shows values only for keys about timing and structure.

```js
// A: UG page store map: paths and types; values only for timing/structure keys
(() => {
  const el = document.querySelector('.js-store');
  if (!el) return console.log('A: no .js-store element on this page');
  let data;
  try { data = JSON.parse(el.getAttribute('data-content')); }
  catch (e) { return console.log('A: could not parse data-content', e); }
  const show = /tempo|bpm|measure|bar|signature|beat|repeat|lyric|track|audio|backing|guitar_?pro|gp|file|url|duration|official|type|tab_?id|song_?id|version|revision/i;
  const out = [];
  const walk = (v, path, depth) => {
    if (depth > 7) return;
    if (Array.isArray(v)) {
      out.push(`${path}  [array x${v.length}]`);
      if (v.length) walk(v[0], `${path}[0]`, depth + 1);
    } else if (v && typeof v === 'object') {
      for (const [k, c] of Object.entries(v)) walk(c, `${path}.${k}`, depth + 1);
    } else {
      const key = path.split('.').pop();
      out.push(show.test(key) ? `${path}: ${typeof v} = ${String(v).slice(0, 150)}` : `${path}: ${typeof v}`);
    }
  };
  walk(data, 'store', 0);
  console.log(out.join('\n'));
})();
```

### B. Non-standard globals

Lists everything UG's scripts put on `window`.

```js
// B: non-standard globals on window
(() => {
  const f = document.createElement('iframe');
  f.style.display = 'none';
  document.documentElement.appendChild(f);
  const std = new Set(Object.getOwnPropertyNames(f.contentWindow));
  f.remove();
  const rows = Object.getOwnPropertyNames(window).filter(k => !std.has(k)).map(k => {
    let v; try { v = window[k]; } catch { v = undefined; }
    return {
      key: k, type: typeof v,
      ctor: (v && v.constructor && v.constructor.name) || '',
      keys: v && typeof v === 'object' ? Object.keys(v).slice(0, 12).join(',') : '',
    };
  });
  console.table(rows);
  console.log(JSON.stringify(rows, null, 1));
})();
```

### C. Media, rendering and resource inventory

**Run this while the tab is playing.**

```js
// C: media / rendering / resource inventory: run while the tab is PLAYING
(() => {
  const media = [...document.querySelectorAll('audio, video')].map(m => ({
    tag: m.tagName, src: String(m.currentSrc || m.src).slice(0, 150),
    paused: m.paused, rate: m.playbackRate, preservesPitch: m.preservesPitch, t: m.currentTime,
  }));
  const canvases = [...document.querySelectorAll('canvas')].map(c => ({ w: c.width, h: c.height, cls: String(c.className).slice(0, 80) }));
  const svgCount = document.querySelectorAll('svg').length;
  const iframes = [...document.querySelectorAll('iframe')].map(f => String(f.src).slice(0, 150));
  const resources = performance.getEntriesByType('resource')
    .map(r => `${r.initiatorType}\t${Math.round(r.transferSize / 1024)}KB\t${r.name.slice(0, 200)}`)
    .filter(s => /\.(mp3|m4a|aac|ogg|opus|wav|webm|mp4|gpx?|gp[345]|json|wasm|bin)(\?|$)|api|tab|backing|audio|sound|track|player|worker/i.test(s));
  console.log(JSON.stringify({ media, canvases, svgCount, iframes, resources }, null, 1));
})();
```

### D. What changes in the DOM during playback

Run it, then **press Play within 2 seconds**. It records for 8 seconds.

```js
// D: what changes in the DOM while the tab plays (8 s): start it, then press Play within 2 s
(() => {
  const label = el => {
    const parts = [];
    for (let e = el; e && e !== document.body && parts.length < 5; e = e.parentElement) {
      const cls = typeof e.className === 'string' ? e.className : (e.className && e.className.baseVal) || '';
      parts.unshift(e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (cls ? '.' + cls.trim().split(/\s+/).slice(0, 2).join('.') : ''));
    }
    return parts.join(' > ');
  };
  const stats = new Map();
  const mo = new MutationObserver(list => {
    for (const m of list) {
      const target = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      const key = `${m.type}${m.attributeName ? ':' + m.attributeName : ''} @ ${label(target)}`;
      const s = stats.get(key) || { count: 0, last: '' };
      s.count++;
      if (m.type === 'attributes') s.last = String(target.getAttribute(m.attributeName)).slice(0, 120);
      if (m.type === 'characterData') s.last = String(m.target.data).slice(0, 120);
      stats.set(key, s);
    }
  });
  mo.observe(document.body, { subtree: true, attributes: true, childList: true, characterData: true });
  console.log('D: recording DOM changes for 8 s. Press Play on the tab now.');
  setTimeout(() => {
    mo.disconnect();
    const rows = [...stats].sort((a, b) => b[1].count - a[1].count).slice(0, 40)
      .map(([change, s]) => ({ change, count: s.count, last: s.last }));
    console.table(rows);
    console.log(JSON.stringify(rows, null, 1));
  }, 8000);
})();
```

How to read it: about 60 changes per second means the cursor moves every animation frame (good: fine-grained). A count close to the number of beats played means the cursor jumps per beat. No cursor changes at all likely means the notation is drawn on a canvas.

### E. Framework internals of the player

In the **Elements** panel, select the element first: right-click the **Play button** → Inspect. Then run the snippet in the Console, where `$0` is the selected element. Run it a second time with the **tab notation or cursor** selected.

```js
// E: framework internals of the element selected in the Elements panel ($0)
(() => {
  const el = $0;
  if (!el) return console.log('E: select an element in the Elements panel first');
  const own = Object.keys(el).filter(k => /^__react|^__vue|^_vnode|^__svelte|^__ng|^\$/.test(k));
  console.log('E: framework keys on element:', own, 'vue2:', !!el.__vue__, 'vue3:', !!el.__vueParentComponent);
  const fiberKey = own.find(k => k.startsWith('__reactFiber'));
  if (!fiberKey) return;
  const hits = [];
  for (let f = el[fiberKey], depth = 0; f && depth < 80; f = f.return, depth++) {
    const props = f.memoizedProps && typeof f.memoizedProps === 'object' ? Object.keys(f.memoizedProps) : [];
    const name = typeof f.type === 'string' ? f.type : (f.type && (f.type.displayName || f.type.name)) || '?';
    if (props.some(p => /play|tempo|speed|bar|measure|position|cursor|player|song|tab|track|time/i.test(p)))
      hits.push({ depth, name, props: props.join(', ').slice(0, 250) });
  }
  console.table(hits);
  console.log(JSON.stringify(hits, null, 1));
})();
```

## Step 4: Screenshots

Save them to `investigation/captures/` (PNG). For each test tab:

| # | What | How |
|---|---|---|
| S1 | Player toolbar with the **speed menu open** | So the speed steps and range are visible |
| S2 | **WebAudio** panel while playing | DevTools ⋮ → More tools → WebAudio. Shows whether UG uses Web Audio and the context's state |
| S3 | **chrome://media-internals** → Players, while playing | Shows any `<audio>`/`<video>` players, including ones not in the DOM, with their URLs |
| S4 | **Elements** panel with the cursor selected | Right-click the moving cursor or highlighted note → Inspect. Skip if it's a canvas |
| S5 | The whole page while playing | Context for the layout and where the floating windows could go |

## Step 5: Questionnaire

Answer in `notes.md`. Short answers are fine.

1. **Speed:** which values or steps are offered? Does a change apply immediately while playing?
2. **Count-in:** is there one? How many beats? Can it be turned off?
3. **Loop:** how do you set it? Does the cursor jump back instantly?
4. **Seek:** can you click a bar or note to move the cursor? While playing?
5. **Keyboard shortcuts** you know of (e.g. Space = play/pause?).
6. **Audio:** backing track, synth, or both? Can each be muted? Is there a volume slider?
7. **Lyrics:** does either tab show lyrics under the notation?
8. **Navigation:** when you click from one tab to another inside UG, does the whole page reload? (In the Network panel with the "Doc" filter, a new document request means a full reload.)
9. **Tracks:** does switching instrument or track change what the cursor follows?
10. Anything else odd: pop-ups, paywall prompts, autoplay behaviour.

## Step 6: YouTube checks

1. **Embed availability.** For 5 songs you want to use, open the YouTube video → **Share**. Is there an **Embed** option? If not, the owner has most likely disabled embedding, and that song will need the separate-tab fallback. Record the results in `notes.md`. This answers open question O1.
2. **Rate test.** With headphones, on a normal `youtube.com/watch` page of one of the songs, start playback and run the snippet below in the Console. It plays 10 s with the rate wobbling ±3%, then 10 s at 1.037. It then prints whether pitch preservation is on, the measured rate, and whether YouTube changed the rate behind our back. Write down what the wobble **sounds** like: clean, slightly phasey, or glitchy.

```js
// G: youtube.com/watch rate test: 10 s of ±3% wobble, then 10 s at 1.037, then back to 1.0
(() => {
  const v = document.querySelector('video');
  if (!v) return console.log('G: no video element');
  const ours = new Set(), foreign = [];
  const setRate = r => { ours.add(r); v.playbackRate = r; };
  v.addEventListener('ratechange', () => { if (!ours.has(v.playbackRate)) foreign.push(v.playbackRate); });
  let n = 0;
  const id = setInterval(() => {
    setRate(1 + 0.03 * Math.sin(n++ / 5));
    if (n > 100) {
      clearInterval(id);
      setRate(1.037);
      const v0 = v.currentTime, w0 = performance.now();
      setTimeout(() => {
        const measured = (v.currentTime - v0) / ((performance.now() - w0) / 1000);
        console.log(`G: preservesPitch=${v.preservesPitch}; set 1.037, measured ${measured.toFixed(4)}; rate changes not made by us: ${JSON.stringify(foreign)}`);
        setRate(1);
      }, 10000);
    }
  }, 100);
})();
```

## Step 7 (optional): Songsterr reference

Open a Songsterr song that has YouTube video sync. Network panel with **Preserve log** on → turn on the video → play, change the speed, seek → **Export HAR (sanitized)** → `investigation/captures/songsterr.har`. This shows their sync-point data format and how they handle speed.

## What to hand back

When the files are in place, tell Claude "captures are in". The folder should contain:

- [ ] `notes.md`: the two URLs, the action timeline, response headers, questionnaire answers, YouTube results
- [ ] `official-<id>.har` and `pro-<id>.har`
- [ ] `official-<id>.html` and `pro-<id>.html`
- [ ] `official-console.log` and `pro-console.log` (snippets A–E)
- [ ] Screenshots S1–S5 for each tab
- [ ] Optional: `songsterr.har`

---

# Part 2: Findings log (Claude fills this in)

Every answer must cite its evidence: file plus JSON path, request URL, or bundle and function name. Facts not listed here are **unknown**, so ask for a capture instead of guessing.

| # | Question | Status | Answer | Evidence |
|---|---|---|---|---|
| Q1 | Where does the tab data come from (URL, format: JSON / Guitar Pro / other)? | **answered** | Two sources. (a) `GET https://api-web.ultimate-guitar.com/v1/tab/pro/meta?id=<tabId>` returns JSON: `name`, `artist`, `tempo` (one number), `meta{tuning, capo, duration}` (duration in ms), `strummingPatterns[{part, denuminator, bpm, is_triplet, measures}]`, `lyrics` (markup string, see Q3), `tracks[{name, midiindex, volume, stringsnum, offset, strings, measures}]` (`measures` is empty), `tab_reader_json_meta.revision_id`. Official tabs use this "pro" endpoint too. (b) The notation itself: `tabs.ultimate-guitar.com/download/public/<token>`, binary with magic `XTZ\0` (~70 KB), proprietary. It is fed straight to the WASM engine (`api.load` → `ccall("Load")`). **We don't parse XTZ.** Also `/v1/tab/settings/settings?tab_id=`. | probe v1 report, tab 4609304 (2026-12-06): `network` entries with bodies; bundle `8811.95cf1ce8…js` (`getProTabMetaData`, `load`) |
| Q2 | Where are the tempo map, time signatures, bar count and repeats/jumps (fields)? | **answered** (repeats: verify in Phase 2) | Not in any JSON; the engine knows them. **Bar scan works:** `rewind()` then `movePlaybackPositionToNextMeasure()` → each step fires `onPlaybackPositionChanged` within ~16 ms (async, next frame) at the bar start: `sec` 78.261, 80.348, 82.435, 84.522 (exactly 2.08696 s = 4/4 at 115.0 bpm, the meta's `strummingPatterns[].bpm`). Bars aren't uniform across the song (drawn bar 27 starts at 76.70 s = 36.75 standard bars), so a tempo/metre change exists and the scan is needed. **Caveats:** (1) with UG's loop on, `rewind` goes to the loop start and "next bar" stops at the loop end, so scan only with the loop off; (2) `measureIndex` is a *drawing* index that depends on the selected part: at the same `sec` 62.348 it was 30 in one part and 19/20 in others (multi-bar rests collapse). **Key everything on `sec`, never on `measureIndex`.** Open: whether the scan follows repeats in performed order (needs a tab with repeats). | probe v2 report, tab 4609304 (2026-12-06T02:26): `xtz.barScan`, `xtz.positions`, `SelectPart` calls |
| Q3 | Are lyrics in the tab data, and are they aligned to beats? | **answered** (data) | Yes: meta `lyrics` is a markup string with chords `[ch app=…]` and **timed syllables** `[syllable data-measure-index="22" data-beat-index="0" data-time="45892"]`. On the captured tab: 742 syllables, `data-time` 45 892 … 315 901 (ms; the song's `meta.duration` is 316 032 ms), both time and measure-index (22…153) monotonic. So lyric lines can be timed directly in tab time without our own alignment. Open: is `data-time` always at 100% speed (expected), and does measure-index count performed bars (this tab can't tell: it is monotonic)? **Used in Phase 5a** (2026-12-06): the bridge copies `lyrics` from UG's own fetch of the meta; `tab_view.lyrics_lines` in the page store was empty on this tab, so the fetch is the source. Parsed: 96 lines, 742 syllables, all timed. With repeats, `data-time` might not follow the performed order: untested. | probe v1 report, tab 4609304 (2026-12-06): body of `/v1/tab/pro/meta` |
| Q4 | Rendering: SVG/DOM or canvas? What is the cursor? | **answered** | WebGL **canvas `#xtz_canvas`** drawn by UG's WASM engine "xtz" (`/static/public/ug/player/native/4.2.5-notation.stable.45189737202/wasm/xtzmain.wasm`). **There is no DOM cursor** (risk R1 happened); the cursor is inside the canvas. DOM readouts exist but are coarse and use hashed class names: time `div.LCqla > span` ("0:19", 1 s steps), progress `div.B0A2d` (translateX) / `div.UBnaK` (left %), speed `div.krJf8` ("92%"). | probe v1 report, tab 4609304 (2026-12-06): `dom.inventory`, `dom.mutations`; bundle `8811.95cf1ce8…js` (`l="xtz_canvas"`) |
| Q5 | What drives playback timing (Web Audio, `<audio>`, timers, worker)? | **answered** | The WASM engine renders audio through an **AudioWorklet** (`xtz_audio_worklet_processor`) fed by a Worker (`xtz_audio_worklet_worker.js`, Emscripten `XtzAudio`) over a ring buffer, in one AudioContext (48 kHz). Play = engine `Play` + `AudioContext.resume()`; pause = `suspend()`, so `ctx.currentTime` freezes while paused. No `<audio>` element. | probe v1 report, tab 4609304 (2026-12-06): `audio.events` (resume/suspend), `workersAndWasm`; bundle `8811.95cf1ce8…js` (`XtzAudioWorkletNode`, `play()` → `onDrivereResume`) |
| Q6 | Best readable position signal, and its resolution | **answered** | **`api.requestPlaybackSecond()` polled from the MAIN world.** The answer `onPlaybackSecondResponse(sec)` arrives *synchronously inside the call* (1613/1613), so a read costs nothing and has no latency. `sec` is **tab time** (seconds at 100% speed): against the AudioContext clock it advanced at 0.9202× at speed 0.92 and 0.6998–0.6999× at speed 0.70. Raw steps are irregular (0–65 ms; audio-render granularity), with a max residual of 10–35 ms around a straight line, so we fit a line over the last ~1 s of samples (as in `core/samples.ts`); effective resolution well under 50 ms. Other signals: `onPlaybackPositionChanged` fires per note (~0.26 s apart here; `arg1` = cursor x in canvas px, `staffNumber` = line on the page); they agree with the polled clock at the same wall time (median +8 ms, max +32 ms, n = 144), so both read the same engine position; `onPlayHeadPositionSet(1, sec)` fires when the user clicks a bar and at each loop jump; `onPlaybackStatusChanged(0)` = playing, `(1)` = paused, `(2)` = stopped/ready. **Engine glitch seen once:** after 22 speed changes while paused, the next Play resumed 18 s ahead (32.87 instead of 15.12) and ran at 0.13× the audio clock for 15 s until a bar was clicked; after that 0.700× was exact. So the adapter must **measure** the tab rate from samples (never trust the nominal speed) and treat any discontinuity as a seek. | probe v2 report, tab 4609304 (2026-12-06T02:26): `xtz.seconds`, `xtz.positions`, `xtz.events` |
| Q7 | Control: play, pause, seek, speed, mute (methods or UI) | **answered** (UI-sync: verify in Phase 2) | Engine wrapper methods (each → `_wasmCallSafe(name, …)` → `Module.ccall`): `play(countdown)`, `pause()`, `stop()`, `rewind()`, `setPlayPositionByTime(sec)`, `setPlaybackSpeed(x)`, `setGeneralVolume(v)`, loop and bar-step methods. UG's own buttons produce exactly these calls (`Play [0]`, `Pause`, `SetPlaybackSpeed`, `SelectPart`). Calling them from our MAIN-world code works: the bar scan's `rewind`, `movePlaybackPositionToNextMeasure` and `setPlayPositionByTime(77.098)` all moved the engine, and the restore landed on 77.098 exactly. Not yet checked: whether UG's React UI (play button, time display) stays in step when we call the api directly, and mute. UI buttons are react-aria with generated ids (don't target them). | probe v2 report, tab 4609304 (2026-12-06T02:26): `xtz.callCounts`, `xtz.barScan`; bundle `8811…js` module 83994 |
| Q8 | Speed range and steps; is it continuous in the clock? | **answered** | `SetPlaybackSpeed(x)` with **x a fraction** (0.92 = 92%). UG's control steps by 0.01 (stepping 92% → 70% made 22 calls, 0.91 … 0.70). The user's last speed is restored on load (`SetPlaybackSpeed [0.92]` right after `onScoreLoaded`). The clock is continuous at the new speed (rate = speed exactly, see Q6), apart from the glitch noted in Q6. Min/max not explored. | probe v2 report, tab 4609304 (2026-12-06T02:26): `call.SetPlaybackSpeed` events, engine log "MusicSheet::SetPlaybackSpeed speed: 0.700000" |
| Q9 | Count-in behaviour | answered (unused) | UG called `Play [0]` every time (countdown off); the engine logs `SetCountdownEnabled`. The user doesn't use a count-in, so the adapter just ignores `onCountdownTick` (and treats the countdown as part of "not playing yet"). | probe v2 report, tab 4609304 (2026-12-06T02:26): `call.Play` args |
| Q10 | Loop behaviour | **answered** | Loop on/off → `onLoopEnabledChanged(1/0)`. Each loop jump → `onPlayHeadPositionSet(1, loopStartSec)` (76.7075 twice, ~14.2 s apart at 0.70×) and `sec` jumps back. The loop region is set by dragging on the canvas (engine-internal; no `SetLoopRegion` call was made). For us a loop jump is just a seek (tab-master: seek the video). The loop also confines the bar scan (Q2). | probe v2 report, tab 4609304 (2026-12-06T02:26): `cb.onLoopEnabledChanged`, `cb.onPlayHeadPositionSet` |
| Q11 | UG's CSP `frame-src` and `Referrer-Policy` (embed feasibility) | **answered** | Not needed as header values: the Phase 1 test proved a YouTube embed inserted into UG's DOM loads and connects (no CSP block, no Error 153). | Q15 |
| Q12 | Front-end framework and bundle fingerprint (for change detection) | **answered** | React (react-aria ids, emotion `jsx`) + Redux, webpack 5, chunk global `webpackChunkug_react_i18n_es6`, bundles under `/static/public/build/ug_react_i18n_es6/202612/`. Engine version in the WASM path: `4.2.5-notation.stable.45189737202`. Fingerprints for self-tests: the chunk global, the XTZ service marker text, the presence of the api methods and Module callbacks we use. Source maps are not public (404). | probe v1 report, tab 4609304 (2026-12-06): `dom.inventory.scripts`; bundles |
| Q13 | URL patterns, tab id extraction, SPA navigation | partly | `https://tabs.ultimate-guitar.com/tab/<artist>/<slug>-official-<id>`; tab id = the trailing digits, also `UGAPP.store.page.data.tab.id`. Page data moved from `.js-store` to `window.UGAPP.store`. No history navigation happened in the v1 session; switching tabs without a reload is still untested. | probe v1 report, tab 4609304 (2026-12-06): `url`, `navigations` (0), globals search |
| Q14 | Official vs Pro differences that matter to the adapter | partly | Official tabs use the "pro" meta endpoint and the same xtz engine, so one adapter should cover both. A Guitar Pro (non-official) tab is not captured yet (optional). | probe v1 report, tab 4609304 (2026-12-06) |
| Q15 | YouTube: embed availability for your songs; rate test result | **answered** | **Transport A works on UG:** the embed connected (no CSP block, no Error 153). `preservesPitch` is true; samples arrive at 20/s; cross-frame sample age is 0.3 ms (the frames' clocks agree). Measured rate: 1.0000 over 60 s at 1.000, and **1.0370 over 58 s at 1.037** (−0.002% both times). YouTube overrides: 0. The user reports pitch is fine at 0.9 and 1.1 and the ±3% wobble sounds clean. Tap intervals scatter about ±13 ms per tap. The "lyrics" the user saw in the player were YouTube's own captions (we built no lyrics yet). Taps are captured in both frames: "(page)" when the UG page or the floating window has focus, "(video)" after clicking inside the video. **Embed availability:** every official music video the user tried played in the floating window, so the separate-tab transport is deferred. | User's Rate lab screenshots, 2026-12-05 (Phase 1 build) |
| Q16 | UG's own YouTube sync: what is it, and can we import its sync points? | open (not blocking) | UG Pro has a built-in synced video for some tabs: `tab_view.tabVideoSync = {youTubeVideoId, videoSyncId, videoPointsUrl, reserveVideos}`; the points file is `{videoSync: [ms, …]}`, and the engine follows the video via `EnableYouTubePlayback(enable, timeData)`. On the captured tab `tabVideoSync` and `videoPlaybackSync` are both **null** and UG calls `EnableYouTubePlayback(0, "")` at load. If a tab with UG's video turns up, its points could seed our sync map. | probe v2 report, tab 4609304 (2026-12-06T02:26): `xtz.store`; bundle `8811…js` (`loadSyncPoints`) |
| Q17 | What did the Phase 2 test show about scans, speed control and hook timing? | **answered** | (1) `movePlaybackPositionToNextBit` steps **note by note**, not beat by beat: in a 6/4 bar of 2.4 s it stopped at 0, .4, .8, 1.0, 1.2, 1.6, 1.8, 2.0, 2.2 s. So there is no beat scan; beats come from the bar lengths. (2) `movePlaybackPositionToNextMeasure` **skips bars with no notes**: from the start it jumped straight to bar 9 (12.8 s) over a 7-bar rest block plus an empty bar 8 (UG loads scores with `multiMeasureRestMode: 1`, seen in the `Load` call). Another 2-bar gap (172.0–175.2 s) was split the same way. (3) `rewind()` fires **no** position event, so the scan reads the clock after it to get the song start. (4) `api.setPlaybackSpeed(x)` changes the audio speed, but **UG's own speed display doesn't follow**. Play, pause and `setPlayPositionByTime` (±5 s) worked. (5) With the bridge looking for the player once a second while no `canvas#xtz_canvas` existed, `onScoreLoaded` was **missed even on a fresh load**; checking every 50 ms catches it (confirmed on both tabs). (7) `onScoreLoaded` JSON keys: title, subtitle, name, composer, poet, lyrics, score, `startTempoBpm` (150 and 115, matching the printed ♩), key, `duration` (seconds: 224, 316), `nmeasures` (UG's bar count: 126 = our timeline after rest splitting), npages, nstaves, ntracks, hasLyrics, noteSize…, `haveAnacrusis` (pickup bar, false on both), `marks` (sections: name, time in s, `startIndex`/`endIndex` bar range), chords (name, time), initialTrack, parts. (8) Which bars the bar step skips varies: once 0→12.8 s (bars 1–8), once 0→11.2 s (bars 1–7) on the same tab; splitting by bar length handles both. (9) Loops didn't confuse the bar display. **Repeats still untested:** neither tab has repeat signs. (6) Tab 5162992 shows ♩ = 150, 4/4 at bar 1; scanned bars are 1.6 s (4/4) and 2.4 s (6/4), consistent with that. | Phase 2 diagnostics and screenshots, tabs 5162992 and 4609304 (2026-12-06) |

## Adapter design decision

**Decided (2026-12-05), from the probe v1 + v2 reports and the bundle analysis.** UG offers no usable DOM cursor, but its engine is reachable, so the adapter talks to the engine. It does not scrape the canvas.

- **Locate** (MAIN world, `src/adapters/ug/main/xtz-locate.ts`): wait for `canvas#xtz_canvas`, borrow webpack's `require` through the chunk array, find the XTZ service by its marker text. Proven on UG: found on the first attempt. Self-test: found within 10 s of the canvas appearing, and every api method and Module callback we use exists. Failures go to the diagnostics overlay with their reason, never silently.
- **Clock**: poll `requestPlaybackSecond()` at ~30 Hz in the MAIN world (synchronous answer); stamp each sample with the wall clock where it is taken; post the samples to the isolated world. There a line fitted over the last ~1 s gives position and **measured** rate (never the nominal speed; see the Q6 glitch). Jumps (`onPlayHeadPositionSet`, loop, any discontinuity > threshold) reset the fit and count as seeks. Play state from `onPlaybackStatusChanged`.
- **Timeline (bars)**: bar-start times in tab seconds from the bar scan (loop off; restore the position afterwards), cached per tab revision. If the scan doesn't follow repeats, fall back to recording bar starts from the position stream while playing. Everything is keyed on `sec`, never on `measureIndex` (Q2).
- **Speed**: read from `SetPlaybackSpeed` calls (and the measured rate); the video's feed-forward rate = speed × stretch.
- **Lyrics**: the meta `lyrics` syllables (Q3), already timed in tab ms; lines shown with the lead time (FR-L4).
- **Control** (needed for auto-mute and for Phase 7): api methods (`setGeneralVolume`, `play`, `pause`, `setPlayPositionByTime`). Whether UG's UI stays in step is a Phase 2 checklist item; if it doesn't, we keep to reading and let the user drive UG.
- **Fallback**: the DOM time readout (1 s steps) only to show a coarse position plus a clear "engine not found" error. Not precise enough for sync.
- **Bonus**: if `tabVideoSync` exists (Q16), offer UG's video and sync points as a starting sync map.
