// UG page content script (isolated world). Runs at document_start so the tap-key
// listeners are in place before UG's; the UI is built once the DOM exists.
// F1–F11 (2026-12-07): song settings, count-in, free run, bulk import, follow details in the Video window.
// Phase 5c: one Sync window (scan, record, punch-in, edit) and map files bundled from maps/.
// Phase 5a: the lyrics window (the UG tab's own lyrics).
// 2026-12-17: the player panel (right edge) replaces the launcher and the Audio window.
// Phase 4: the video follows UG's player (playback, audio setup profiles).
// Phase 3: the sync window (record taps, clean up, save, preview) and the sync editor.
// Phase 2: the UG adapter and its diagnostics window. Phase 1: floating video window and
// rate lab. Phase 0: the UG probe panel.

import { AudioCapture } from './audio-capture';
import { AutoMapper } from './auto-map';
import { UgPageAdapter } from '../../adapters/ug/adapter';
import { Diagnostics } from './diagnostics';
import { MapFolder, saveMaps } from './map-folder';
import { describeImport, exportAllMaps, importMapFiles } from './map-import';
import { PlaybackHud } from './playback-hud';
import { LyricsWindow } from './lyrics-window';
import { MapStore } from './map-store';
import { Playback } from './playback';
import { PlayerPanel } from './player-panel';
import { ProbePanel } from './probe-panel';
import { Profiles } from './profiles';
import { RateLab } from './rate-lab';
import { SyncRecorder } from './sync-recorder';
import { SyncSession } from './sync-session';
import { SyncWindow } from './sync-window';
import { TapCapture } from './tap-capture';
import { button, h } from './ui/dom';
import { CSS } from './ui/styles';
import { VideoClient } from './video-client';
import { VideoState } from './video-state';
import { VideoWindow } from './video-window';

const tapCapture = new TapCapture();
const adapter = new UgPageAdapter();
adapter.start();

