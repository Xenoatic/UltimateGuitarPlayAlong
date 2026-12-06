// Floating YouTube player window (FR-V1, FR-V2, D1 transport A). Remembers the last video
// per UG tab (`lastvideo:<ugTabId>`), falling back to the last video overall.
// Opening a tab that has a last video loads it by itself, paused. The "Synced videos" list shows
// every video with a sync map for this tab (`syncmap:<ugTabId>:<videoId>`); picking one loads it.

import { parseYouTubeUrl } from '../../core/youtube-url';
import { parseSyncMap } from '../../core/syncmap';
import { listKeys, loadJson, saveJson } from '../../shared/storage';
import { button, h } from './ui/dom';
import { FloatingWindow } from './ui/floating-window';
import type { ClientEvent, VideoClient } from './video-client';

const CONNECT_TIMEOUT_MS = 10_000;

export class VideoWindow {
  readonly win: FloatingWindow;
  private readonly input: HTMLInputElement;
  private readonly player: HTMLDivElement;
  private readonly status: HTMLDivElement;
  private connectTimer: number | undefined;
  private errorShown = false;
  /** The YouTube video id loaded in the player, or null. */
  videoId: string | null = null;
  private readonly videoListeners = new Set<(videoId: string | null) => void>();
  private readonly synced = h('select', { className: 'grow', title: 'Videos synced with this tab: pick one to load it with its sync map' });
  private readonly syncedRow: HTMLDivElement;

