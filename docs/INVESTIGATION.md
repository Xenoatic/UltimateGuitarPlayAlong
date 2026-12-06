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

## Step 0: Pick two test tabs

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
| Q1 | Where does the tab data come from (URL, format: JSON / Guitar Pro / other)? | open | | |
| Q2 | Where are the tempo map, time signatures, bar count and repeats/jumps (fields)? | open | | |
| Q3 | Are lyrics in the tab data, and are they aligned to beats? | open | | |
| Q4 | Rendering: SVG/DOM or canvas? What is the cursor? | open | | |
| Q5 | What drives playback timing (Web Audio, `<audio>`, timers, worker)? | open | | |
| Q6 | Best readable position signal, and its resolution | open | | |
| Q7 | Control: play, pause, seek, speed, mute (methods or UI) | open | | |
| Q8 | Speed range and steps; is it continuous in the clock? | open | | |
| Q9 | Count-in behaviour | open | | |
| Q10 | Loop behaviour | open | | |
| Q11 | UG's CSP `frame-src` and `Referrer-Policy` (embed feasibility) | open | | |
| Q12 | Front-end framework and bundle fingerprint (for change detection) | open | | |
| Q13 | URL patterns, tab id extraction, SPA navigation | open | | |
| Q14 | Official vs Pro differences that matter to the adapter | open | | |
| Q15 | YouTube: embed availability for your songs; rate test result | **answered** | **Transport A works on UG:** the embed connected (no CSP block, no Error 153). `preservesPitch` is true; samples arrive at 20/s; cross-frame sample age is 0.3 ms (the frames' clocks agree). Measured rate: 1.0000 over 60 s at 1.000, and **1.0370 over 58 s at 1.037** (−0.002% both times). YouTube overrides: 0. The user reports pitch is fine at 0.9 and 1.1 and the ±3% wobble sounds clean. Tap intervals scatter about ±13 ms per tap. The "lyrics" the user saw in the player were YouTube's own captions (we built no lyrics yet). Taps are captured in both frames: "(page)" when the UG page or the floating window has focus, "(video)" after clicking inside the video. **Embed availability:** every official music video the user tried played in the floating window, so the separate-tab transport is deferred. | User's Rate lab screenshots, 2026-12-05 (Phase 1 build) |

## Adapter design decision

To be written after Q1–Q14 are answered: which data, clock and control layers are used, their fallbacks, and the self-tests.
