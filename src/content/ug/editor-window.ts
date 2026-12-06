// Sync editor (FR-E2, FR-E3, FR-E4, FR-T5): the sync map on a video-time axis.
//
// The workflow it is built around: listen → select what's wrong → Fix → listen again.
// Main row: play/pause, back 5 s, previous/next problem, Fix selection, undo/redo, preview clicks.
// "More" row: nudge, punch-in, pin, section break, unsynced, shift all.
//
// Top band: bars as blocks between their anchors, numbered as UG numbers them. Anchor lines are
// coloured by state (green from taps, blue pinned, grey dashed filled in, orange flagged);
// section breaks are purple; unsynced bars greyed. Bottom band: the raw taps. Red line: the video.
// Mouse: click selects a bar, shift-click a range, ctrl-click adds or removes a bar; double-click
// plays from a bar; wheel zooms; drag scrolls. The bar is picked where the button goes down, and
// the view holds still while the button is down.

import type { UgAdapter } from '../../adapters/adapter';
import { recomputeAnchors, type Anchor, type Smoothing, type SyncMapV1 } from '../../core/syncmap';
import { fixBars, nudge, recompute, setPinned, setSmoothing, setUnsynced, shiftAll, toggleSectionBreak, useTaps, type AnchorKey } from '../../core/syncmap-edit';
import type { SyncSession } from './sync-session';
import { FLAG_TEXT, type SyncWindow } from './sync-window';
import { button, h } from './ui/dom';
import { FloatingWindow } from './ui/floating-window';
import type { VideoClient } from './video-client';
import type { VideoState } from './video-state';

const DRAW_MS = 40;
const BAR_BAND = 0.62;
/** While following, the playhead sits this far into the view. */
const FOLLOW_AT = 0.3;
const COLORS = {
  bg: '#16171a',
  blockA: '#24262b',
  blockB: '#2c2f35',
  selected: '#2f4f7a',
  unsynced: 'rgba(120,120,120,.35)',
  grid: '#3a3b40',
  text: '#cfcfcf',
  fit: '#5fd38d',
  pinned: '#5aa9ff',
  inserted: '#9aa0a6',
  flagged: '#f0a040',
  breakLine: '#b07cff',
  tap: '#e8e8e8',
  playhead: '#ff5050',
};

const HELP =
  'How to fix a sync: turn on Preview clicks and play. Where the clicks drift off the beat, select those bars (click, shift-click for a range, ctrl-click to add more) and press Fix selection. ' +
  'Next problem ▶ jumps through the bars the cleanup flagged. If the cleanup moved a line off a tap you trust, select it and press Use my taps. ' +
  'If a whole stretch is wrong, select its first bar and Punch in (under More) to re-tap it.';

