// Diagnostics window (ROADMAP Phase 2): what the UG adapter sees, layer by layer; the bar and
// beat scans; the metronome check; tests of controlling UG's player; and "Copy diagnostics".

import type { AdapterLayer, ControlAction, LayerState, UgAdapter } from '../../adapters/adapter';
import { wallNowMs } from '../../shared/clock';
import { loadJson, saveJson } from '../../shared/storage';
import { Metronome } from './metronome';
import { button, h } from './ui/dom';
import { FloatingWindow } from './ui/floating-window';

const ICON: Record<LayerState, string> = { ok: '✓', waiting: '…', warn: '!', failed: '✗' };
const RANK: Record<LayerState, number> = { ok: 0, waiting: 1, warn: 2, failed: 3 };
const OFFSET_KEY = 'settings:metronomeOffsetMs';

/** The worst state among the layers (for the player panel's status dot). */
export function overallState(layers: AdapterLayer[]): LayerState {
  return layers.reduce<LayerState>((worst, l) => (RANK[l.state] > RANK[worst] ? l.state : worst), 'ok');
}

export function formatTime(sec: number): string {
  const sign = sec < 0 ? '-' : '';
  const s = Math.abs(sec);
  return `${sign}${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;
}

export class Diagnostics {
  readonly win: FloatingWindow;
  private readonly metronome: Metronome;
  private readonly layerList = h('div', { className: 'layers' });
  private readonly bigBar = h('div', { className: 'bigbar' });
  private readonly grid = h('div', { className: 'grid2' });
  private readonly scanLine = h('div', { className: 'hint' });
  private readonly controlLine = h('div', { className: 'hint' });
  private readonly metroButton: HTMLButtonElement;
  private readonly offset = h('input', { type: 'range', min: '-400', max: '400', step: '5', value: '0' });
  private readonly offsetLabel = h('span', { className: 'k' });
  private readonly copyLine = h('div', { className: 'hint' });

  constructor(
    container: HTMLElement,
    private readonly adapter: UgAdapter,
  ) {
    this.win = new FloatingWindow(container, {
      id: 'diag',
      title: 'Play-Along · UG connection',
      defaultGeom: () => ({ x: 20, y: 70, w: 470, h: 600 }),
      minW: 380,
      minH: 240,
    });
    this.metronome = new Metronome(adapter);
    this.metroButton = button('Metronome check', () => this.toggleMetronome(), "Click on every beat computed from UG's clock and the bar scan");
    this.offset.addEventListener('input', () => this.setOffset(Number(this.offset.value)));

    const control = (label: string, action: ControlAction, value?: () => number | null, title = '') =>
      button(label, () => void this.runControl(label, action, value), title);
    const tau = (): number | null => this.adapter.position()?.tauSec ?? null;

    this.win.body.append(
      this.layerList,
      this.bigBar,
      this.grid,
      h('div', { className: 'section', textContent: 'Timeline' }),
      h('div', { className: 'row' },
        button('Scan bars', () => this.adapter.scan('bar'), "Steps UG's cursor through every bar, then puts it back. Pause UG and turn its loop off first.")),
      this.scanLine,
      h('div', { className: 'section', textContent: 'Metronome check' }),
      h('div', { className: 'row' }, this.metroButton, this.offset, this.offsetLabel),
      h('div', { className: 'hint', textContent: "Clicks should land on UG's beats (high click = bar start). If they're all early or late, slide until they line up and note the value." }),
      h('div', { className: 'section', textContent: "Control tests (these DO control UG's player)" }),
      h('div', { className: 'row' },
        control('Play', 'play'),
        control('Pause', 'pause'),
        control('−5 s', 'seek', () => { const t = tau(); return t === null ? null : Math.max(0, t - 5); }),
        control('+5 s', 'seek', () => { const t = tau(); return t === null ? null : t + 5; }),
        control('Speed 70%', 'speed', () => 0.7),
        control('Speed 100%', 'speed', () => 1),
        button('Mute 2 s', () => void this.muteTest(), "Sets UG's volume to 0, then back after 2 s")),
      this.controlLine,
      h('div', { className: 'row' }, button('Copy diagnostics', () => void this.copy(), 'Copies a report of everything above, to paste to Claude')),
      this.copyLine,
    );

    adapter.onChange(() => this.render());
    window.setInterval(() => this.render(), 100);
  }

  async init(): Promise<void> {
    await this.win.restore();
    const saved = await loadJson<number>(OFFSET_KEY);
    this.setOffset(typeof saved === 'number' ? saved : 0, false);
  }

  private setOffset(ms: number, persist = true): void {
    this.metronome.offsetMs = ms;
    this.offset.value = String(ms);
    this.offsetLabel.textContent = `${ms > 0 ? '+' : ''}${ms} ms`;
    if (persist) void saveJson(OFFSET_KEY, ms);
  }

  private toggleMetronome(): void {
    if (this.metronome.running) this.metronome.stop();
    else this.metronome.start();
    this.metroButton.classList.toggle('on', this.metronome.running);
  }

  private async runControl(label: string, action: ControlAction, value?: () => number | null): Promise<void> {
    const v = value?.();
    if (value && (v === null || v === undefined)) {
      this.controlLine.textContent = `${label}: no position yet.`;
      return;
    }
    this.controlLine.textContent = `${label}…`;
    const r = await this.adapter.control(action, v ?? undefined);
    // Speed goes straight to UG's audio engine, so UG's speed control isn't told (Phase 2 test).
    const followUp = action === 'speed'
      ? "The audio speed changes, but UG's own speed display won't: it isn't told about this change. Use UG's control to set speed for real."
      : "Did UG's own buttons and display follow? Note it for your report.";
    this.controlLine.textContent = `${label}: ${r.ok ? 'sent' : 'FAILED'} (${r.detail}) ${r.ok ? followUp : ''}`;
  }

  private async muteTest(): Promise<void> {
    const before = this.adapter.volume();
    if (before === null) {
      this.controlLine.textContent = "Mute test: UG's volume isn't known yet. Move UG's volume slider once, then try again.";
      return;
    }
    const r = await this.adapter.control('volume', 0);
    this.controlLine.textContent = `Mute 2 s: ${r.ok ? 'muted' : 'FAILED'} (${r.detail})`;
    if (!r.ok) return;
    window.setTimeout(() => {
      void this.adapter.control('volume', before).then((back) => {
        this.controlLine.textContent = `Mute 2 s: ${back.ok ? `volume back to ${before}` : `restoring FAILED (${back.detail})`}. Did UG go silent, and did its volume control follow?`;
      });
    }, 2000);
  }

  private async copy(): Promise<void> {
    const report = JSON.stringify({ ...(this.adapter.diagnostics() as object), metronomeOffsetMs: this.metronome.offsetMs }, null, 2);
    try {
      await navigator.clipboard.writeText(report);
      this.copyLine.textContent = `Copied (${(report.length / 1000).toFixed(0)} KB). Paste it into a file in investigation/captures/ or into the chat.`;
    } catch {
      // Clipboard can be refused (focus, permissions): download instead.
      const url = URL.createObjectURL(new Blob([report], { type: 'application/json' }));
      const link = h('a', { href: url, download: `ugpa-diagnostics-${this.adapter.tabId ?? 'page'}.json` });
      this.win.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      this.copyLine.textContent = 'Copying was refused, so the report was downloaded instead.';
    }
  }

  private render(): void {
    if (this.win.el.hidden) return;
    const layers = this.adapter.layers();
    this.layerList.replaceChildren(
      ...layers.map((l) => h('div', { className: `layer ${l.state}` }, h('span', { className: 'icon', textContent: ICON[l.state] }), h('b', { textContent: l.name }), ` ${l.detail}`)),
    );

    const now = wallNowMs();
    const pos = this.adapter.position(now);
    const tl = this.adapter.timeline();
    if (pos?.place && tl) {
      const p = pos.place;
      const where = p.outside === 'before' ? ' (before bar 1)' : p.outside === 'after' ? ' (after the end)' : '';
      this.bigBar.textContent = `Bar ${p.bar + 1} of ${tl.bars.length} · beat ${p.beat + 1} of ${p.beatsInBar}${where}`;
    } else {
      this.bigBar.textContent = pos ? 'Bar –  (scan bars to see bars and beats)' : 'Bar –';
    }

    const info = this.adapter.tabInfo();
    const rows: [string, string][] = [
      ['Tab', [info.id ?? 'no tab id in URL', info.title, info.artist].filter(Boolean).join(' · ')],
      [
        'Tab time',
        pos
          ? `${formatTime(pos.tauSec)} · ${pos.playing ? 'playing' : 'paused'} · speed ${pos.speed.toFixed(2)} · measured ${pos.playing ? `${pos.rate.toFixed(3)}×` : '–'}${pos.residualMs !== null ? ` · ±${pos.residualMs.toFixed(0)} ms` : ''}`
          : '–',
      ],
    ];
    if (info.siteVideoId) rows.push(['UG video', `this tab has UG's own synced video (${info.siteVideoId})`]);
    if (tl?.problems.length) rows.push(['Notes', tl.problems.slice(0, 3).join(' ')]);
    this.grid.replaceChildren(...rows.flatMap(([k, v]) => [h('span', { className: 'k', textContent: k }), h('span', { textContent: v })]));

    const s = this.adapter.scanState();
    this.scanLine.textContent = !s
      ? ''
      : s.state === 'running'
        ? `Scanning ${s.kind}s… ${s.steps} so far`
        : s.state === 'done'
          ? `Bar scan done: ${s.detail}.`
          : `Bar scan failed: ${s.detail}`;
  }
}
