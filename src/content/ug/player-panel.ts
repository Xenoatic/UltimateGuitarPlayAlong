// The player panel (2026-12-17): the one place for what you change while playing along. It
// replaces the launcher's row of buttons and the old Audio window. Map making (and the song
// settings saved in maps) lives in the Sync window, opened from here.
//
// What is where: the timing delay belongs to the audio setup (your device: speakers, headphones,
// an ASIO interface), never to a song, so switching output = switching setup.

import type { UgAdapter } from '../../adapters/adapter';
import { overallState } from './diagnostics';
import type { Playback } from './playback';
import type { Profiles } from './profiles';
import type { SyncSession } from './sync-session';
import { loadJson, saveJson } from '../../shared/storage';
import { button, h } from './ui/dom';
import type { FloatingWindow } from './ui/floating-window';
import type { VideoClient } from './video-client';

export interface PlayerPanelDeps {
  adapter: UgAdapter;
  session: SyncSession;
  playback: Playback;
  profiles: Profiles;
  client: VideoClient;
  video: FloatingWindow;
  lyrics: FloatingWindow;
  sync: FloatingWindow;
  diagnostics: FloatingWindow;
  /** Every window, for Hide all. */
  allWindows: FloatingWindow[];
  /** Developer tools (rate lab, UG probe). */
  devButtons: HTMLButtonElement[];
}

const COLLAPSED_KEY = 'settings:panelCollapsed';
const DEV_KEY = 'settings:devTools';

export class PlayerPanel {
  readonly el: HTMLDivElement;
  private readonly d: PlayerPanelDeps;
  private collapsed = false;
  private stashed: FloatingWindow[] = [];

  private readonly body = h('div', { className: 'pbody' });
  /** The right-edge buttons (always there): hide/show windows, the panel, video on/off. */
  private readonly tab = h('button', { title: 'Open or close the Play-Along panel' });
  private readonly stopVideo = h('button', {});
  private readonly dots = { ug: dot(), video: dot(), map: dot() };
  private readonly tabDots = { ug: dot(), video: dot(), map: dot() };
  private readonly song = h('div', { className: 'psong' });
  private readonly songNote = h('div', { className: 'pnote' });
  private readonly videoSwitch = h('button', { className: 'switch' });
  private readonly videoShow = button('Show', () => this.d.video.toggle());
  private readonly lyricsShow = button('Show', () => this.d.lyrics.toggle());
  private readonly hideAll = button('Hide windows', () => this.toggleHideAll(), 'Hide every Play-Along window; click again to bring the same ones back (the video keeps playing)');
  private readonly setup = h('select', { title: 'The audio setup you are listening on now' });
  private readonly delay = h('input', { type: 'number', step: '10', title: 'Video timing for this audio setup, in ms: + plays the video earlier' });
  private readonly more = h('div', { className: 'pmore', hidden: true });
  private readonly trouble = h('div', { className: 'pmore', hidden: true });
  private readonly mute = h('input', { type: 'checkbox' });
  private readonly freeRun = h('input', { type: 'checkbox' });
  private readonly outOfRange = h('select', {}, h('option', { value: 'extrapolate', textContent: 'keep going' }), h('option', { value: 'pause', textContent: 'pause the video' }));
  private readonly setupName = h('input', { type: 'text', title: "This setup's name" });
  private readonly traceInfo = h('span', { className: 'k' });
  private readonly linkDot = dot();
  private devOn = false;
  private readonly devToggle: HTMLButtonElement;

