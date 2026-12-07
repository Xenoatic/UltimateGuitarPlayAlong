// Audio window (FR-P5, FR-P6; the launcher's "Audio" button): the song settings for the loaded
// song (speed, delay, lyrics timing, free-run start: ROADMAP F1, F2, F5, F10), the playback
// settings, the audio setup profiles, and the session trace export. How the video is following UG
// is shown in the Video window (F9).

import type { UgAdapter } from '../../adapters/adapter';
import { mapStretch, type SongSettings, type SyncMap } from '../../core/syncmap';
import type { Playback } from './playback';
import type { Profiles } from './profiles';
import type { SyncSession } from './sync-session';
import { button, h } from './ui/dom';
import { FloatingWindow } from './ui/floating-window';

const num = (props: Partial<HTMLInputElement>, width: string): HTMLInputElement => {
  const el = h('input', { type: 'number', ...props });
  el.style.width = width;
  return el;
};

export class PlayWindow {
  readonly win: FloatingWindow;
  private readonly follow = h('input', { type: 'checkbox' });
  private readonly mute = h('input', { type: 'checkbox' });
  private readonly freeRun = h('input', { type: 'checkbox' });
  private readonly outOfRange = h('select', {}, h('option', { value: 'extrapolate', textContent: 'keep going' }), h('option', { value: 'pause', textContent: 'pause the video' }));
  private readonly profileSelect = h('select', { title: 'Your audio setup' });
  private readonly name = h('input', { type: 'text', title: "This setup's name" });
  private readonly av = num({ step: '5', title: 'A/V offset: positive plays the video earlier (use it when the sound arrives late, e.g. Bluetooth)' }, '64px');
  private readonly tapLatency = num({ step: '5', title: 'Tap latency used when recording a sync' }, '64px');
  private readonly traceInfo = h('span', { className: 'k' });

  // Song settings.
  private readonly songTitle = h('div', { className: 'hint' });
  private readonly songRows: HTMLDivElement;
  private readonly speedMode = h('select', { title: "Off: UG plays at the speed it shows. Auto: UG plays at the recording's tempo, worked out from the map. Set: a percentage you choose." },
    h('option', { value: 'off', textContent: 'Off' }),
    h('option', { value: 'auto', textContent: 'Auto (from the map)' }),
    h('option', { value: 'set', textContent: 'Set' }));
  private readonly speedPct = num({ step: '0.5', min: '25', max: '400', title: 'UG plays this much of the speed it shows (104 = 4% faster)' }, '70px');
  private readonly speedInfo = h('span', { className: 'k' });
  private readonly delay = num({ step: '5', title: 'Song delay: positive = UG sounds later than the recording (the video plays earlier)' }, '64px');
  private readonly lyricsMs = num({ step: '10', title: 'Lyrics timing for this song: positive shows the lyrics earlier' }, '64px');
  private readonly startSec = num({ step: '0.05', title: 'With no sync map: the video time when the tab is at its start (e.g. a short intro before bar 1)' }, '70px');

