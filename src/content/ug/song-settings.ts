// Song settings (ROADMAP F1, F2, F10), saved in the song's map: UG's speed for this recording, the
// lyrics timing and the no-map start. They belong to whoever makes the map, so they live in the
// Sync window. The delay is not here: it depends on your audio device, so it is set per audio
// setup in the player panel (2026-12-17).

import type { UgAdapter } from '../../adapters/adapter';
import { mapStretch, type SongSettings, type SyncMap } from '../../core/syncmap';
import type { SyncSession } from './sync-session';
import { button, h } from './ui/dom';

const num = (props: Partial<HTMLInputElement>, width: string): HTMLInputElement => {
  const el = h('input', { type: 'number', ...props });
  el.style.width = width;
  return el;
};

export class SongSettingsPanel {
  readonly el: HTMLDivElement;
  private readonly title = h('div', { className: 'hint' });
  private readonly rows: HTMLDivElement;
  private readonly speedMode = h('select', { title: "Off: UG plays at the speed it shows. Auto: UG plays at the recording's tempo, worked out from the map. Set: a percentage you choose." },
    h('option', { value: 'off', textContent: 'Off' }),
    h('option', { value: 'auto', textContent: 'Auto (from the map)' }),
    h('option', { value: 'set', textContent: 'Set' }));
  private readonly speedPct = num({ step: '0.5', min: '25', max: '400', title: 'UG plays this much of the speed it shows (104 = 4% faster)' }, '70px');
  private readonly speedInfo = h('span', { className: 'k' });
  private readonly lyricsMs = num({ step: '10', title: 'Lyrics timing for this song: positive shows the lyrics earlier' }, '64px');
  private readonly startSec = num({ step: '0.05', title: 'With no sync map: the video time when the tab is at its start (e.g. a short intro before bar 1)' }, '70px');

  constructor(
    private readonly session: SyncSession,
    private readonly adapter: UgAdapter,
  ) {
    const k = (text: string): HTMLSpanElement => h('span', { className: 'k', textContent: text });
    this.rows = h('div', {},
      h('div', { className: 'row' }, k('UG speed'), this.speedMode, this.speedPct, k('%'),
        button('−1%', () => this.nudgeSpeed(-1), 'One percent slower'),
        button('+1%', () => this.nudgeSpeed(1), 'One percent faster'),
        this.speedInfo),
      h('div', { className: 'row' }, k('Lyrics'), this.lyricsMs, k('ms'),
        button('earlier', () => void this.setSong({ lyricsMs: (this.session.map?.song.lyricsMs ?? 0) + 10 }), '10 ms earlier'),
        button('later', () => void this.setSong({ lyricsMs: (this.session.map?.song.lyricsMs ?? 0) - 10 }), '10 ms later'),
        k('(+ = earlier)')),
      h('div', { className: 'row' }, k('No-map start'), this.startSec, k('s'), k('video time at the tab’s start (only without a map)')),
    );
    this.el = h('div', {}, h('div', { className: 'section', textContent: 'Song settings (saved in the map, for everyone who uses it)' }), this.title, this.rows);

    this.speedMode.addEventListener('change', () => {
      const mode = this.speedMode.value;
      const pct = Number(this.speedPct.value) || this.autoPct() || 100;
      void this.setSong({ speed: mode === 'set' ? pct : (mode as 'off' | 'auto') });
    });
    this.speedPct.addEventListener('change', () => {
      const pct = Number(this.speedPct.value);
      if (pct >= 25 && pct <= 400) void this.setSong({ speed: pct });
    });
    this.lyricsMs.addEventListener('change', () => void this.setSong({ lyricsMs: Number(this.lyricsMs.value) || 0 }));
    this.startSec.addEventListener('change', () => void this.setSong({ startSec: Number(this.startSec.value) || 0 }));
    session.onChange(() => this.render());
    adapter.onChange((c) => {
      if (c === 'timeline') this.render();
    });
    this.render();
  }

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

  private nudgeSpeed(by: number): void {
    const sp = this.session.map?.song.speed ?? 'off';
    const from = typeof sp === 'number' ? sp : sp === 'auto' ? (this.autoPct() ?? 100) : 100;
    void this.setSong({ speed: Math.round((from + by) * 10) / 10 });
  }

  render(): void {
    const ids = this.session.ids;
    const m: SyncMap | null = this.session.map;
    for (const el of this.rows.querySelectorAll('input, select, button')) (el as HTMLInputElement).disabled = !ids;
    if (!ids) {
      this.title.textContent = 'Load a video to set its song settings.';
      return;
    }
    this.title.textContent = !m || m.anchors.length === 0 ? 'No sync map yet: these settings still apply.' : '';
    const focused = (this.el.getRootNode() as ShadowRoot | Document).activeElement;
    const sp = m?.song.speed ?? 'off';
    this.speedMode.value = typeof sp === 'number' ? 'set' : sp;
    const auto = this.autoPct();
    if (focused !== this.speedPct) this.speedPct.value = typeof sp === 'number' ? String(sp) : sp === 'auto' && auto ? String(auto) : '100';
    this.speedPct.disabled = typeof sp !== 'number';
    this.speedInfo.textContent =
      sp === 'auto' ? (auto ? `auto = ${auto}%` : 'auto: needs a map and scanned bars') : typeof sp === 'number' ? '' : auto && Math.abs(auto - 100) >= 0.5 ? `(the map suggests ${auto}%)` : '';
    if (focused !== this.lyricsMs) this.lyricsMs.value = String(m?.song.lyricsMs ?? 0);
    if (focused !== this.startSec) this.startSec.value = String(m?.song.startSec ?? 0);
  }
}