async function mountUi(): Promise<void> {
  const host = document.createElement('ugpa-root');
  const shadow = host.attachShadow({ mode: 'open' });
  const root = h('div', { className: 'root' });
  shadow.append(h('style', { textContent: CSS }), root);
  // Typing in our boxes must not reach UG's keyboard shortcuts (digits moved UG's cursor). Our own
  // handlers sit inside the shadow root and still get the keys; only the page beyond the host doesn't.
  for (const type of ['keydown', 'keypress', 'keyup'] as const) {
    host.addEventListener(type, (e) => {
      const t = e.composedPath()[0];
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t instanceof HTMLElement && t.isContentEditable)) e.stopPropagation();
    });
  }
  // Attach to <html>, not <body>, so UG re-rendering its body can't remove us.
  document.documentElement.append(host);

  const client = new VideoClient();
  const videoState = new VideoState(client);
  const store = new MapStore();
  const mapFolder = new MapFolder();
  const videoWindow = new VideoWindow(root, client, () => adapter.tabId, store);
  const diagnostics = new Diagnostics(root, adapter);
  const session = new SyncSession(adapter, videoWindow, store);
  const profiles = new Profiles();
  const recorder = new SyncRecorder(adapter, client, videoState, session, tapCapture);
  const audioCapture = new AudioCapture(client, videoState);
  const playback = new Playback(adapter, session, client, videoState, profiles, () =>
    recorder.isRecording
      ? 'Recording a sync: the video is yours until you stop.'
      : audioCapture.busy
        ? 'Recording the video’s sound (Auto-map).'
      : recorder.mismatch()
        ? 'This sync was saved in the wrong tap mode (see the Sync window: one click fixes it).'
        : null);
  // The song's lyrics timing (saved in its map).
  const lyricsWindow = new LyricsWindow(root, adapter, client, () => session.map?.song.lyricsMs ?? 0);

  // The Video window shows how the video follows UG, and holds map import/export (F9, F11).
  const hud = new PlaybackHud(playback, adapter);
  const importFiles = h('input', { type: 'file', accept: '.json,application/json', multiple: true, hidden: true });
  const mapsNote = h('div', { className: 'hint' });
  importFiles.addEventListener('change', () => {
    const files = [...(importFiles.files ?? [])];
    importFiles.value = '';
    if (!files.length) return;
    void (async () => {
      mapsNote.textContent = describeImport(await importMapFiles(files, store));
      await session.load(true);
      await videoWindow.refreshSynced();
    })();
  });
  videoWindow.setSummary(hud.summary);
  videoWindow.addDetails(
    h('div', { className: 'row' },
      ...(mapFolder.supported
        ? [button('Scan maps folder', () => void (async () => {
            try {
              const { folder, files } = await mapFolder.readAll();
              if (!files.length) {
                mapsNote.textContent = `No .json files in ${folder}/.`;
                return;
              }
              mapsNote.textContent = `${folder}/: ${describeImport(await importMapFiles(files, store))}`;
              await session.load(true);
              await videoWindow.refreshSynced();
            } catch (err) {
              mapsNote.textContent = err instanceof DOMException && err.name === 'AbortError' ? 'No folder picked.' : `Couldn't scan: ${err instanceof Error ? err.message : String(err)}`;
            }
          })(), "Read every map file in your maps folder (and its subfolders) and add the new or changed ones. You pick the folder the first time (the same one Save to maps/ uses).")]
        : []),
      button('Import maps…', () => importFiles.click(), 'Add sync maps someone shared: pick one or many .json files (map files, or an Export all file). No rebuild needed.'),
      ...(mapFolder.supported
        ? [
            button('Save new to maps/', () => void saveMaps(mapFolder, store, 'new', null).then((t) => (mapsNote.textContent = t)), "Write every map that has no file in the repo's maps/ folder yet (the ones already there are left as they are)"),
            button('Save all, overwrite', () => void saveMaps(mapFolder, store, 'all', null).then((t) => (mapsNote.textContent = t)), "Write every map into the repo's maps/ folder, overwriting the files already there"),
          ]
        : []),
      button('Export all', () => void exportAllMaps(store, root).then((text) => (mapsNote.textContent = text)), 'Download every map (the bundled ones and yours) as one file to share'),
      importFiles),
    mapsNote,
    hud.details,
  );
  session.onChange(() => void videoWindow.refreshSynced());
  const syncWindow = new SyncWindow(root, {
    adapter,
    session,
    recorder,
    video: videoState,
    client,
    profiles,
    showVideo: () => videoWindow.win.show(),
    showDiagnostics: () => diagnostics.win.show(),
    openVideo: (videoId) => videoWindow.open(videoId),
    mapFolder,
    audioCapture,
    autoMapper: new AutoMapper(adapter, session, recorder, audioCapture),
  });
  const rateLab = new RateLab(root, client, tapCapture);
  const probePanel = new ProbePanel(root);

  adapter.onChange((change) => {
    if (change === 'tab') void videoWindow.prefill();
  });

  // The player panel (right edge): everything you change while playing along (2026-12-17).
  const devButtons = [
    button('Rate lab', () => rateLab.win.toggle(), 'Show or hide the rate lab'),
    button('UG probe', () => probePanel.win.toggle(), "Record how UG's player works (investigation tool)"),
  ];
  const panel = new PlayerPanel(root, {
    adapter,
    session,
    playback,
    profiles,
    client,
    video: videoWindow.win,
    lyrics: lyricsWindow.win,
    sync: syncWindow.win,
    diagnostics: diagnostics.win,
    allWindows: [videoWindow.win, syncWindow.win, lyricsWindow.win, diagnostics.win, rateLab.win, probePanel.win],
    devButtons,
  });
  await profiles.load();
  await Promise.all([playback.init(), panel.init(), lyricsWindow.init(), videoWindow.init(), diagnostics.init(), syncWindow.init(), rateLab.init(), probePanel.init()]);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void mountUi(), { once: true });
} else {
  void mountUi();
}
