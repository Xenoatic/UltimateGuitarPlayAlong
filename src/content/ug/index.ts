// UG page content script (isolated world). Runs at document_start so the tap-key
// listeners are in place before UG's; the UI is built once the DOM exists.
// F1–F11 (2026-12-07): song settings, count-in, free run, bulk import, follow details in the Video window.
// Phase 5c: one Sync window (scan, record, punch-in, edit) and map files bundled from maps/.
// Phase 5a: the lyrics window (the UG tab's own lyrics).
// Phase 4: the video follows UG's player (playback + Play window, audio setup profiles).
// Phase 3: the sync window (record taps, clean up, save, preview) and the sync editor.
// Phase 2: the UG adapter and its diagnostics window. Phase 1: floating video window and
// rate lab. Phase 0: the UG probe panel.

import { AudioCapture } from './audio-capture';
import { AutoMapper } from './auto-map';
import { UgPageAdapter } from '../../adapters/ug/adapter';
import { Diagnostics, overallState } from './diagnostics';
import { MapFolder, saveMaps } from './map-folder';
import { describeImport, exportAllMaps, importMapFiles } from './map-import';
import { PlaybackHud } from './playback-hud';
import { LyricsWindow } from './lyrics-window';
import { MapStore } from './map-store';
import { PlayWindow } from './play-window';
import { Playback } from './playback';
import { ProbePanel } from './probe-panel';
import { Profiles } from './profiles';
import { RateLab } from './rate-lab';
import { SyncRecorder } from './sync-recorder';
import { SyncSession } from './sync-session';
import { SyncWindow } from './sync-window';
import { loadJson, saveJson } from '../../shared/storage';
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
  const playWindow = new PlayWindow(root, playback, profiles, session, adapter);
  // The song's lyrics timing, plus its delay (the singing moves with the recording).
  const lyricsWindow = new LyricsWindow(root, adapter, client, () => (session.map?.song.lyricsMs ?? 0) + (session.map?.offsets.avOffsetMs ?? 0));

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

  // The launcher's dot shows the adapter's worst layer at a glance (fails loudly, PRODUCT §7.3).
  const dot = h('span', { className: 'dot waiting', textContent: '●' });
  const diagButton = button('', () => diagnostics.win.toggle(), "The UG connection: details and tests (also in Sync → More → Diagnostics)");
  diagButton.append(dot, 'UG link');
  const updateDot = (): void => {
    dot.className = `dot ${overallState(adapter.layers())}`;
  };
  adapter.onChange((change) => {
    updateDot();
    if (change === 'tab') void videoWindow.prefill();
  });
  window.setInterval(updateDot, 1000);

  // Quick switch for the audio setup (FR-P5).
  const profileSwitch = h('select', { title: 'Which audio setup you are using now (headphones, speakers…): each has its own delays. Set them up in the Audio window.' });
  const renderProfiles = (): void => {
    profileSwitch.replaceChildren(...profiles.list.map((p, i) => h('option', { value: String(i), textContent: `Audio: ${p.name}` })));
    profileSwitch.value = String(profiles.activeIndex);
  };
  profiles.onChange(renderProfiles);
  profileSwitch.addEventListener('change', () => void profiles.setActive(Number(profileSwitch.value)));

  // Developer tools (rate lab, UG probe) stay out of the way unless switched on.
  const DEV_KEY = 'settings:devTools';
  const devButtons = [
    button('Rate lab', () => rateLab.win.toggle(), 'Show or hide the rate lab'),
    button('UG probe', () => probePanel.win.toggle(), "Record how UG's player works (investigation tool)"),
  ];
  let devOn = false;
  const setDev = (on: boolean): void => {
    devOn = on;
    for (const b of devButtons) b.hidden = !on;
    devToggle.textContent = on ? 'Dev ▴' : 'Dev ▾';
  };
  const devToggle = button('Dev ▾', () => {
    setDev(!devOn);
    void saveJson(DEV_KEY, devOn);
  }, 'Developer tools: rate lab and UG probe');
  devToggle.classList.add('dev');
  setDev((await loadJson<boolean>(DEV_KEY)) === true);

  // Hide every open window at once, and bring the same ones back with a second click.
  const allWindows = [videoWindow.win, syncWindow.win, playWindow.win, lyricsWindow.win, diagnostics.win, rateLab.win, probePanel.win];
  let stashed: typeof allWindows = [];
  const hideAllBtn = button('Hide all', () => {
    const open = allWindows.filter((w) => w.visible);
    if (open.length) {
      stashed = open;
      for (const w of open) w.hide();
    } else {
      for (const w of stashed) w.show();
      stashed = [];
    }
    renderHideAll();
  }, 'Hide every Play-Along window; click again to bring the same ones back (the video keeps playing)');
  const renderHideAll = (): void => {
    const anyOpen = allWindows.some((w) => w.visible);
    if (anyOpen && stashed.length) stashed = []; // you opened one yourself: start over
    hideAllBtn.textContent = anyOpen ? 'Hide all' : stashed.length ? `Show all (${stashed.length})` : 'Hide all';
    hideAllBtn.disabled = !anyOpen && !stashed.length;
  };
  // Video playback on/off (practise a section with UG alone): the same switch as Audio → "Video follows UG".
  const videoPlaybackBtn = button('Stop video playback', () => void playback.setSettings({ follow: !playback.settings.follow }).then(() => renderVideoPlayback()),
    "Turn the video off and play UG on its own (UG's own sound comes back), e.g. to work on a section. Click again to turn the video back on.");
  const renderVideoPlayback = (): void => {
    const on = playback.settings.follow;
    videoPlaybackBtn.textContent = on ? 'Stop video playback' : '▶ Video playback off: turn on';
    videoPlaybackBtn.classList.toggle('on', !on);
  };
  window.setInterval(() => {
    renderHideAll();
    renderVideoPlayback();
  }, 500);

  root.append(
    h('div', { className: 'launcher' },
      hideAllBtn,
      videoPlaybackBtn,
      button('Video', () => videoWindow.win.toggle(), 'Show or hide the YouTube window (Details: pick a video, import maps, how it follows UG)'),
      button('Sync', () => syncWindow.win.toggle(), 'Make and fix the sync map: scan bars, record, punch in, edit, export'),
      button('Audio', () => playWindow.win.toggle(), 'Audio setups and delays (A/V offset, tap latency), playback settings, and how the video is following UG'),
      button('Lyrics', () => lyricsWindow.win.toggle(), "The tab's lyrics, karaoke style, a little ahead of the singing"),
      profileSwitch,
      diagButton,
      devToggle,
      ...devButtons),
  );
  await profiles.load();
  await Promise.all([playback.init(), playWindow.init(), lyricsWindow.init(), videoWindow.init(), diagnostics.init(), syncWindow.init(), rateLab.init(), probePanel.init()]);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void mountUi(), { once: true });
} else {
  void mountUi();
}