const fmtTime = (s: number): string => {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(2).padStart(5, '0')}`;
};

export class EditorWindow {
  readonly win: FloatingWindow;
  private readonly canvas = h('canvas', { className: 'editor-canvas' });
  private readonly info = h('div', { className: 'status' });
  private readonly shiftMs = h('input', { type: 'number', step: '10', value: '0', title: 'Milliseconds to move every bar (negative = earlier)' });
  private readonly playBtn: HTMLButtonElement;
  private readonly followBtn: HTMLButtonElement;
  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;
  private readonly previewBtn: HTMLButtonElement;
  private readonly punchBtn: HTMLButtonElement;
  private readonly moreBtn: HTMLButtonElement;
  private readonly moreRow: HTMLDivElement;
  private readonly smoothing = h('select', { title: 'How much the cleanup evens out your taps: Strong averages ±3 bars, Light ±1 bar, Off puts every line on your tap' },
    h('option', { value: 'strong', textContent: 'Smoothing: strong' }),
    h('option', { value: 'light', textContent: 'Smoothing: light' }),
    h('option', { value: 'off', textContent: 'Smoothing: off' }));
  private viewStart = 0;
  private viewSpan = 30;
  private follow = true;
  private pointerDown = false;
  /** Selected bars (0-based). */
  private sel = new Set<number>();
  /** Where a shift-click range starts. */
  private selAnchor: number | null = null;
  private fitted = '';
  private note = '';

  constructor(
    container: HTMLElement,
    private readonly adapter: UgAdapter,
    private readonly session: SyncSession,
    private readonly video: VideoState,
    private readonly client: VideoClient,
    private readonly syncWindow: SyncWindow,
  ) {
    this.win = new FloatingWindow(container, {
      id: 'editor',
      title: 'Play-Along · Sync editor',
      defaultGeom: () => ({ x: 40, y: Math.max(80, window.innerHeight - 400), w: Math.min(1100, window.innerWidth - 80), h: 340 }),
      minW: 520,
      minH: 240,
    });
    this.shiftMs.style.width = '70px';
    this.playBtn = button('▶ Play', () => this.togglePlay(), 'Play or pause the video');
    this.undoBtn = button('↶ Undo', () => void this.session.undo(), 'Undo the last edit');
    this.redoBtn = button('↷ Redo', () => void this.session.redo(), 'Redo');
    this.previewBtn = button('Preview clicks', () => this.syncWindow.togglePreview(), 'A click at every synced bar over the video: drifting clicks show where the sync is off');
    this.followBtn = button('Follow video', () => this.setFollow(!this.follow), 'Scroll along with the video');
    this.punchBtn = button('Punch in', () => this.punch(), 'Re-tap from the selected bar: the video starts a few seconds before it. Press Stop (or Esc) when done.');
    this.moreBtn = button('More ▾', () => this.toggleMore(), 'Nudge, punch-in, pins, section breaks…');
    const n = (ms: number): HTMLButtonElement =>
      button(`${ms > 0 ? '' : '◀'}${Math.abs(ms)} ms${ms > 0 ? '▶' : ''}`, () => void this.nudgeSel(ms / 1000), `Move the selected bar(s) ${Math.abs(ms)} ms ${ms > 0 ? 'later' : 'earlier'}`);
    this.moreRow = h('div', { className: 'row more', hidden: true },
      n(-50), n(-10), n(10), n(50),
      this.punchBtn,
      button('Pin / unpin', () => void this.togglePin(), 'Pinned bars keep their time when the cleanup re-runs'),
      button('Section break', () => void this.toggleBreak(), 'A new section starts at the selected bar: smoothing never crosses it (use at a real tempo change)'),
      button('Unsynced', () => void this.toggleUnsynced(), "The video won't be steered in the selected bars"),
      h('span', { className: 'k', textContent: 'All bars:' }), this.shiftMs, h('span', { className: 'k', textContent: 'ms' }),
      button('Shift all', () => void this.shiftAllBars(), 'Move every bar by this much (e.g. after tapping consistently early or late)'),
      button('Fit', () => this.fitView(), 'Show the whole map'),
      this.followBtn);

    this.win.body.append(
      h('div', { className: 'hint', textContent: HELP }),
      h('div', { className: 'row' },
        this.playBtn,
        button('↺ 5 s', () => this.seekBy(-5), 'Back 5 seconds'),
        button('▶ From selection', () => this.playSelection(), 'Play from just before the selected bar'),
        button('◀ Problem', () => this.nextProblem(-1), 'Previous flagged bar'),
        button('Problem ▶', () => this.nextProblem(1), 'Next flagged bar: selects it and plays from just before it'),
        button('Fix selection', () => void this.fixSelection(), 'Rebuild the selected bars from the good bars around them'),
        button('Use my taps', () => void this.useMyTaps(), 'Put the selected bars exactly on your taps (for when the cleanup moved them off a tap you trust)'),
        this.smoothing,
        this.undoBtn, this.redoBtn,
        this.previewBtn,
        this.moreBtn),
      this.moreRow,
      this.canvas,
      this.info,
    );
    this.followBtn.classList.add('on');

    this.canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.canvas.addEventListener('dblclick', (e) => {
      const bar = this.barAt(e.offsetX);
      if (bar !== null) this.syncWindow.goToBar(bar);
    });
    session.onChange(() => this.updateButtons());
    this.smoothing.addEventListener('change', () => void this.changeSmoothing());
    syncWindow.onRecordingChange(() => this.updateButtons());
    syncWindow.onPreviewChange(() => this.updateButtons());
    window.setInterval(() => {
      if (this.win.visible) this.draw();
    }, DRAW_MS);
    this.updateButtons();
  }

  init(): Promise<void> {
    return this.win.restore();
  }

  // --- Geometry

  private get map(): SyncMapV1 | null {
    return this.session.map;
  }

  /** Downbeat anchors, by video time. */
  private downbeats(): Anchor[] {
    return (this.map?.anchors ?? []).filter((a) => a.beat === 0).sort((a, b) => a.vSec - b.vSec);
  }

  private x(vSec: number): number {
    return ((vSec - this.viewStart) / this.viewSpan) * this.canvas.clientWidth;
  }

  private tAt(x: number): number {
    return this.viewStart + (x / this.canvas.clientWidth) * this.viewSpan;
  }

  /** The bar whose block contains canvas x. */
  private barAt(x: number): number | null {
    const t = this.tAt(x);
    const d = this.downbeats();
    let found: Anchor | null = null;
    for (const a of d) if (a.vSec <= t) found = a;
    return found ? found.bar : d[0] && t < d[0].vSec ? d[0].bar : null;
  }

  private setFollow(on: boolean): void {
    this.follow = on;
    this.followBtn.classList.toggle('on', on);
  }

  private fitView(): void {
    const d = this.downbeats();
    if (d.length < 2) return;
    const lo = d[0]!.vSec;
    const hi = d[d.length - 1]!.vSec;
    this.viewSpan = Math.max(4, (hi - lo) * 1.04);
    this.viewStart = lo - (hi - lo) * 0.02;
    this.setFollow(false);
  }

  /** Scrolls so a time is in view (not following). */
  private reveal(vSec: number): void {
    const w = this.canvas.clientWidth;
    const x = this.x(vSec);
    if (x < w * 0.1 || x > w * 0.9) this.viewStart = vSec - this.viewSpan * FOLLOW_AT;
  }

  // --- Input

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      this.viewStart += ((e.shiftKey ? e.deltaY : e.deltaX) / this.canvas.clientWidth) * this.viewSpan;
      this.setFollow(false);
    } else {
      // Zoom around the pointer. Following stays on (the playhead keeps its place).
      const t = this.tAt(e.offsetX);
      const f = Math.exp(e.deltaY * 0.0015);
      this.viewSpan = Math.min(1200, Math.max(1, this.viewSpan * f));
      this.viewStart = t - (e.offsetX / this.canvas.clientWidth) * this.viewSpan;
    }
  }

  private onPointerDown(e: PointerEvent): void {
    // Decide the bar now, before anything can move the view.
    const bar = this.barAt(e.offsetX);
    const additive = e.ctrlKey || e.metaKey;
    const range = e.shiftKey;
    const startX = e.clientX;
    const startView = this.viewStart;
    let dragged = false;
    this.pointerDown = true;
    const move = (ev: PointerEvent): void => {
      const dx = ev.clientX - startX;
      if (Math.abs(dx) > 4) dragged = true;
      if (dragged) {
        this.viewStart = startView - (dx / this.canvas.clientWidth) * this.viewSpan;
        this.setFollow(false);
      }
    };
    const up = (): void => {
      this.pointerDown = false;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (dragged || bar === null) return;
      this.select(bar, range, additive);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  private select(bar: number, range: boolean, additive: boolean): void {
    if (range && this.selAnchor !== null) {
      const lo = Math.min(this.selAnchor, bar);
      const hi = Math.max(this.selAnchor, bar);
      if (!additive) this.sel.clear();
      for (let b = lo; b <= hi; b++) this.sel.add(b);
      return;
    }
    if (additive) {
      if (this.sel.has(bar)) this.sel.delete(bar);
      else this.sel.add(bar);
    } else {
      this.sel = new Set([bar]);
    }
    this.selAnchor = bar;
  }

  // --- Transport

  private togglePlay(): void {
    this.client.send({ t: this.video.playing ? 'pause' : 'play' });
    this.playBtn.blur();
  }

  private seekBy(deltaSec: number): void {
    const now = this.video.now();
    if (now) this.client.send({ t: 'seek', vSec: Math.max(0, now.vSec + deltaSec) });
  }

  private firstSelected(): number | null {
    return this.sel.size ? Math.min(...this.sel) : null;
  }

  private playSelection(): void {
    const bar = this.firstSelected();
    if (bar !== null) this.syncWindow.goToBar(bar);
  }

  /** Selects the previous or next flagged bar (from the selection, or the video position) and plays it. */
  private nextProblem(dir: 1 | -1): void {
    const m = this.map;
    if (!m) return;
    const flagged = [...new Set(m.anchors.filter((a) => a.flag).map((a) => a.bar))].sort((a, b) => a - b);
    if (!flagged.length) {
      this.note = 'No flagged bars left. Listen with Preview clicks for anything else that drifts.';
      return;
    }
    let from = this.firstSelected();
    if (from === null) {
      const now = this.video.now();
      from = now ? (this.downbeats().filter((a) => a.vSec <= now.vSec).pop()?.bar ?? -1) : -1;
    }
    const target = dir > 0 ? flagged.find((b) => b > from!) ?? flagged[0]! : [...flagged].reverse().find((b) => b < from!) ?? flagged[flagged.length - 1]!;
    this.sel = new Set([target]);
    this.selAnchor = target;
    const a = m.anchors.find((x) => x.bar === target && x.beat === 0);
    if (a) {
      this.reveal(a.vSec);
      this.setFollow(false);
    }
    this.syncWindow.goToBar(target);
    this.note = `Problem ${flagged.indexOf(target) + 1} of ${flagged.length}.`;
  }

  // --- Edits

  private selectedKeys(): AnchorKey[] {
    if (!this.map || !this.sel.size) return [];
    return this.map.anchors.filter((a) => this.sel.has(a.bar)).map((a) => ({ bar: a.bar, beat: a.beat }));
  }

  private async fixSelection(): Promise<void> {
    const timeline = this.adapter.timeline();
    if (!this.sel.size || !timeline || !this.map) {
      this.note = 'Select the bars that are off first (click, shift-click, ctrl-click).';
      return;
    }
    const bars = [...this.sel];
    let fixed = 0;
    await this.session.edit((m) => {
      const r = fixBars(m, timeline, bars);
      fixed = r.fixed;
      return r.map;
    });
    this.note = fixed ? `Rebuilt ${fixed} anchor(s) from the bars around them. Listen again; Undo if it got worse.` : 'Nothing to fix: needs good bars around the selection.';
  }

  private async useMyTaps(): Promise<void> {
    const keys = this.selectedKeys();
    const timeline = this.adapter.timeline();
    if (!keys.length || !this.map || !timeline) {
      this.note = 'Select the bars to put back on your taps first.';
      return;
    }
    let moved = 0;
    let noTap = 0;
    await this.session.edit((m) => {
      // Maps saved before anchors kept their tap: re-run the cleanup once to fill it in.
      const base = m.anchors.some((a) => a.tapSec === undefined) ? { ...m, anchors: recomputeAnchors(m, timeline).anchors } : m;
      const r = useTaps(base, keys);
      moved = r.moved;
      noTap = r.noTap;
      return r.map;
    });
    this.note = `${moved} line(s) put on your taps${noTap ? `; ${noTap} had no tap (filled in)` : ''}.`;
  }

  private async changeSmoothing(): Promise<void> {
    const timeline = this.adapter.timeline();
    const value = this.smoothing.value as Smoothing;
    this.smoothing.blur();
    if (!this.map || !timeline || (this.map.smoothing ?? 'strong') === value) return;
    await this.session.edit((m) => setSmoothing(m, timeline, value));
    this.note = value === 'off' ? 'Smoothing off: every line is on your tap (missed and double taps are still repaired).' : `Smoothing ${value}: lines re-fitted. Bars you set by hand stay.`;
  }

  private async nudgeSel(deltaSec: number): Promise<void> {
    const keys = this.selectedKeys();
    if (keys.length) await this.session.edit((m) => nudge(m, keys, deltaSec));
  }

  private async togglePin(): Promise<void> {
    const keys = this.selectedKeys();
    const timeline = this.adapter.timeline();
    if (!keys.length || !this.map || !timeline) return;
    const allPinned = this.map.anchors.filter((a) => this.sel.has(a.bar)).every((a) => a.pinned);
    // Unpinning sends the bars back to the fit, so re-run the cleanup at once.
    await this.session.edit((m) => (allPinned ? recompute(setPinned(m, keys, false), timeline) : setPinned(m, keys, true)));
  }

  private async toggleBreak(): Promise<void> {
    const timeline = this.adapter.timeline();
    const bar = this.firstSelected();
    if (bar === null || !timeline) return;
    await this.session.edit((m) => recompute(toggleSectionBreak(m, bar), timeline));
  }

  private async toggleUnsynced(): Promise<void> {
    const bars = [...this.sel];
    if (!bars.length || !this.map) return;
    const allOff = bars.every((b) => this.map!.unsyncedBars.includes(b));
    await this.session.edit((m) => setUnsynced(m, bars, !allOff));
  }

  private async shiftAllBars(): Promise<void> {
    const ms = Number(this.shiftMs.value);
    if (!Number.isFinite(ms) || ms === 0) return;
    await this.session.edit((m) => shiftAll(m, ms / 1000));
    this.shiftMs.value = '0';
  }

  private punch(): void {
    if (this.syncWindow.isRecording) {
      void this.syncWindow.stopRecording();
      return;
    }
    const bar = this.firstSelected();
    if (bar === null) {
      this.note = 'Select the bar to start re-tapping from, then press Punch in.';
      return;
    }
    this.syncWindow.startPunchIn(bar);
  }

  private toggleMore(): void {
    this.moreRow.hidden = !this.moreRow.hidden;
    this.moreBtn.textContent = this.moreRow.hidden ? 'More ▾' : 'More ▴';
  }

  private updateButtons(): void {
    this.smoothing.value = this.map?.smoothing ?? 'strong';
    this.undoBtn.disabled = !this.session.history.canUndo;
    this.redoBtn.disabled = !this.session.history.canRedo;
    const rec = this.syncWindow.isRecording;
    this.punchBtn.textContent = rec ? '■ Stop' : 'Punch in';
    this.punchBtn.classList.toggle('on', rec);
    // While re-tapping, the Stop button must be visible.
    if (rec && this.moreRow.hidden) this.toggleMore();
    this.previewBtn.classList.toggle('on', this.syncWindow.preview.running);
  }

  // --- Drawing

  private draw(): void {
    const c = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth;
    const hgt = c.clientHeight;
    if (w === 0 || hgt === 0) return;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(hgt * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(hgt * dpr);
    }
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = COLORS.bg;
    g.fillRect(0, 0, w, hgt);
    g.font = '11px system-ui, sans-serif';
    g.textBaseline = 'top';

    const playing = this.video.playing;
    this.playBtn.textContent = playing ? '❚❚ Pause' : '▶ Play';

    const m = this.map;
    const now = this.video.now();
    const key = m ? `${m.ugTabId}:${m.videoId}` : '';
    if (m && key !== this.fitted) {
      this.fitted = key;
      this.fitView();
      this.viewSpan = Math.min(this.viewSpan, 30);
      this.setFollow(true);
    }
    // Follow: while playing, scroll smoothly so the playhead stays put; hold still while the
    // mouse button is down so a click lands on the bar under the pointer.
    if (this.follow && now && playing && !this.pointerDown) this.viewStart = now.vSec - this.viewSpan * FOLLOW_AT;

    // Time grid.
    const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120].find((s) => (s / this.viewSpan) * w >= 70) ?? 300;
    g.strokeStyle = COLORS.grid;
    g.fillStyle = '#7c7f86';
    g.lineWidth = 1;
    for (let t = Math.ceil(this.viewStart / step) * step; t < this.viewStart + this.viewSpan; t += step) {
      const x = Math.round(this.x(t)) + 0.5;
      g.beginPath();
      g.moveTo(x, hgt - 14);
      g.lineTo(x, hgt);
      g.stroke();
      g.fillText(fmtTime(t), x + 3, hgt - 13);
    }

    if (!m) {
      g.fillStyle = COLORS.text;
      g.fillText('No sync map for this tab and video: record one in the Sync window.', 10, 10);
      this.info.textContent = '';
      return;
    }

    const barH = Math.round((hgt - 16) * BAR_BAND);
    const tapTop = barH + 6;
    const tapBottom = hgt - 18;
    const d = this.downbeats();
    const unsynced = new Set(m.unsyncedBars);
    const breaks = new Set(m.sectionBreaks);

    // Bar blocks.
    d.forEach((a, i) => {
      const next = d[i + 1];
      const x0 = this.x(a.vSec);
      const x1 = next ? this.x(next.vSec) : x0 + 40;
      if (x1 < 0 || x0 > w) return;
      g.fillStyle = this.sel.has(a.bar) ? COLORS.selected : i % 2 ? COLORS.blockB : COLORS.blockA;
      g.fillRect(x0, 0, x1 - x0, barH);
      if (unsynced.has(a.bar)) {
        g.fillStyle = COLORS.unsynced;
        g.fillRect(x0, 0, x1 - x0, barH);
      }
      if (x1 - x0 > 18) {
        g.fillStyle = COLORS.text;
        g.fillText(String(a.bar + 1), x0 + 3, 3);
      }
    });

    // Anchor lines (beats shorter than downbeats).
    for (const a of m.anchors) {
      const x = Math.round(this.x(a.vSec)) + 0.5;
      if (x < -2 || x > w + 2) continue;
      g.strokeStyle = a.flag ? COLORS.flagged : a.src === 'inserted' ? COLORS.inserted : a.pinned ? COLORS.pinned : COLORS.fit;
      g.lineWidth = a.beat === 0 ? 2 : 1;
      g.setLineDash(a.src === 'inserted' ? [4, 3] : []);
      g.beginPath();
      g.moveTo(x, a.beat === 0 ? 0 : barH * 0.55);
      g.lineTo(x, barH);
      g.stroke();
      if (breaks.has(a.bar) && a.beat === 0) {
        g.strokeStyle = COLORS.breakLine;
        g.lineWidth = 2;
        g.setLineDash([2, 2]);
        g.beginPath();
        g.moveTo(x - 3, 0);
        g.lineTo(x - 3, hgt - 16);
        g.stroke();
      }
    }
    g.setLineDash([]);

    // Raw taps.
    const latency = m.offsets.tapLatencyMs / 1000;
    g.strokeStyle = COLORS.tap;
    g.lineWidth = 1;
    for (const t of m.rawTaps) {
      const x = Math.round(this.x(t.vSec - latency)) + 0.5;
      if (x < 0 || x > w) continue;
      g.beginPath();
      g.moveTo(x, tapTop);
      g.lineTo(x, tapBottom);
      g.stroke();
    }
    g.fillStyle = '#7c7f86';
    g.fillText('your taps', 4, tapTop);

    // Playhead.
    if (now) {
      const x = Math.round(this.x(now.vSec)) + 0.5;
      g.strokeStyle = COLORS.playhead;
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, hgt - 16);
      g.stroke();
    }

    this.info.textContent = this.syncWindow.isRecording ? this.syncWindow.liveText : [this.describeSelection(m), this.note].filter(Boolean).join('  ·  ');
  }

  private describeSelection(m: SyncMapV1): string {
    const bars = [...this.sel].sort((a, b) => a - b);
    if (!bars.length) return 'Nothing selected.';
    if (bars.length > 1) return `${bars.length} bars selected (${bars[0]! + 1}–${bars[bars.length - 1]! + 1}).`;
    const a = m.anchors.find((x) => x.bar === bars[0] && x.beat === 0);
    if (!a) return `Bar ${bars[0]! + 1}: not synced.`;
    const state = [
      a.src === 'inserted' ? 'filled in' : a.pinned ? 'set by hand' : 'from your taps',
      a.flag ? FLAG_TEXT[a.flag] ?? a.flag : '',
      m.sectionBreaks.includes(a.bar) ? 'section starts here' : '',
      m.unsyncedBars.includes(a.bar) ? 'unsynced' : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return `Bar ${a.bar + 1} at ${fmtTime(a.vSec)} · ${state}`;
  }
}
