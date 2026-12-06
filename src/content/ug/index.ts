// UG page content script (isolated world). Runs at document_start so the tap-key
// listeners are in place before UG's; the UI is built once the DOM exists.
// Phase 1: launcher, floating video window, rate lab. The UG adapter comes in Phase 2.

import { RateLab } from './rate-lab';
import { TapCapture } from './tap-capture';
import { button, h } from './ui/dom';
import { CSS } from './ui/styles';
import { VideoClient } from './video-client';
import { VideoWindow } from './video-window';

const tapCapture = new TapCapture();

async function mountUi(): Promise<void> {
  const host = document.createElement('ugpa-root');
  const shadow = host.attachShadow({ mode: 'open' });
  const root = h('div', { className: 'root' });
  shadow.append(h('style', { textContent: CSS }), root);
  // Attach to <html>, not <body>, so UG re-rendering its body can't remove us.
  document.documentElement.append(host);

  const client = new VideoClient();
  const videoWindow = new VideoWindow(root, client);
  const rateLab = new RateLab(root, client, tapCapture);
  root.append(
    h('div', { className: 'launcher' },
      button('Video', () => videoWindow.win.toggle(), 'Show or hide the YouTube window'),
      button('Rate lab', () => rateLab.win.toggle(), 'Show or hide the rate lab')),
  );
  await Promise.all([videoWindow.init(), rateLab.init()]);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void mountUi(), { once: true });
} else {
  void mountUi();
}