  constructor(
    container: HTMLElement,
    private readonly playback: Playback,
    private readonly profiles: Profiles,
    private readonly session: SyncSession,
    private readonly adapter: UgAdapter,
  ) {
    this.win = new FloatingWindow(container, {
      id: 'play',
      title: 'Play-Along · Audio & playback',
      defaultGeom: () => ({ x: 40, y: 120, w: 400, h: 470 }),
      minW: 320,
      minH: 160,
    });
    this.name.style.width = '110px';
    const label = (input: HTMLInputElement, text: string, title: string): HTMLLabelElement => h('label', { title }, input, ` ${text}`);
    const k = (text: string): HTMLSpanElement => h('span', { className: 'k', textContent: text });

    this.songRows = h('div', {},
      h('div', { className: 'row' }, k('Speed'), this.speedMode, this.speedPct, k('%'),
        button('−1%', () => this.nudgeSpeed(-1), 'One percent slower'),
        button('+1%', () => this.nudgeSpeed(1), 'One percent faster'),
        this.speedInfo),
      h('div', { className: 'row' }, k('Delay'), this.delay, k('ms'),
        button('−5', () => this.nudge('delay', -5), '5 ms: UG earlier against the recording'),
        button('+5', () => this.nudge('delay', 5), '5 ms: UG later against the recording'),
        k('(+ = UG later than the recording)')),
      h('div', { className: 'row' }, k('Lyrics'), this.lyricsMs, k('ms'),
        button('earlier', () => this.nudge('lyrics', 10), '10 ms earlier'),
        button('later', () => this.nudge('lyrics', -10), '10 ms later'),
        k('(+ = earlier)')),
      h('div', { className: 'row' }, k('No-map start'), this.startSec, k('s'), k('video time at the tab’s start (free run only)')),
    );

    this.win.body.append(
      h('div', { className: 'section', textContent: 'Song settings (saved in the map)' }),
      this.songTitle,
      this.songRows,
      h('div', { className: 'section', textContent: 'Playback' }),
      h('div', { className: 'row' },
        label(this.follow, 'Video follows UG', "Press UG's Play and the video plays along, kept in time by its speed"),
        label(this.mute, 'Mute UG', "Mute UG's own sound while it plays with the video")),
      h('div', { className: 'row' },
        label(this.freeRun, 'Play videos with no sync', 'With no sync map (or no bar scan), the video still plays from the tab’s time: right for a video recorded to a click track. A warning shows under the video.')),
      h('div', { className: 'row' }, k('Outside the synced bars:'), this.outOfRange),
      h('div', { className: 'section', textContent: 'Audio setup' }),
      h('div', { className: 'row' }, this.profileSelect, this.name,
        button('New', () => void this.profiles.add(), 'Add a setup (a copy of this one)'),
        button('Delete', () => void this.profiles.removeActive(), 'Delete this setup')),
      h('div', { className: 'row' },
        k('A/V offset'), this.av, k('ms'),
        k('Tap latency'), this.tapLatency, k('ms')),
      h('div', { className: 'hint', textContent: 'A/V offset (all songs, this setup): if the video sounds late against UG’s cursor (e.g. Bluetooth headphones), raise it; if early, lower it.' }),
      h('div', { className: 'section', textContent: 'Session trace' }),
      h('div', { className: 'row' },
        button('Export trace', () => this.exportTrace(), 'Save the last 10 minutes of timing data as JSON (bring it back if playback felt off)'),
        button('Clear', () => this.playback.clearTrace(), 'Start the trace over'),
        this.traceInfo),
    );

    this.follow.addEventListener('change', () => void this.playback.setSettings({ follow: this.follow.checked }));
    this.mute.addEventListener('change', () => void this.playback.setSettings({ muteUg: this.mute.checked }));
    this.freeRun.addEventListener('change', () => void this.playback.setSettings({ freeRun: this.freeRun.checked }));
    this.outOfRange.addEventListener('change', () => void this.playback.setSettings({ outOfRange: this.outOfRange.value as 'extrapolate' | 'pause' }));
    this.profileSelect.addEventListener('change', () => void this.profiles.setActive(Number(this.profileSelect.value)));
    this.name.addEventListener('change', () => void this.profiles.update({ name: this.name.value }));
    this.av.addEventListener('change', () => void this.profiles.update({ avOffsetMs: Number(this.av.value) || 0 }));
    this.tapLatency.addEventListener('change', () => void this.profiles.update({ tapLatencyMs: Number(this.tapLatency.value) || 0 }));

    this.speedMode.addEventListener('change', () => {
      const mode = this.speedMode.value;
      const pct = Number(this.speedPct.value) || this.autoPct() || 100;
      void this.setSong({ speed: mode === 'set' ? pct : (mode as 'off' | 'auto') });
    });
    this.speedPct.addEventListener('change', () => {
      const pct = Number(this.speedPct.value);
      if (pct >= 25 && pct <= 400) void this.setSong({ speed: pct });
    });
    this.delay.addEventListener('change', () => void this.setDelay(Number(this.delay.value) || 0));
    this.lyricsMs.addEventListener('change', () => void this.setSong({ lyricsMs: Number(this.lyricsMs.value) || 0 }));
    this.startSec.addEventListener('change', () => void this.setSong({ startSec: Number(this.startSec.value) || 0 }));

    profiles.onChange(() => this.renderProfiles());
    playback.onChange(() => this.renderSettings());
    session.onChange(() => this.renderSong());
    adapter.onChange((c) => {
      if (c === 'timeline') this.renderSong();
    });
    window.setInterval(() => {
      if (!this.win.el.hidden) this.traceInfo.textContent = `${Math.round(this.playback.traceLength / 20)} s recorded`;
    }, 1000);
  }

