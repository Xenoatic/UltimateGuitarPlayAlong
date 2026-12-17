// Lyrics window (ROADMAP Phase 5a, FR-L1/L4/L5): the UG tab's own lyrics, karaoke style. The
// current line shows `lead` real seconds before it is sung (at any UG speed), syllables light up
// as they are sung, and the next line is shown below. Follows UG's clock (tab time), so it stays
// with the video whenever the video follows UG. YouTube's captions are hidden while it is open.

import type { UgAdapter } from '../../adapters/adapter';
import { lyricsAt, type LyricLine } from '../../core/lyrics';
import { loadJson, saveJson } from '../../shared/storage';
import { button, h } from './ui/dom';
import { FloatingWindow } from './ui/floating-window';
import type { VideoClient } from './video-client';

interface LyricsSettings {
  fontPx: number;
  /** Window background opacity, 0.2–1. */
  opacity: number;
  /** Real seconds a line shows before it is sung (FR-L4). */
  leadSec: number;
  hideCaptions: boolean;
  /** A thin bar under the line, filling as it is sung. */
  progressFill: boolean;
  /** Lyrics timing for every song (ms; positive = earlier). Each song can add its own (Sync → Song settings). */
  offsetMs: number;
}

const KEY = 'settings:lyrics';
const DEFAULTS: LyricsSettings = { fontPx: 28, opacity: 0.9, leadSec: 1, hideCaptions: true, progressFill: true, offsetMs: 0 };

export class LyricsWindow {
  readonly win: FloatingWindow;
  private settings: LyricsSettings = { ...DEFAULTS };
  private readonly section = h('div', { className: 'lyr-section' });
  private readonly current = h('div', { className: 'lyr-line' });
  private readonly fill = h('div', { className: 'lyr-fill' });
  private readonly next = h('div', { className: 'lyr-next' });
  private readonly note = h('div', { className: 'hint' });
  private readonly controls: HTMLDivElement;
  private readonly lead = h('input', { type: 'range', min: '0', max: '3', step: '0.1', title: 'How early each line appears, in real seconds' });
  private readonly leadText = h('span', { className: 'k' });
  private readonly offset = h('input', { type: 'number', step: '10', title: 'Lyrics timing for every song, in ms: positive = earlier. Each song can add its own in Sync → Song settings.' });
  private readonly opacity = h('input', { type: 'range', min: '0.2', max: '1', step: '0.05', title: 'Window background opacity' });
  private readonly captions = h('input', { type: 'checkbox' });
  private readonly fillBox = h('input', { type: 'checkbox' });
  /** What is on screen, to touch the DOM only when it changes. */
  private shown = { current: -2, sung: -1, next: -2 };
  private captionsSent: boolean | null = null;