  constructor(
    container: HTMLElement,
    private readonly client: VideoClient,
    /** The current UG tab id, if the page is a tab. */
    private readonly tabId: () => string | null,
  ) {
    this.win = new FloatingWindow(container, {
      id: 'video',
      title: 'Play-Along · Video',
      defaultGeom: () => ({ x: Math.max(window.innerWidth - 520, 0), y: 70, w: 500, h: 340 }),
      minW: 280,
      minH: 200,
    });
    this.input = h('input', { type: 'text', className: 'grow', placeholder: 'YouTube link or video id' });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.load(true);
    });
    this.player = h('div', { className: 'player' });
    this.status = h('div', { className: 'status', textContent: 'Paste a YouTube link and press Load.' });
    this.syncedRow = h('div', { className: 'row', hidden: true }, h('span', { className: 'k', textContent: 'Synced videos:' }), this.synced);
    this.synced.addEventListener('change', () => {
      const id = this.synced.value;
      this.synced.blur();
      if (!id || id === this.videoId) return;
      this.input.value = id;
      this.load(false);
    });
    this.win.body.append(h('div', { className: 'row' }, this.input, button('Load', () => this.load(true))), this.syncedRow, this.player, this.status);

    client.on((e) => this.onEvent(e));
    // An iframe blocked by UG's Content-Security-Policy fails silently; this event tells us.
    document.addEventListener('securitypolicyviolation', (e) => {
      if (/youtube/i.test(e.blockedURI)) {
        this.setStatus(`Blocked by UG's Content-Security-Policy (${e.effectiveDirective}). Needs a CSP workaround: tell Claude.`, 'err');
      }
    });
  }

  /** Called whenever a different video is loaded. */
  onVideo(listener: (videoId: string | null) => void): void {
    this.videoListeners.add(listener);
  }

  async init(): Promise<void> {
    await this.win.restore();
    await this.prefill();
  }

  /**
   * For the current tab: loads the video last used with it (paused, window shown), or else
   * fills in the last video overall; then lists the tab's synced videos.
   */
  async prefill(): Promise<void> {
    const id = this.tabId();
    const forTab = id ? await loadJson<string>(`lastvideo:${id}`) : undefined;
    const last = forTab ?? (await loadJson<string>('ui:lastVideoUrl'));
    if (last) this.input.value = last;
    const ref = forTab ? parseYouTubeUrl(forTab) : null;
    if (ref && ref.videoId !== this.videoId) {
      this.win.show();
      this.load(false);
      this.setStatus('Loaded the video you last used with this tab (paused).');
    }
    await this.refreshSynced();
  }

  /** Lists the videos that have a sync map for this tab. */
  async refreshSynced(): Promise<void> {
    const id = this.tabId();
    const keys = id ? await listKeys(`syncmap:${id}:`) : [];
    const options: HTMLOptionElement[] = [];
    for (const key of keys) {
      const parsed = parseSyncMap(await loadJson<unknown>(key));
      if (!parsed.ok) continue;
      const m = parsed.map;
      const bars = m.anchors.filter((a) => a.beat === 0);
      const range = bars.length ? `bars ${bars[0]!.bar + 1}–${bars[bars.length - 1]!.bar + 1}` : 'no bars';
      const date = m.updatedAt ? new Date(m.updatedAt).toLocaleDateString() : '';
      options.push(h('option', { value: m.videoId, textContent: `${m.videoId} · ${range}${date ? ` · ${date}` : ''}` }));
    }
    const current = this.videoId;
    if (current && !options.some((o) => o.value === current)) options.unshift(h('option', { value: current, textContent: `${current} · not synced yet` }));
    this.synced.replaceChildren(...options);
    if (current) this.synced.value = current;
    this.syncedRow.hidden = keys.length === 0;
  }

  /** Loads the video in the input. Typed or pasted links autoplay; automatic loads stay paused. */
  private load(autoplay: boolean): void {
    const ref = parseYouTubeUrl(this.input.value);
    if (!ref) {
      this.setStatus('That is not a YouTube link or video id.', 'err');
      return;
    }
    void saveJson('ui:lastVideoUrl', this.input.value.trim());
    const id = this.tabId();
    if (id) void saveJson(`lastvideo:${id}`, this.input.value.trim());

    const params = new URLSearchParams({ autoplay: autoplay ? '1' : '0', playsinline: '1', rel: '0' });
    if (ref.startSec > 0) params.set('start', String(Math.floor(ref.startSec)));
    const iframe = h('iframe', {
      src: `https://www.youtube.com/embed/${ref.videoId}?${params}`,
      allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen',
      // YouTube requires a Referer (Error 153). Set the policy explicitly so a strict
      // page-wide policy on UG can't suppress it.
      referrerPolicy: 'strict-origin-when-cross-origin',
      allowFullscreen: true,
    });
    this.player.replaceChildren(iframe);
    this.client.setFrame(iframe);
    this.videoId = ref.videoId;
    for (const l of this.videoListeners) l(ref.videoId);
    void this.refreshSynced();
    this.setStatus(`Loading ${ref.videoId}…`);

    window.clearTimeout(this.connectTimer);
    this.connectTimer = window.setTimeout(() => {
      if (!this.client.connected) {
        this.setStatus(
          "No contact with the YouTube frame after 10 s. If the player shows an error ('Video unavailable', 'Error 153'), " +
            'this video cannot be embedded here. Otherwise reload the extension and this page.',
          'warn',
        );
      }
    }, CONNECT_TIMEOUT_MS);
  }

  private onEvent(e: ClientEvent): void {
    switch (e.t) {
      case 'detached':
        this.errorShown = false;
        break;
      case 'connected':
        window.clearTimeout(this.connectTimer);
        if (!this.errorShown) this.setStatus('Connected to the YouTube player.', 'ok');
        break;
      case 'status':
        // Keep an error (e.g. "Playback on other websites has been disabled") visible.
        if (this.errorShown) break;
        if (e.status === 'ad') this.setStatus('Ad playing: rate control paused until it ends.', 'warn');
        else if (e.status === 'ready') this.setStatus('Connected to the YouTube player.', 'ok');
        else if (e.status === 'ended') this.setStatus('Video ended.');
        break;
      case 'error':
        this.errorShown = true;
        this.setStatus(e.detail, 'err');
        break;
      default:
        break;
    }
  }

  private setStatus(text: string, kind: '' | 'ok' | 'warn' | 'err' = ''): void {
    this.status.textContent = text;
    this.status.className = kind ? `status ${kind}` : 'status';
  }
}
