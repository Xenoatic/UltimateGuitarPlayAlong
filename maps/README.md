# Sync maps

Each `.json` file here is one sync map: one UG tab with one YouTube video. `npm run build` bundles
them all into the extension (`dist/maps/bundle.json`), so they are there on any machine that loads
the extension. A bad file fails the build and names the file.

- **Add or update maps, one click:** in the Sync window, press **Save to maps/ ▾** (next to "Map"
  at the top) and pick: **This map** (overwrites its file), **New maps only** (skips maps that
  already have a file) or **All maps, overwrite**. The first time, pick this folder (**Choose
  folder…** changes it). A map keeps its existing file whatever its name. The Video window's
  Details has **Save new to maps/** and **Save all, overwrite** too. Then commit and rebuild.
- **Add a map by hand:** **Export** downloads the file instead; move it here.
- **Update a map:** edit it in the Sync window (your edits are kept in the browser on top of the
  file), Export, replace the old file here, commit, build, ↻.
- **Remove a map:** delete its file, commit, build, ↻.

**Without a build** (for anyone you share the extension with): put the map files in this folder,
then in the Video window open **Details ▸** and press **Scan maps folder**. The first time, pick
this folder; after that one click reads every map file in it (subfolders too) and adds the new or
changed ones. **Import maps…** does the same for files you pick by hand (or an **Export all**
file). They are saved in that browser. When a later build ships the same map here,
the bundled file takes over.

File names are `artist-song-<UG tab id>-<video id>.json`. The name is only for people: the
extension goes by the ids inside. Subfolders are fine.

A map file holds the UG tab id and URL, the YouTube video id, your tap times, the tap-latency
number, and the song settings (speed, delay, lyrics timing, no-map start). No tab content and no account data.