  constructor(root: HTMLElement, deps: PlayerPanelDeps) {
    this.d = deps;
    const { playback, profiles } = deps;
    const label = (input: HTMLInputElement, text: string, title: string): HTMLLabelElement => h('label', { title }, input, ` ${text}`);
    const fold = (text: string, part: HTMLDivElement): HTMLButtonElement => {
      const b = button(`▸ ${text}`, () => {
        part.hidden = !part.hidden;
        b.textContent = `${part.hidden ? '▸' : '▾'} ${text}`;
      });
      b.className = 'plink';
      return b;
    };
    const step = (ms: number): HTMLButtonElement =>
      button(ms < 0 ? `◀${-ms}` : `${ms}▶`, () => void profiles.update({ avOffsetMs: profiles.active.avOffsetMs + ms }),
        `${Math.abs(ms)} ms ${ms > 0 ? 'earlier: use it when the video sounds behind UG' : 'later: use it when the video sounds ahead of UG'}`);

    this.videoSwitch.addEventListener('click', () => void playback.setSettings({ follow: !playback.settings.follow }).then(() => this.render()));
    this.videoSwitch.title = "On: press UG's Play and the video plays along. Off: UG plays on its own with its own sound (e.g. to work on a section).";
    this.videoShow.title = 'Show or hide the video window (pick a video there: Details)';
    this.lyricsShow.title = "Show or hide the tab's lyrics, karaoke style";

    // More options: things you set once.
    this.setupName.style.width = '120px';
    this.more.append(
      h('div', { className: 'prow' }, label(this.mute, 'Mute UG while the video plays', "UG's own sound is muted while the video plays along (it comes back when the video is off)")),
      h('div', { className: 'prow' }, label(this.freeRun, 'Play videos that have no sync map', 'With no map the video still plays from the tab’s time: fine for a recording made to a click. A warning shows under the video.')),
      h('div', { className: 'prow' }, h('span', { className: 'k', textContent: 'Outside the synced bars:' }), this.outOfRange),
      h('div', { className: 'psub', textContent: 'Audio setups' }),
      h('div', { className: 'pnote', textContent: 'One setup per way you listen (speakers, headphones, an ASIO interface). Switch setup when you switch output: only the timing differs.' }),
      h('div', { className: 'prow' }, this.setupName,
        button('New', () => void profiles.add(), 'Add a setup (a copy of this one)'),
        button('Delete', () => void profiles.removeActive(), 'Delete this setup')),
    );

    // Troubleshooting: for when something is off.
    const linkBtn = button('', () => this.d.diagnostics.toggle(), "The UG connection: details and tests");
    linkBtn.append(this.linkDot, 'UG link details');
    this.devToggle = button('Developer tools', () => this.setDev(!this.devOn), 'Rate lab and UG probe');
    this.trouble.append(
      h('div', { className: 'pnote', textContent: 'If playback felt off, export the trace right after and pass it on.' }),
      h('div', { className: 'prow' },
        button('Export trace', () => this.exportTrace(), 'Save the last 10 minutes of timing data as JSON'),
        button('Clear', () => playback.clearTrace(), 'Start the trace over'),
        this.traceInfo),
      h('div', { className: 'prow' }, linkBtn, this.devToggle),
      h('div', { className: 'prow' }, ...deps.devButtons),
    );

    const minimize = button('–', () => void this.setCollapsed(true), 'Fold the panel to the edge');
    minimize.className = 'pmin';
    const sync = button('Make or fix sync maps…', () => this.d.sync.show(), 'Open the Sync window: Auto-map, tapping, fixing bars, the song settings saved in maps, sharing maps');
    sync.className = 'plink';

    this.body.append(
      h('div', { className: 'phead' }, h('b', { textContent: 'Play-Along' }), h('span', { className: 'pdots' }, this.dots.ug, this.dots.video, this.dots.map), minimize),
      this.song,
      this.songNote,
      h('div', { className: 'pgrid' },
        h('span', { className: 'k', textContent: 'Video' }), this.videoSwitch, this.videoShow,
        h('span', { className: 'k', textContent: 'Lyrics' }), h('span', {}), this.lyricsShow),
      h('div', { className: 'psub', textContent: 'Audio setup' }),
      h('div', { className: 'prow' }, this.setup),
      h('div', { className: 'prow tight' }, step(-50), step(-10), this.delay, h('span', { className: 'k', textContent: 'ms' }), step(10), step(50)),
      h('div', { className: 'pnote', textContent: 'Video sounds behind UG? Press ▶. Ahead? Press ◀. Saved for this setup, all songs.' }),
      fold('More options', this.more), this.more,
      sync,
      fold('Troubleshooting', this.trouble), this.trouble,
    );
    this.tab.append(this.tabDots.ug, this.tabDots.video, this.tabDots.map, ' Play-Along');
    this.tab.addEventListener('click', () => void this.setCollapsed(!this.collapsed));
    this.stopVideo.addEventListener('click', () => void playback.setSettings({ follow: !playback.settings.follow }).then(() => this.render()));
    this.stopVideo.title = "Off: the video stops and UG works on its own, as normal (its own sound). Click again to play along with the video.";
    this.el = h('div', { className: 'panel' }, this.body, h('div', { className: 'pside' }, this.hideAll, this.tab, this.stopVideo));
    root.append(this.el);

    this.delay.style.width = '62px';
    this.delay.addEventListener('change', () => void profiles.update({ avOffsetMs: Number(this.delay.value) || 0 }));
    this.setup.addEventListener('change', () => void profiles.setActive(Number(this.setup.value)));
    this.setupName.addEventListener('change', () => void profiles.update({ name: this.setupName.value }));
    this.mute.addEventListener('change', () => void playback.setSettings({ muteUg: this.mute.checked }));
    this.freeRun.addEventListener('change', () => void playback.setSettings({ freeRun: this.freeRun.checked }));
    this.outOfRange.addEventListener('change', () => void playback.setSettings({ outOfRange: this.outOfRange.value as 'extrapolate' | 'pause' }));
    profiles.onChange(() => this.render());
    playback.onChange(() => this.render());
    deps.session.onChange(() => this.render());
    deps.adapter.onChange(() => this.render());
    window.setInterval(() => this.render(), 500);
  }