  async init(): Promise<void> {
    await this.win.restore();
    this.renderSettings();
    this.renderProfiles();
    this.renderSong();
  }

  // --- Song settings

  /** The speed Auto would use, in percent (null without a map and bars). */
  private autoPct(): number | null {
    const m = this.session.map;
    const t = this.adapter.timeline();
    const k = m && t ? mapStretch(m, t) : null;
    return k ? Math.round(1000 / k) / 10 : null;
  }

  private async setSong(patch: Partial<SongSettings>): Promise<void> {
    await this.session.editSong((m) => ({ ...m, song: { ...m.song, ...patch } }));
  }

  private async setDelay(ms: number): Promise<void> {
    await this.session.editSong((m) => ({ ...m, offsets: { ...m.offsets, avOffsetMs: ms } }));
  }

  private nudge(what: 'delay' | 'lyrics', by: number): void {
    const m = this.session.map;
    if (what === 'delay') void this.setDelay((m?.offsets.avOffsetMs ?? 0) + by);
    else void this.setSong({ lyricsMs: (m?.song.lyricsMs ?? 0) + by });
  }

  private nudgeSpeed(by: number): void {
    const sp = this.session.map?.song.speed ?? 'off';
    const from = typeof sp === 'number' ? sp : sp === 'auto' ? (this.autoPct() ?? 100) : 100;
    void this.setSong({ speed: Math.round((from + by) * 10) / 10 });
  }

  private renderSong(): void {
    const ids = this.session.ids;
    const m: SyncMap | null = this.session.map;
    for (const el of this.songRows.querySelectorAll('input, select, button')) (el as HTMLInputElement).disabled = !ids;
    if (!ids) {
      this.songTitle.textContent = 'Load a video to set its song settings.';
      return;
    }
    this.songTitle.textContent = `${m?.label || ids.videoId}${!m || m.anchors.length === 0 ? ' · no sync map yet (these settings still apply)' : ''}`;
    const focused = (this.win.el.getRootNode() as ShadowRoot).activeElement;
    const sp = m?.song.speed ?? 'off';
    this.speedMode.value = typeof sp === 'number' ? 'set' : sp;
    const auto = this.autoPct();
    if (focused !== this.speedPct) this.speedPct.value = typeof sp === 'number' ? String(sp) : sp === 'auto' && auto ? String(auto) : '100';
    this.speedPct.disabled = typeof sp !== 'number';
    this.speedInfo.textContent =
      sp === 'auto' ? (auto ? `auto = ${auto}%` : 'auto: needs a map and scanned bars') : typeof sp === 'number' ? '' : auto && Math.abs(auto - 100) >= 0.5 ? `(the map suggests ${auto}%)` : '';
    if (focused !== this.delay) this.delay.value = String(m?.offsets.avOffsetMs ?? 0);
    if (focused !== this.lyricsMs) this.lyricsMs.value = String(m?.song.lyricsMs ?? 0);
    if (focused !== this.startSec) this.startSec.value = String(m?.song.startSec ?? 0);
  }

  // --- Playback settings and profiles

  private renderSettings(): void {
    const s = this.playback.settings;
    this.follow.checked = s.follow;
    this.mute.checked = s.muteUg;
    this.freeRun.checked = s.freeRun;
    this.outOfRange.value = s.outOfRange;
  }

  private renderProfiles(): void {
    const focused = (this.win.el.getRootNode() as ShadowRoot).activeElement;
    this.profileSelect.replaceChildren(...this.profiles.list.map((p, i) => h('option', { value: String(i), textContent: p.name })));
    this.profileSelect.value = String(this.profiles.activeIndex);
    const p = this.profiles.active;
    if (focused !== this.name) this.name.value = p.name;
    if (focused !== this.av) this.av.value = String(p.avOffsetMs);
    if (focused !== this.tapLatency) this.tapLatency.value = String(p.tapLatencyMs);
  }

  private exportTrace(): void {
    const blob = new Blob([this.playback.exportTrace()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: `ugpa-trace-${new Date().toISOString().replace(/[:.]/g, '-')}.json` });
    this.win.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
