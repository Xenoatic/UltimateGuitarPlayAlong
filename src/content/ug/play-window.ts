// Play window (FR-P5, FR-P6): the HUD while the video follows UG (state, bar, error, rate,
// seeks), the playback settings, the audio setup profiles, and the session trace export.

import type { EngineState } from '../../core/sync-engine';
import type { Playback } from './playback';
import type { Profiles } from './profiles';
import { button, h } from './ui/dom';
import { FloatingWindow } from './ui/floating-window';

const STATE_TEXT: Record<EngineState, string> = {
  waiting: "Ready: press Play in UG",
  starting: 'Starting the video…',
  seeking: 'Seeking…',
  following: 'Following UG',
  unsynced: 'Unsynced bar: running free',
  'out-of-range': 'Outside the synced bars: video paused',
  'before-video': 'Waiting for the video to start',
  'after-video': 'Past the end of the video',
  'video-paused': "Video paused: press UG's Play to restart it",
  ad: 'An ad is playing: waiting',
};

const msText = (ms: number | null): string => (ms === null ? '–' : `${ms >= 0 ? '+' : ''}${Math.round(ms)} ms`);

export class PlayWindow {
  readonly win: FloatingWindow;
  private readonly big = h('div', { className: 'bigbar' });
  private readonly grid = h('div', { className: 'grid2' });
  private readonly notes = h('div', { className: 'status warn' });
  private readonly follow = h('input', { type: 'checkbox' });
  private readonly mute = h('input', { type: 'checkbox' });
  private readonly outOfRange = h('select', {}, h('option', { value: 'extrapolate', textContent: 'keep going' }), h('option', { value: 'pause', textContent: 'pause the video' }));
  private readonly profileSelect = h('select', { title: 'Your audio setup' });
  private readonly name = h('input', { type: 'text', title: "This setup's name" });
  private readonly av = h('input', { type: 'number', step: '5', title: 'A/V offset: positive plays the video earlier (use it when the sound arrives late, e.g. Bluetooth)' });
  private readonly tapLatency = h('input', { type: 'number', step: '5', title: 'Tap latency used when recording a sync' });
  private readonly traceInfo = h('span', { className: 'k' });

  constructor(
    container: HTMLElement,
    private readonly playback: Playback,
    private readonly profiles: Profiles,
  ) {
    this.win = new FloatingWindow(container, {
      id: 'play',
      title: 'Play-Along · Play',
      defaultGeom: () => ({ x: 40, y: 120, w: 380, h: 430 }),
      minW: 300,
      minH: 160,
    });
    this.name.style.width = '110px';
    this.av.style.width = '64px';
    this.tapLatency.style.width = '64px';
    const label = (input: HTMLInputElement, text: string, title: string): HTMLLabelElement => h('label', { title }, input, ` ${text}`);

    this.win.body.append(
      this.big,
      this.grid,
      this.notes,
      h('div', { className: 'row' },
        label(this.follow, 'Video follows UG', "Press UG's Play and the video plays along, kept in time by its speed"),
        label(this.mute, 'Mute UG', "Mute UG's own sound while it plays with the video")),
      h('div', { className: 'row' }, h('span', { className: 'k', textContent: 'Outside the synced bars:' }), this.outOfRange),
      h('div', { className: 'section', textContent: 'Audio setup' }),
      h('div', { className: 'row' }, this.profileSelect, this.name,
        button('New', () => void this.profiles.add(), 'Add a setup (a copy of this one)'),
        button('Delete', () => void this.profiles.removeActive(), 'Delete this setup')),
      h('div', { className: 'row' },
        h('span', { className: 'k', textContent: 'A/V offset' }), this.av, h('span', { className: 'k', textContent: 'ms' }),
        h('span', { className: 'k', textContent: 'Tap latency' }), this.tapLatency, h('span', { className: 'k', textContent: 'ms' })),
      h('div', { className: 'hint', textContent: 'A/V offset: if the video sounds late against UG’s cursor (e.g. Bluetooth headphones), raise it; if early, lower it.' }),
      h('div', { className: 'section', textContent: 'Session trace' }),
      h('div', { className: 'row' },
        button('Export trace', () => this.exportTrace(), 'Save the last 10 minutes of timing data as JSON (bring it back if playback felt off)'),
        button('Clear', () => this.playback.clearTrace(), 'Start the trace over'),
        this.traceInfo),
    );

    this.follow.addEventListener('change', () => void this.playback.setSettings({ follow: this.follow.checked }));
    this.mute.addEventListener('change', () => void this.playback.setSettings({ muteUg: this.mute.checked }));
    this.outOfRange.addEventListener('change', () => void this.playback.setSettings({ outOfRange: this.outOfRange.value as 'extrapolate' | 'pause' }));
    this.profileSelect.addEventListener('change', () => void this.profiles.setActive(Number(this.profileSelect.value)));
    this.name.addEventListener('change', () => void this.profiles.update({ name: this.name.value }));
    this.av.addEventListener('change', () => void this.profiles.update({ avOffsetMs: Number(this.av.value) || 0 }));
    this.tapLatency.addEventListener('change', () => void this.profiles.update({ tapLatencyMs: Number(this.tapLatency.value) || 0 }));
    profiles.onChange(() => this.renderProfiles());
    playback.onChange(() => this.renderSettings());
    window.setInterval(() => this.render(), 200);
  }

  async init(): Promise<void> {
    await this.win.restore();
    this.renderSettings();
    this.renderProfiles();
  }

  private renderSettings(): void {
    const s = this.playback.settings;
    this.follow.checked = s.follow;
    this.mute.checked = s.muteUg;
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

  private render(): void {
    if (this.win.el.hidden) return;
    this.renderSettings();
    const v = this.playback.state;
    const s = v.status;
    this.big.textContent = v.idle ?? (s ? STATE_TEXT[s.state] : '');
    const rows: [string, string][] = s
      ? [
          ['Bar', v.bar === null ? '–' : String(v.bar + 1)],
          ['Error', msText(s.errorSec === null ? null : s.errorSec * 1000)],
          ['Error (p95, 30 s)', v.p95Ms === null ? '–' : `${Math.round(v.p95Ms)} ms`],
          ['Video rate', s.rate === null ? '–' : `${s.rate.toFixed(3)}×${s.feedForward ? ` (base ${s.feedForward.toFixed(3)})` : ''}`],
          ['Seeks', `${s.seeks} (each ~${Math.round(s.seekLatencyMs)} ms)`],
          ['Synced range', s.range === 'in' ? 'inside' : s.range === 'before' ? 'before the first synced bar' : 'after the last synced bar'],
        ]
      : [];
    this.grid.replaceChildren(...rows.flatMap(([k, val]) => [h('span', { className: 'k', textContent: k }), h('span', { textContent: val })]));
    this.notes.textContent = v.notes.join(' ');
    this.notes.hidden = v.notes.length === 0;
    this.traceInfo.textContent = `${Math.round(this.playback.traceLength / 20)} s recorded`;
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
