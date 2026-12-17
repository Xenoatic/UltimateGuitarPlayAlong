# UG Play-Along

A Chrome extension for playing guitar along with the real recording of a song. It syncs a YouTube video to an Ultimate Guitar **Official** tab: you press Play in UG's tab player, and the video plays along in time with the tab cursor, following UG's speed changes, loops and bar jumps. A lyrics window shows the tab's lyrics karaoke-style.

It's a personal hobby project. It isn't affiliated with Ultimate Guitar or YouTube and isn't in the Chrome Web Store.

## What you need

- **Google Chrome** (desktop, a recent version).
- **An Ultimate Guitar Pro account.** It works with UG's **Official** tabs, the ones with the interactive tab player.
- A YouTube video of the song. Official music videos usually work, but a few can't be embedded.

## Install

Chrome only loads extensions from outside the Web Store in **Developer mode**. Pick one of these two ways.

### A. Download it ready-made (no tools needed)

1. On this repository's GitHub page, click **Code → Download ZIP**.
2. Unzip it somewhere you'll keep it. Chrome loads the extension from that folder every time, so don't delete it.
3. In Chrome, open `chrome://extensions` and turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the **`dist`** folder inside the unzipped folder (the one containing `manifest.json`).

### B. Build it from this repository

This needs [Node.js](https://nodejs.org/) (any recent LTS version).

```sh
git clone https://github.com/Xenoatic/UltimateGuitarPlayAlong.git
cd UltimateGuitarPlayAlong
npm install
npm run build
```

This rebuilds the `dist` folder. Then follow steps 3–4 above.

### Updating

Download the ZIP again and replace the folder (or `git pull`, and `npm run build` if you changed the code). Then click **↻** on UG Play-Along in `chrome://extensions` and reload the Ultimate Guitar tab.

## First song

1. Open an Official tab on Ultimate Guitar. Buttons appear on the right edge of the page: **Hide windows**, **Play-Along** and **Stop video**.
2. Click **Play-Along** to open the panel.
3. **Pick a video:** in the panel, click **Show** next to Video. In the video window, open **Details**, paste a YouTube link and click **Load**. The extension remembers the video for this tab.
4. Press **Play in UG's tab player.** The video plays along and UG's own sound is muted. Pause, loop, change UG's speed or jump to another bar, and the video follows.

To play along properly, a song needs a **sync map**, which says where each bar of the tab is in the video. Some songs already have one built in (see the `maps/` folder). For the rest, see *Making a sync map* below. Without a map, the video plays from the start of the tab and drifts.

## The player panel

Everything you change while playing along is in the **Play-Along** panel:

- **Video On/Off:** off stops the video, and UG works on its own as normal, with its own sound. Good for working on a section. The **Stop video** button on the right edge does the same.
- **Lyrics Show/Hide:** the tab's lyrics, a moment ahead of the singing.
- **Audio setup and timing:** make one setup per way you listen, for example *Speakers*, *Headphones* or *ASIO interface*. Each one keeps its own timing:
  - If the video sounds **behind** UG's cursor, press **10▶** / **50▶**.
  - If it sounds **ahead**, press **◀10** / **◀50**.

  Switch setups when you switch output. The timing is the only thing that changes, and it applies to every song.
- **More options:** muting UG, playing videos with no sync map, and managing setups.
- **Troubleshooting:** export a timing trace if playback feels off, and the UG connection details.

**Hide windows** on the right edge hides every Play-Along window. Click it again to bring them back.

## Making a sync map

Open the panel and click **Make or fix sync maps…** to open the Sync window.

- **✨ Auto-map** listens to the video once (at 2× speed by default, muted) and lines the tab's bars up with the music. Afterwards, use **Problem ▶** to step through the spots it wasn't sure about, such as right after a break in the music.
- **● Record from bar** lets you tap along on the beat instead, or redo just a section.
- **Fixing:**
  - **From this bar on ◀50 ◀10 10▶ 50▶** moves everything from the bar that's playing. Use it while the song plays when it drifts from a certain point.
  - **◀ beat / beat ▶** moves the bar lines from the selected bar on by one beat.
  - **+ bar before / + bar after** extends the map.
  - **More ▾ → Shift all** moves the whole song.
  - **Undo** undoes any of these.
- **Song settings ▾** holds the UG speed this recording needs (some recordings are a little faster than the tab), plus the lyrics timing. These are saved with the map.
- **Preview clicks** plays a click on every bar line over the video, so you can hear where it's off.

### Sharing maps

Maps are saved in your browser. To share them:

- **Export** (Sync window) downloads a song's map as a `.json` file, and **Export all** (video window → Details) downloads all of them in one file.
- Whoever gets the file uses **Import maps…** (video window → Details). No rebuild is needed.
- If you build from this repository, put map files in `maps/` and they're built in for everyone.

## Troubleshooting

- **The video doesn't play:** check that **Stop video** isn't on. While it's on, the button is amber and reads *Video off: turn on*.
- **The video is a little early or late on every song:** adjust the timing of your audio setup in the panel (◀ / ▶).
- **It drifts at one point in one song:** that song's map needs a fix. In the Sync window, use **From this bar on** while it plays.
- **Nothing appears on the page:** make sure it's an Official tab, and reload the page after installing or updating.
- **The video won't load (embedding disabled):** the video's owner doesn't allow it to be played on other sites. Pick another upload of the song.

## For developers

TypeScript, built with esbuild into one bundle per script. Tests use Vitest.

```sh
npm run build      # build into dist/ (committed: rebuild before every commit)
npm run watch      # rebuild on changes
npm test           # unit tests
npm run typecheck  # tsc
```

- [docs/PRODUCT.md](docs/PRODUCT.md): the spec, the sync math and the architecture.
- [docs/ROADMAP.md](docs/ROADMAP.md): phases and test checklists.
- [docs/INVESTIGATION.md](docs/INVESTIGATION.md): what's known about UG's player.

The sync logic lives in `src/core/` (no DOM, unit-tested). Everything that knows about Ultimate Guitar is in `src/adapters/ug/`.
