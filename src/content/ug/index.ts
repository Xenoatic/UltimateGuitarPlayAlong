// UG page content script (isolated world). Runs at document_start so the tap-key
// listeners are in place before UG's; the UI is built once the DOM exists.
// Phase 4: the video follows UG's player (playback + Play window, audio setup profiles).
// Phase 3: the sync window (record taps, clean up, save, preview) and the sync editor.
// Phase 2: the UG adapter and its diagnostics window. Phase 1: floating video window and
// rate lab. Phase 0: the UG probe panel.

import { UgPageAdapter } from '../../adapters/ug/adapter';
import { Diagnostics, overallState } from './diagnostics';
import { EditorWindow } from './editor-window';
import { PlayWindow } from './play-window';
import { Playback } from './playback';
import { ProbePanel } from './probe-panel';
import { Profiles } from './profiles';
import { RateLab } from './rate-lab';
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
  // Attach to <html>, not <body>, so UG re-rendering its body can't remove us.
  document.documentElement.append(host);

  const client = new VideoClient();
  const videoState = new VideoState(client);
  const videoWindow = new VideoWindow(root, client, () => adapter.tabId);
  const diagnostics = new Diagnostics(root, adapter);
  const session = new SyncSession(adapter, videoWindow);
  const profiles = new Profiles();
  const syncWindow = new SyncWindow(root, adapter, client, videoState, session, tapCapture, profiles);
  const playback = new Playback(adapter, session, client, videoState, profiles, () =>
    syncWindow.isRecording
      ? 'Recording a sync: the video is yours until you stop.'
      : syncWindow.mismatch()
        ? 'This sync was saved in the wrong tap mode (see the Sync window: one click fixes it).'
        : null);
  const playWindow = new PlayWindow(root, playback, profiles);
  session.onChange(() => void videoWindow.refreshSynced());
  const editor = new EditorWindow(root, adapter, session, videoState, client, syncWindow);
  const rateLab = new RateLab(root, client, tapCapture);
  const probePanel = new ProbePanel(root);

  // The launcher's dot shows the adapter's worst layer at a glance (fails loudly, PRODUCT §7.3).
  const dot = h('span', { className: 'dot waiting', textContent: '●' });
  const diagButton = button('', () => diagnostics.win.toggle(), "Show or hide the UG connection's diagnostics");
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
  const profileSwitch = h('select', { title: 'Audio setup (A/V offset and tap latency)' });
  const renderProfiles = (): void => {
    profileSwitch.replaceChildren(...profiles.list.map((p, i) => h('option', { value: String(i), textContent: p.name })));
    profileSwitch.value = String(profiles.activeIndex);
  };
  profiles.onChange(renderProfiles);
  profileSwitch.addEventListener('change', () => void profiles.setActive(Number(profileSwitch.value)));

  root.append(
    h('div', { className: 'launcher' },
      button('Video', () => videoWindow.win.toggle(), 'Show or hide the YouTube window'),
      button('Play', () => playWindow.win.toggle(), 'How the video is following UG, and the playback settings'),
      profileSwitch,
      button('Sync', () => syncWindow.win.toggle(), 'Record, check and save the sync between the video and the tab'),
      button('Editor', () => editor.win.toggle(), 'Fix the sync bar by bar'),
      diagButton,
      button('Rate lab', () => rateLab.win.toggle(), 'Show or hide the rate lab'),
      button('UG probe', () => probePanel.win.toggle(), "Record how UG's player works (investigation tool)")),
  );
  await profiles.load();
  await Promise.all([playback.init(), playWindow.init(), videoWindow.init(), diagnostics.init(), syncWindow.init(), editor.init(), rateLab.init(), probePanel.init()]);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void mountUi(), { once: true });
} else {
  void mountUi();
}