  constructor(
    container: HTMLElement,
    private readonly adapter: UgAdapter,
    private readonly client: VideoClient,
    /** The song's lyrics timing and delay come from its sync map. */
    private readonly songOffsetMs: () => number,
  ) {
    this.win = new FloatingWindow(container, {
      id: 'lyrics',
      title: 'Play-Along · Lyrics',
      defaultGeom: () => ({ x: Math.max(0, (window.innerWidth - 720) / 2), y: Math.max(0, window.innerHeight - 240), w: 720, h: 210 }),
      minW: 300,
      minH: 120,
    });
    const showControls = button('⚙', () => {
      this.controls.hidden = !this.controls.hidden;
    }, 'Lyrics settings');
    this.controls = h('div', { hidden: true },
      h('div', { className: 'row' },
        h('span', { className: 'k', textContent: 'Text' }),
        button('A−', () => void this.set({ fontPx: Math.max(14, this.settings.fontPx - 2) }), 'Smaller'),
        button('A+', () => void this.set({ fontPx: Math.min(72, this.settings.fontPx + 2) }), 'Bigger'),
        h('span', { className: 'k', textContent: 'Background' }), this.opacity),
      h('div', { className: 'row' }, h('span', { className: 'k', textContent: 'Show lines early by' }), this.lead, this.leadText),
      h('div', { className: 'row' }, h('span', { className: 'k', textContent: 'Timing (all songs)' }), this.offset, h('span', { className: 'k', textContent: 'ms, + = earlier (per song: Sync → Song settings)' })),
      h('div', { className: 'row' },
        h('label', { title: "Hide YouTube's own captions while this window is open" }, this.captions, ' Hide YouTube captions'),
        h('label', { title: 'A bar under the line that fills as it is sung' }, this.fillBox, ' Progress bar')),
    );
    this.win.body.classList.add('lyr-body');
    this.win.body.append(
      h('div', { className: 'lyr-top' }, this.section, showControls),
      this.current,
      this.fill,
      this.next,
      this.note,
      this.controls,
    );
    this.lead.addEventListener('input', () => void this.set({ leadSec: Number(this.lead.value) }));
    this.offset.style.width = '64px';
    this.offset.addEventListener('change', () => void this.set({ offsetMs: Number(this.offset.value) || 0 }));
    this.opacity.addEventListener('input', () => void this.set({ opacity: Number(this.opacity.value) }));
    this.captions.addEventListener('change', () => void this.set({ hideCaptions: this.captions.checked }));
    this.fillBox.addEventListener('change', () => void this.set({ progressFill: this.fillBox.checked }));
    client.on((e) => {
      if (e.t === 'connected') this.captionsSent = null; // a new player: tell it again
    });
    const frame = (): void => {
      this.render();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  async init(): Promise<void> {
    await this.win.restore();
    const saved = await loadJson<Partial<LyricsSettings>>(KEY);
    this.settings = { ...DEFAULTS, ...saved };
    this.applySettings();
  }

  private async set(patch: Partial<LyricsSettings>): Promise<void> {
    this.settings = { ...this.settings, ...patch };
    this.applySettings();
    await saveJson(KEY, this.settings);
  }

  private applySettings(): void {
    const s = this.settings;
    this.lead.value = String(s.leadSec);
    this.leadText.textContent = `${s.leadSec.toFixed(1)} s`;
    this.offset.value = String(s.offsetMs);
    this.opacity.value = String(s.opacity);
    this.captions.checked = s.hideCaptions;
    this.fillBox.checked = s.progressFill;
    this.win.el.style.background = `rgba(30, 31, 34, ${s.opacity})`;
    this.current.style.fontSize = `${s.fontPx}px`;
    this.next.style.fontSize = `${Math.round(s.fontPx * 0.7)}px`;
    this.fill.hidden = !s.progressFill;
  }

  private syncCaptions(): void {
    const want = this.win.visible && this.settings.hideCaptions;
    if (want === this.captionsSent || !this.client.connected) return;
    this.client.send({ t: 'captions', hide: want });
    this.captionsSent = want;
  }

  private render(): void {
    this.syncCaptions();
    if (!this.win.visible) return;
    const ly = this.adapter.lyrics();
    const pos = this.adapter.position();
    if (ly.state !== 'ok' || !pos) {
      this.note.textContent =
        ly.state === 'none' ? "This tab has no lyrics in UG's data." : ly.state === 'waiting' ? "Waiting for the tab's lyrics (reload the page if this stays)." : "Waiting for UG's player.";
      this.showLine(null, 0, null, 0);
      this.section.textContent = '';
      return;
    }
    this.note.textContent = '';
    // Timing offsets are real time; the lyrics are in tab time, which runs at the player's speed.
    const shiftTab = ((this.settings.offsetMs + this.songOffsetMs()) / 1000) * pos.speed;
    const view = lyricsAt(ly.lines, pos.tauSec + shiftTab, this.settings.leadSec * pos.speed);
    const cur = view.current >= 0 ? ly.lines[view.current]! : null;
    const nxt = view.next >= 0 ? ly.lines[view.next]! : null;
    this.section.textContent = (cur ?? nxt)?.section ?? '';
    this.showLine(cur, view.sung, nxt, view.progress);
  }

  private showLine(cur: LyricLine | null, sung: number, nxt: LyricLine | null, progress: number): void {
    const s = this.shown;
    // Lines are told apart by their start time.
    const curIdx = cur ? cur.sec : -1;
    const nextIdx = nxt ? nxt.sec : -1;
    if (curIdx !== s.current || sung !== s.sung) {
      this.current.replaceChildren(
        ...(cur
          ? cur.syllables.map((syl, i) => h('span', { className: i < sung ? 'lyr-sung' : '', textContent: (i > 0 && syl.wordStart ? ' ' : '') + syl.text }))
          : [h('span', { className: 'lyr-rest', textContent: nxt ? '♪' : '' })]),
      );
      s.current = curIdx;
      s.sung = sung;
    }
    if (nextIdx !== s.next) {
      this.next.textContent = nxt ? nxt.syllables.map((syl, i) => (i > 0 && syl.wordStart ? ' ' : '') + syl.text).join('') : '';
      s.next = nextIdx;
    }
    this.fill.style.setProperty('--p', String(cur ? progress : 0));
  }
}