  async init(): Promise<void> {
    await this.setCollapsed((await loadJson<boolean>(COLLAPSED_KEY)) === true, false);
    this.setDev((await loadJson<boolean>(DEV_KEY)) === true, false);
    this.render();
  }

  private async setCollapsed(collapsed: boolean, save = true): Promise<void> {
    this.collapsed = collapsed;
    this.body.hidden = collapsed;
    this.tab.classList.toggle('on', !collapsed);
    if (save) await saveJson(COLLAPSED_KEY, collapsed);
  }

  private setDev(on: boolean, save = true): void {
    this.devOn = on;
    for (const b of this.d.devButtons) b.hidden = !on;
    this.devToggle.classList.toggle('on', on);
    if (save) void saveJson(DEV_KEY, on);
  }

  private toggleHideAll(): void {
    const open = this.d.allWindows.filter((w) => w.visible);
    if (open.length) {
      this.stashed = open;
      for (const w of open) w.hide();
    } else {
      for (const w of this.stashed) w.show();
      this.stashed = [];
    }
    this.render();
  }

  private render(): void {
    const { adapter, session, playback, profiles, client } = this.d;
    const focused = (this.el.getRootNode() as ShadowRoot).activeElement;

    // Status: UG link, video, sync map.
    const ug = overallState(adapter.layers());
    const ids = session.ids;
    const m = session.map;
    const bars = m ? new Set(m.anchors.filter((a) => a.beat === 0).map((a) => a.bar)).size : 0;
    const videoState = !ids ? 'waiting' : client.connected ? 'ok' : 'warn';
    const mapState = !ids ? 'waiting' : bars > 1 ? 'ok' : 'warn';
    for (const set of [this.dots, this.tabDots]) {
      set.ug.className = `dot ${ug}`;
      set.ug.title = `UG link: ${ug}`;
      set.video.className = `dot ${videoState}`;
      set.video.title = !ids ? 'No video picked for this tab' : client.connected ? 'Video ready' : 'Video loading';
      set.map.className = `dot ${mapState}`;
      set.map.title = bars > 1 ? `Synced: ${bars} bars` : 'No sync map';
    }
    this.linkDot.className = `dot ${ug}`;
    const info = adapter.tabInfo();
    this.song.textContent = info.title ? `${info.title}${info.artist ? ` · ${info.artist}` : ''}` : 'Open a tab on Ultimate Guitar';
    this.songNote.textContent = !ids
      ? 'No video for this tab yet: Show the video window and pick one (Details).'
      : bars > 1
        ? `Synced · ${bars} bars`
        : playback.settings.freeRun
          ? 'No sync map: the video plays free and may drift. Make one with “Make or fix sync maps…”.'
          : 'No sync map: the video stays off (More options → Play videos that have no sync map).';

    // Video and lyrics.
    const on = playback.settings.follow;
    this.videoSwitch.textContent = on ? 'On' : 'Off';
    this.videoSwitch.classList.toggle('on', on);
    this.stopVideo.textContent = on ? 'Stop video' : '▶ Video off: turn on';
    this.stopVideo.classList.toggle('warn', !on);
    this.videoShow.textContent = this.d.video.visible ? 'Hide' : 'Show';
    this.lyricsShow.textContent = this.d.lyrics.visible ? 'Hide' : 'Show';
    const anyOpen = this.d.allWindows.some((w) => w.visible);
    if (anyOpen && this.stashed.length) this.stashed = []; // you opened one yourself: start over
    this.hideAll.textContent = anyOpen ? 'Hide windows' : this.stashed.length ? `Show windows (${this.stashed.length})` : 'Hide windows';
    this.hideAll.disabled = !anyOpen && !this.stashed.length;

    // Audio setup.
    const names = profiles.list.map((p) => p.name).join('\n');
    if (this.setup.dataset.names !== names) {
      this.setup.replaceChildren(...profiles.list.map((p, i) => h('option', { value: String(i), textContent: p.name })));
      this.setup.dataset.names = names;
    }
    this.setup.value = String(profiles.activeIndex);
    const p = profiles.active;
    if (focused !== this.delay) this.delay.value = String(p.avOffsetMs);
    if (focused !== this.setupName) this.setupName.value = p.name;

    // More options.
    const s = playback.settings;
    this.mute.checked = s.muteUg;
    this.freeRun.checked = s.freeRun;
    this.outOfRange.value = s.outOfRange;
    if (!this.trouble.hidden) this.traceInfo.textContent = `${Math.round(playback.traceLength / 20)} s recorded`;
  }

  private exportTrace(): void {
    const blob = new Blob([this.d.playback.exportTrace()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: `ugpa-trace-${new Date().toISOString().replace(/[:.]/g, '-')}.json` });
    this.el.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

function dot(): HTMLSpanElement {
  return h('span', { className: 'dot waiting', textContent: '●' });
}
