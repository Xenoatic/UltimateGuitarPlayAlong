// Sync window (ROADMAP Phase 3, 5c; FR-E2–E5, FR-T5): everything for making a map, in one place.
//
// Status strip: UG link (Scan bars), video, map (bundled file / local edits; export, revert).
// Record row: "● Record from bar N" (the first take on a new map, a punch-in on one that has
// bars), tap mode, video speed, tap latency, preview clicks. Then the editor, built around:
// listen → select what's wrong → Fix → listen again. Main row: play/pause, back 5 s,
// previous/next problem, Fix selection, Use my taps, smoothing, undo/redo. "More" row: nudge,
// pin, section break, unsynced, shift all, re-run cleanup, import downbeats or a map, start over,
// diagnostics.
//
// Canvas, top band: bars as blocks between their anchors, numbered as UG numbers them. Anchor lines
// are coloured by state (green from taps, blue pinned, grey dashed filled in, orange flagged);
// section breaks are purple; unsynced bars greyed. Bottom band: the taps of every take. Red line:
// the video. Mouse: click selects a bar, shift-click a range, ctrl-click adds or removes a bar;
// double-click plays from a bar; wheel zooms; drag scrolls. The bar is picked where the button
// goes down, and the view holds still while the button is down.

import type { AudioCapture } from './audio-capture';
import { AUTO_MAP_RATES, type AutoMapper, type AutoMapRate } from './auto-map';
import type { UgAdapter } from '../../adapters/adapter';
import { fingerprintMatches, parseMapFile, parseSyncMap, recomputeAnchors, serializeSyncMap, syncMapFileName, type Anchor, type Smoothing, type SyncMap, type TapMode } from '../../core/syncmap';
import { addBar, barTempo, deleteBars, shiftBeatsFrom, shiftFrom, breakProblems, resolveBreak, firstMapBar, fixBars, moveBars, setTempo, nudge, recompute, setPinned, setSmoothing, setUnsynced, shiftAll, toggleSectionBreak, useTaps, type AnchorKey } from '../../core/syncmap-edit';
import { saveMaps, type MapFolder, type SaveChoice } from './map-folder';
import { SongSettingsPanel } from './song-settings';
import { describeImport, importMapFiles } from './map-import';
import type { MapSource } from './map-store';
import { loadJson, saveJson } from '../../shared/storage';
import type { Profiles } from './profiles';
import { FLAG_TEXT, type SyncRecorder } from './sync-recorder';
import type { SyncSession } from './sync-session';
import { button, h } from './ui/dom';
import { FloatingWindow } from './ui/floating-window';
import type { VideoClient } from './video-client';
import type { VideoState } from './video-state';

const COUNT_IN_KEY = 'settings:countIn';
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

const HELP_NEW =
  'To make a map: Scan bars (UG paused, its loop off), load the video, set the bar of your first tap, press ● Record and tap Space on every beat (or on beat 1 of each bar, if you chose that). Count-in gives you a bar of clicks first. ' +
  'Esc or ■ Stop ends it. You can stop any time and record the rest later from where you stopped.';
const HELP_EDIT =
  'To fix a map: turn on Preview clicks and play. Where the clicks drift, select those bars and press Fix selection, or select the first bad bar and ● Record from it to re-tap. ' +
  'Problem ▶ jumps through the bars the cleanup flagged.';

const SOURCE_TEXT: Record<MapSource, string> = {
  none: 'none yet',
  local: 'saved in this browser only (Export it to keep it in the repo)',
  bundled: 'from the map file',
  edited: 'map file + your edits (Export to update the file)',
  conflict: 'your edits, but the map file has changed since',
};

const fmtTime = (s: number): string => {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(2).padStart(5, '0')}`;
};

export interface SyncWindowDeps {
  adapter: UgAdapter;
  session: SyncSession;
  recorder: SyncRecorder;
  video: VideoState;
  client: VideoClient;
  profiles: Profiles;
  showVideo: () => void;
  showDiagnostics: () => void;
  /** Loads another video of this tab (after importing its map). */
  openVideo: (videoId: string) => void;
  /** The repo's maps/ folder, for one-click saves. */
  mapFolder: MapFolder;
  /** The video's sound (Auto-map, Phase 8). */
  audioCapture: AudioCapture;
  autoMapper: AutoMapper;
}

export class SyncWindow {
  readonly win: FloatingWindow;
  private readonly d: SyncWindowDeps;
  private readonly canvas = h('canvas', { className: 'editor-canvas' });
  private readonly info = h('div', { className: 'status' });
  private readonly help = h('div', { className: 'hint' });

  // Status strip.
  private readonly ugDot = h('span', { className: 'dot', textContent: '●' });
  private readonly ugText = h('span');
  private readonly videoDot = h('span', { className: 'dot', textContent: '●' });
  private readonly videoText = h('span');
  private readonly mapDot = h('span', { className: 'dot', textContent: '●' });
  private readonly mapText = h('span');
  private readonly exportBtn: HTMLButtonElement;
  private readonly saveBtn: HTMLButtonElement;
  private readonly saveMenu: HTMLDivElement;
  private readonly autoMenu: HTMLDivElement;
  private readonly revertBtn: HTMLButtonElement;
  private readonly keepBtn: HTMLButtonElement;
  private readonly importMapFile = h('input', { type: 'file', accept: '.json,application/json', multiple: true, hidden: true });
  private readonly countIn = h('input', { type: 'checkbox' });
  /** "Starts at bar": move the whole map to other bars (taps stay put in the video). */
  private readonly startBar = h('input', { type: 'number', min: '1', title: 'The bar your map starts on. Change it and press Move if you recorded from the wrong bar (e.g. from bar 1 when the song starts at bar 6): your taps stay where they are in the video, only the bar numbers move. Undoable.' });
  private readonly moveWrap: HTMLSpanElement;
  /** Set tempo: a bar range (filled in from the selection) and the BPM. */
  private readonly tempoFrom = h('input', { type: 'number', min: '1', title: 'First bar to set (as UG numbers it). Selecting bars fills it in; type bars before the map (an intro) here.' });
  private readonly tempoTo = h('input', { type: 'number', min: '1', title: 'Last bar to set' });
  private readonly tempoBpm = h('input', { type: 'number', min: '20', max: '400', step: '0.5', title: "Beats per minute, in the bars' own beats. Selecting a bar shows its tempo in the video now." });
  private tempoSelKey = '';

  // Record row.
  private readonly recordBtn: HTMLButtonElement;
  private readonly autoBtn: HTMLButtonElement;
  private readonly fromBar = h('input', { type: 'number', min: '1', value: '1', title: 'The bar of your first tap (as UG numbers it). Selecting a bar below fills it in.' });
  private readonly mode = h('select', { title: 'Tap on beat 1 of every bar, or on every beat. Fixed once the map has bars (Start over to change).' },
    h('option', { value: 'beat', textContent: 'Every beat' }),
    h('option', { value: 'downbeat', textContent: 'Beat 1 of each bar only' }));
  private readonly speed = h('select', { title: 'Video speed while tapping' }, ...[1, 0.9, 0.75, 0.5].map((s) => h('option', { value: String(s), textContent: `${Math.round(s * 100)}%` })));
  private readonly latency = h('input', { type: 'number', step: '5', value: '0', title: 'Your tap latency: taps are moved earlier by this much. Saved in the audio setup (player panel). Re-run cleanup (More) applies a new value to an existing map.' });
  private readonly previewBtn: HTMLButtonElement;
  private readonly modeWarn = h('div', { className: 'status warn', hidden: true });
  /** The break check: shown when Problem ▶ lands on the bar after a break (Auto-map). */
  private readonly breakText = h('span', { className: 'k' });
  private readonly breakRow = h('div', { className: 'status warn', hidden: true });
  /** The bar the break check is about (0-based), or null. */
  private breakBar: number | null = null;
  private readonly modeFixBtn: HTMLButtonElement;
  private readonly modeFixRow: HTMLDivElement;

  // Editor.
  private readonly shiftMs = h('input', { type: 'number', step: '10', value: '0', title: 'Milliseconds to move every bar (negative = earlier)' });
  private readonly importBeatsFile = h('input', { type: 'file', accept: '.txt,.csv,text/plain', hidden: true });
  private readonly playBtn: HTMLButtonElement;
  private readonly followBtn: HTMLButtonElement;
  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;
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
  /** The tap mode select shows a map's mode (not the user's pick). */
  private modeFromMap = false;
  private readonly recordTitle =
    'Tap Space on every beat (or beat 1 of each bar) from this bar. On a map that has bars, this re-taps from the bar on (a punch-in): the video starts a few seconds before it and taps before the bar are skipped. Esc or ■ Stop ends it.';

  constructor(container: HTMLElement, deps: SyncWindowDeps) {
    this.d = deps;
    const { session, recorder } = deps;
    this.win = new FloatingWindow(container, {
      id: 'editor',
      title: 'Play-Along · Sync',
      defaultGeom: () => ({ x: 40, y: Math.max(80, window.innerHeight - 460), w: Math.min(1100, window.innerWidth - 80), h: 420 }),
      minW: 560,
      minH: 300,
    });
    recorder.say = (text) => {
      this.note = text;
    };
    recorder.latencyMs = () => this.d.profiles.active.tapLatencyMs;
    this.fromBar.style.width = '64px';
    this.latency.style.width = '60px';
    this.shiftMs.style.width = '70px';

    this.exportBtn = button('Export', () => this.exportMap(), "Download this map as a .json file: put it in the repo's maps/ folder and commit it");
    this.saveBtn = button('Save to maps/ ▾', () => {
      this.saveMenu.hidden = !this.saveMenu.hidden;
    }, "Write map files straight into the repo's maps/ folder (you pick the folder the first time)");
    const choice = (text: string, c: SaveChoice, title: string): HTMLButtonElement => button(text, () => void this.saveToFolder(c), title);
    this.saveMenu = h('div', { className: 'row', hidden: true },
      h('span', { className: 'k', textContent: 'Save to maps/:' }),
      choice('This map', 'this', "This song and video's map, overwriting its file if it has one"),
      choice('New maps only', 'new', "Every map that has no file in the folder yet; maps already there are left as they are"),
      choice('All maps, overwrite', 'all', 'Every map (all songs, all videos), overwriting the files already there'),
      button('Choose folder…', () => void this.chooseFolder(), "Pick the folder to save into (the repo's maps/ folder)"));
    const speedLabel: Record<AutoMapRate, string> = { 1: '1× (slowest)', 2: '2× (recommended)', 3: '3×', 4: '4× (fastest)' };
    this.autoMenu = h('div', { className: 'row', hidden: true },
      h('span', { className: 'k', textContent: 'Auto-map: listen at' }),
      ...AUTO_MAP_RATES.map((r) =>
        button(speedLabel[r], () => this.startAuto(r), `Plays the whole video at ${r}× while listening: a ${Math.round(4 / r)}-minute wait for a 4-minute song`)),
      h('span', { className: 'k', textContent: "⚠ Above 2× is faster but may give worse results (YouTube can stall, timing gets coarser). If the map sounds off, run it again at 2×." }),
      button('Cancel', () => {
        this.autoMenu.hidden = true;
      }));
    this.revertBtn = button('Use the file', () => void this.revert(), 'Drop your local edits and use the map file (Undo brings them back while the page is open)');
    this.keepBtn = button('Keep mine', () => void session.keepMine(), 'Keep your edits over the changed map file');
    this.startBar.style.width = '52px';
    this.tempoFrom.style.width = '52px';
    this.tempoTo.style.width = '52px';
    this.tempoBpm.style.width = '64px';
    this.tempoBpm.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void this.applyTempo();
    });
    this.moveWrap = h('span', { className: 'chip' }, h('span', { textContent: 'starts at bar' }), this.startBar,
      button('Move', () => void this.moveMap(), 'Move the whole map so it starts at this bar (your taps stay put in the video)'),
      button('+ bar before', () => void this.addOneBar('start'), "Add the tab's bar before the map's first bar, at the first bar's tempo and with its own beats (no tapping). Press again for more. Undoable."),
      button('+ bar after', () => void this.addOneBar('end'), "Add the tab's bar after the map's last bar, at the last bar's tempo (no tapping). Press again for more. Undoable."));
    this.startBar.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void this.moveMap();
    });
    this.recordBtn = button('● Record from bar', () => this.toggleRecord(), this.recordTitle);
    this.autoBtn = button('✨ Auto-map', () => this.toggleAuto(),
      "Makes the whole map from the video's sound: plays it once at double speed (the pitch goes up, that's expected), finds the beats and lines the tab's bars up with them. With a map already there, it compares the two and asks before replacing yours.");
    deps.autoMapper.say = (text) => {
      this.note = text;
    };
    this.previewBtn = button('Preview clicks', () => recorder.togglePreview(), 'A click at every synced bar over the video: drifting clicks show where the sync is off');
    this.modeFixBtn = button('', () => void recorder.fixTapMode(), 'Re-read your saved taps in the other mode and rebuild the sync (undoable)');
    this.modeFixRow = h('div', { className: 'row', hidden: true }, this.modeFixBtn);
    this.playBtn = button('▶ Play', () => this.togglePlay(), 'Play or pause the video');
    this.undoBtn = button('↶ Undo', () => void session.undo(), 'Undo the last edit');
    this.redoBtn = button('↷ Redo', () => void session.redo(), 'Redo');
    this.followBtn = button('Follow video', () => this.setFollow(!this.follow), 'Scroll along with the video');
    this.moreBtn = button('More ▾', () => this.toggleMore(), 'Nudge, pins, section breaks, re-run cleanup, import, start over, diagnostics…');
    const n = (ms: number): HTMLButtonElement =>
      button(`${ms > 0 ? '' : '◀'}${Math.abs(ms)} ms${ms > 0 ? '▶' : ''}`, () => void this.nudgeSel(ms / 1000), `Move the selected bar(s) ${Math.abs(ms)} ms ${ms > 0 ? 'later' : 'earlier'}`);
    this.moreRow = h('div', { className: 'row more', hidden: true },
      n(-50), n(-10), n(10), n(50),
      button('Pin / unpin', () => void this.togglePin(), 'Pinned bars keep their time when the cleanup re-runs'),
      button('Section break', () => void this.toggleBreak(), 'A new section starts at the selected bar: smoothing never crosses it (use at a real tempo change)'),
      button('Unsynced', () => void this.toggleUnsynced(), "The video won't be steered in the selected bars"),
      h('span', { className: 'k', textContent: 'All bars:' }), this.shiftMs, h('span', { className: 'k', textContent: 'ms' }),
      button('Shift all', () => void this.shiftAllBars(), 'Move every bar by this much (e.g. after tapping consistently early or late)'),
      button('Fit', () => this.fitView(), 'Show the whole map'),
      this.followBtn,
      button('Re-run cleanup', () => void recorder.recompute(), 'Clean up all your taps again, with the tap latency above. Pinned bars stay.'),
      button('Import downbeats…', () => this.importBeatsFile.click(), 'Load a text file of downbeat times in video seconds (one per line) as the first take, from the "Record from bar" bar. Replaces the map (undoable).'),
      button('Import maps…', () => this.importMapFile.click(), 'Load map .json files (one or many, any tab: e.g. from the repo, or an Export all file)'),
      button('Start over', () => void recorder.startOver(), 'Clear every take and bar of this map (undoable)'),
      button('Test audio capture', () => void this.testCapture(), 'Auto-map, step 1: plays 10 s of the video (6 s normal, 4 s at double speed) and checks that its sound can be recorded'),
      button('Diagnostics', () => deps.showDiagnostics(), "The UG connection's details and tests (metronome check, control tests, Copy diagnostics)"),
      this.importBeatsFile, this.importMapFile);

    this.breakRow.append(
      this.breakText,
      button('◀ One beat earlier', () => void this.breakFix(-1), 'Beat 1 comes one beat earlier than the click: move the bar lines from here to the end one beat earlier, and play again'),
      button('✓ Beat 1 is right', () => void this.breakFix(0), 'The click lands on beat 1: mark this break as checked'),
      button('One beat later ▶', () => void this.breakFix(1), 'Beat 1 comes one beat later than the click: move the bar lines from here to the end one beat later, and play again'),
      button('▶ Play again', () => this.d.recorder.goToBar(this.breakBar ?? 0), 'Play from the bar before this one'),
      button('Close', () => this.hideBreakCheck()));
    const song = new SongSettingsPanel(session, deps.adapter);
    song.el.hidden = true;
    const songBtn = button('Song settings ▾', () => {
      song.el.hidden = !song.el.hidden;
      songBtn.textContent = song.el.hidden ? 'Song settings ▾' : 'Song settings ▴';
    }, "This song's UG speed, lyrics timing and no-map start (saved in the map)");
    this.win.body.append(
      h('div', { className: 'strip' },
        h('div', { className: 'chip' }, this.ugDot, h('b', { textContent: 'UG' }), this.ugText,
          button('Scan bars', () => deps.adapter.scan('bar'), "Steps UG's cursor through every bar, then puts it back. Pause UG and turn its loop off first.")),
        h('div', { className: 'chip' }, this.videoDot, h('b', { textContent: 'Video' }), this.videoText, button('Show', () => deps.showVideo(), 'Show the video window')),
        h('div', { className: 'chip' }, this.mapDot, h('b', { textContent: 'Map' }), this.mapText, this.moveWrap, this.saveBtn, this.exportBtn, this.keepBtn, this.revertBtn)),
      this.saveMenu,
      this.autoMenu,
      song.el,
      h('div', { className: 'row' },
        this.autoBtn, this.recordBtn, this.fromBar,
        h('span', { className: 'k', textContent: 'Taps on' }), this.mode,
        h('span', { className: 'k', textContent: 'Video speed' }), this.speed,
        h('span', { className: 'k', textContent: 'Tap latency' }), this.latency, h('span', { className: 'k', textContent: 'ms' }),
        h('label', { title: "One bar of clicks before the take, at the song's tempo (UG's tempo × the song speed from Song settings). On a punch-in the clicks line up with the map." }, this.countIn, ' Count-in'),
        this.previewBtn,
        songBtn),
      this.modeWarn,
      this.modeFixRow,
      this.help,
      h('div', { className: 'row' },
        this.playBtn,
        button('↺ 5 s', () => this.seekBy(-5), 'Back 5 seconds'),
        h('span', { className: 'k', textContent: 'From this bar on:' }),
        ...[-50, -10, 10, 50].map((ms) =>
          button(ms < 0 ? `◀${-ms}` : `${ms}▶`, () => void this.shiftFromHere(ms / 1000),
            `Move the bar playing now and every bar after it ${Math.abs(ms)} ms ${ms < 0 ? 'earlier' : 'later'} (no need to select; works while playing). Use when the sync is right up to here and then a little off. Undoable.`)),
        button('▶ From selection', () => this.playSelection(), 'Play from just before the selected bar'),
        button('◀ Problem', () => this.nextProblem(-1), 'Previous flagged bar'),
        button('Problem ▶', () => this.nextProblem(1), 'Next flagged bar: selects it and plays from just before it'),
        button('Fix selection', () => void this.fixSelection(), 'Rebuild the selected bars from the good bars around them'),
        button('Use my taps', () => void this.useMyTaps(), 'Put the selected bars exactly on your taps (for when the cleanup moved them off a tap you trust)'),
        h('span', { className: 'k', textContent: 'Bars' }), this.tempoFrom, h('span', { className: 'k', textContent: '–' }), this.tempoTo,
        this.tempoBpm, h('span', { className: 'k', textContent: 'BPM' }),
        button('Set tempo', () => void this.applyTempo(), 'Lay these bars out at exactly this tempo (pinned). If the map has bars before them, the first bar keeps its place; for an intro before the map, they end where the map starts. Undoable.'),
        button('◀ beat', () => void this.shiftBeats(-1), 'From the selected bar to the end, move every bar line one beat earlier in the video (for a map that slipped a beat, e.g. after a break). Your taps stay; only which beat counts as 1 changes. Undoable.'),
        button('beat ▶', () => void this.shiftBeats(1), 'From the selected bar to the end, move every bar line one beat later in the video (for a map that slipped a beat, e.g. after a break). Your taps stay; only which beat counts as 1 changes. Undoable.'),
        button('Delete', () => void this.deleteSelection(), 'Take the selected bars out of the map, taps and all (Delete key). The video plays them from the bars around them; at the start or end of the map, it carries on at the same tempo.'),
        this.smoothing,
        this.undoBtn, this.redoBtn,
        this.moreBtn),
      this.breakRow,
      this.moreRow,
      this.canvas,
      this.info,
    );
    this.followBtn.classList.add('on');

    this.canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    // Clicking the map focuses it, so the Delete key reaches the window.
    this.canvas.tabIndex = 0;
    this.canvas.addEventListener('pointerdown', () => this.canvas.focus({ preventScroll: true }));
    // Delete key: delete the selected bars (not while typing in a field).
    this.win.el.addEventListener('keydown', (e) => {
      if ((e.key !== 'Delete' && e.key !== 'Backspace') || e.repeat) return;
      const t = e.composedPath()[0];
      if (t instanceof HTMLInputElement || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement) return;
      e.preventDefault();
      e.stopPropagation();
      void this.deleteSelection();
    });
    this.canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.canvas.addEventListener('dblclick', (e) => {
      const bar = this.barAt(e.offsetX);
      if (bar !== null) recorder.goToBar(bar);
    });
    this.smoothing.addEventListener('change', () => void this.changeSmoothing());
    this.latency.addEventListener('change', () => void deps.profiles.update({ tapLatencyMs: Number(this.latency.value) || 0 }));
    this.importBeatsFile.addEventListener('change', () => {
      const file = this.importBeatsFile.files?.[0];
      this.importBeatsFile.value = '';
      if (file) void recorder.importDownbeats(file, this.fromBarIndex());
    });
    this.importMapFile.addEventListener('change', () => {
      const files = [...(this.importMapFile.files ?? [])];
      this.importMapFile.value = '';
      if (files.length) void this.importMaps(files);
    });
    this.countIn.addEventListener('change', () => {
      recorder.countIn = this.countIn.checked;
      void saveJson(COUNT_IN_KEY, this.countIn.checked);
    });
    session.onChange(() => this.updateButtons());
    recorder.onChange(() => this.updateButtons());
    window.setInterval(() => {
      if (this.win.visible) this.draw();
    }, DRAW_MS);
    window.setInterval(() => {
      if (this.win.visible) this.renderStrip();
    }, 250);
    this.updateButtons();
  }

  async init(): Promise<void> {
    await this.win.restore();
    this.countIn.checked = this.d.recorder.countIn = (await loadJson<boolean>(COUNT_IN_KEY)) === true;
    const show = (): void => {
      // Don't overwrite the field while it's being typed in.
      if ((this.latency.getRootNode() as Document | ShadowRoot).activeElement !== this.latency) this.latency.value = String(this.d.profiles.active.tapLatencyMs);
    };
    this.d.profiles.onChange(show);
    show();
    await this.d.session.load();
  }

  // --- Status strip

  private renderStrip(): void {
    const { adapter, session, video } = this.d;
    const timeline = adapter.timeline();
    const scan = adapter.scanState();
    const map = session.map;
    const stale = !!(timeline && map && session.hasMap && !fingerprintMatches(map, timeline));
    let ug: [string, string];
    if (scan?.state === 'running') ug = ['waiting', `scanning… ${scan.steps}`];
    else if (!adapter.position()) ug = ['failed', "UG's player not connected yet (reload the page if this stays)"];
    else if (!timeline) ug = ['warn', 'bars not scanned: pause UG, turn its loop off, then Scan bars'];
    else if (stale) ug = ['warn', `${timeline.bars.length} bars, but UG's tab changed since this map was made: rescan, then check the map`];
    else ug = ['ok', `${timeline.bars.length} bars`];
    this.ugDot.className = `dot ${ug[0]}`;
    this.ugText.textContent = ug[1];

    const ids = session.ids;
    this.videoDot.className = `dot ${!ids ? 'warn' : video.connected ? 'ok' : 'waiting'}`;
    this.videoText.textContent = !ids ? 'none loaded' : `${ids.videoId}${video.connected ? '' : ' (connecting…)'}`;

    const src: MapSource = session.hasMap ? session.source : 'none';
    const flagged = (map?.anchors.filter((a) => a.flag).length ?? 0) + (map ? breakProblems(map).size : 0);
    const bars = (map?.anchors ?? []).filter((a) => a.beat === 0);
    this.mapDot.className = `dot ${src === 'none' ? 'waiting' : src === 'conflict' || flagged ? 'warn' : 'ok'}`;
    const range = bars.length ? `bars ${bars[0]!.bar + 1}–${bars[bars.length - 1]!.bar + 1}${flagged ? `, ${flagged} flagged` : ''} · ` : '';
    const problems = session.store.problems.length ? ` · ${session.store.problems[0]}` : '';
    this.mapText.textContent = `${range}${SOURCE_TEXT[src]}${problems}`;
    this.mapText.title = session.bundled ? `maps/${session.bundled.file}` : '';
    // Record needs the bars (the Scan bars button is in the UG chip above).
    this.recordBtn.disabled = (!timeline && !this.d.recorder.isRecording) || this.d.autoMapper.running;
    this.autoBtn.disabled = this.d.recorder.isRecording && !this.d.autoMapper.running;
    this.recordBtn.title = timeline ? this.recordTitle : 'Scan the bars first (Scan bars, top left)';
    this.exportBtn.hidden = !session.hasMap;
    this.saveBtn.hidden = !this.d.mapFolder.supported;
    this.moveWrap.hidden = !session.hasMap || !timeline || this.d.recorder.isRecording;
    const first = map ? firstMapBar(map) : null;
    if (first !== null && (this.startBar.getRootNode() as ShadowRoot).activeElement !== this.startBar) this.startBar.value = String(first + 1);
    this.keepBtn.hidden = src !== 'conflict';
    this.revertBtn.hidden = !session.bundled || session.source === 'bundled';
  }

  private exportMap(): void {
    const m = this.d.session.map;
    if (!m) return;
    const url = URL.createObjectURL(new Blob([serializeSyncMap(m)], { type: 'application/json' }));
    const name = syncMapFileName(m);
    const link = h('a', { href: url, download: name });
    this.win.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    const file = this.d.session.bundled?.file;
    this.note = `Downloaded ${name}: move it into the repo's maps/ folder${file && file !== name ? ` (and delete the old maps/${file})` : ''}, commit it, then npm run build and ↻ the extension.`;
  }

  /** ✨ Auto-map opens the speed menu; while running, it stops. */
  private toggleAuto(): void {
    const a = this.d.autoMapper;
    if (a.running) {
      a.stop();
      this.refreshAuto();
    } else {
      this.autoMenu.hidden = !this.autoMenu.hidden;
      this.autoBtn.blur();
    }
  }

  private startAuto(rate: AutoMapRate): void {
    this.autoMenu.hidden = true;
    void this.d.autoMapper.run(rate).finally(() => this.refreshAuto());
    this.refreshAuto();
  }

  private refreshAuto(): void {
    const on = this.d.autoMapper.running;
    this.autoBtn.textContent = on ? '■ Stop Auto-map' : '✨ Auto-map';
    this.autoBtn.classList.toggle('on', on);
    this.recordBtn.disabled = on || (!this.d.adapter.timeline() && !this.d.recorder.isRecording);
    this.autoBtn.blur();
  }

  private async testCapture(): Promise<void> {
    this.note = 'Testing audio capture: the video plays for 10 s…';
    this.note = await this.d.audioCapture.test();
  }

  private async saveToFolder(choice: SaveChoice): Promise<void> {
    this.saveMenu.hidden = true;
    this.note = await saveMaps(this.d.mapFolder, this.d.session.store, choice, this.d.session.map);
  }

  private async chooseFolder(): Promise<void> {
    try {
      const dir = await this.d.mapFolder.choose();
      this.note = `Maps will be saved in ${dir.name}/.`;
    } catch (err) {
      this.note = err instanceof DOMException && err.name === 'AbortError' ? 'No folder picked: the old one stays.' : `Couldn't pick the folder: ${String(err)}`;
    }
  }

  /** One map for this tab: the careful single import below. Anything else: bulk import (F11). */
  private async importMaps(files: File[]): Promise<void> {
    if (files.length === 1) {
      let one: SyncMap | null = null;
      try {
        const r = parseMapFile(JSON.parse(await files[0]!.text()));
        if (r.maps.length === 1 && r.problems.length === 0 && r.maps[0]!.ugTabId === this.d.adapter.tabId) one = r.maps[0]!;
      } catch {
        /* reported by the bulk import */
      }
      if (one) return this.importMap(files[0]!);
    }
    const sum = await importMapFiles(files, this.d.session.store);
    this.note = describeImport(sum);
    await this.d.session.load(true);
  }

  private async importMap(file: File): Promise<void> {
    const { session, adapter } = this.d;
    let parsed: ReturnType<typeof parseSyncMap>;
    try {
      parsed = parseSyncMap(JSON.parse(await file.text()));
    } catch (err) {
      this.note = `${file.name} isn't a JSON file (${String(err)}).`;
      return;
    }
    if (!parsed.ok) {
      this.note = `${file.name} isn't a sync map: ${parsed.reason}.`;
      return;
    }
    const m = parsed.map;
    const bars = m.anchors.filter((a) => a.beat === 0).length;
    const what = `${m.label || 'no song name'} · UG tab ${m.ugTabId} · video ${m.videoId} · ${bars} bars${m.notes ? ` · "${m.notes}"` : ''}`;
    // A map only fits the UG tab it was made on.
    if (m.ugTabId !== adapter.tabId) {
      this.note = `Not imported: ${file.name} is for another UG tab (${what}${m.ugTabUrl ? `, ${m.ugTabUrl}` : ''}). Open that tab and import it there.`;
      return;
    }
    const ids = session.ids;
    const tabChanged = (): string => {
      const timeline = adapter.timeline();
      return timeline && !fingerprintMatches(m, timeline) ? " UG's tab has changed since it was made: check it with Preview clicks." : '';
    };
    if (ids && m.videoId === ids.videoId) {
      if (session.hasMap && !window.confirm(`Replace your map for this video with ${file.name}?\n\n${what}\n\n(Undo brings yours back.)`)) return;
      await session.set(m);
      this.note = `Imported ${file.name}: ${what}. Undo brings the old map back.${tabChanged()}`;
      return;
    }
    // Another video of this tab.
    const existing = await session.store.load(m.ugTabId, m.videoId);
    const replace = existing.map && existing.map.anchors.length > 0;
    if (!window.confirm(`${file.name} is for another video of this tab:\n\n${what}\n\n${replace ? 'You already have a map for that video: replace it' : 'Save it'} and load that video?`)) return;
    await session.store.save(m, existing.source === 'bundled' ? 'bundled' : 'none');
    this.d.openVideo(m.videoId);
    this.note = `Imported ${file.name}: ${what}. Loading its video.${tabChanged()}`;
  }

  private async revert(): Promise<void> {
    await this.d.session.revertToBundled();
    this.note = 'Using the map file again (Undo brings your edits back while the page is open).';
  }

  // --- Recording

  private fromBarIndex(): number {
    return Math.max(0, (Number(this.fromBar.value) || 1) - 1);
  }

  private toggleRecord(): void {
    const { recorder } = this.d;
    this.recordBtn.blur();
    if (recorder.isRecording) {
      void recorder.stop();
      return;
    }
    recorder.start(this.fromBarIndex(), { mode: this.mode.value as TapMode, rate: Number(this.speed.value) });
  }

  // --- Geometry

  private get map(): SyncMap | null {
    return this.d.session.map;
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
    } else {
      if (additive) {
        if (this.sel.has(bar)) this.sel.delete(bar);
        else this.sel.add(bar);
      } else {
        this.sel = new Set([bar]);
      }
      this.selAnchor = bar;
    }
    // "Record from bar" follows the selection.
    const first = this.firstSelected();
    if (first !== null && !this.d.recorder.isRecording) this.fromBar.value = String(first + 1);
  }

  // --- Transport

  private togglePlay(): void {
    this.d.client.send({ t: this.d.video.playing ? 'pause' : 'play' });
    this.playBtn.blur();
  }

  private seekBy(deltaSec: number): void {
    const now = this.d.video.now();
    if (now) this.d.client.send({ t: 'seek', vSec: Math.max(0, now.vSec + deltaSec) });
  }

  private firstSelected(): number | null {
    return this.sel.size ? Math.min(...this.sel) : null;
  }

  private playSelection(): void {
    const bar = this.firstSelected();
    if (bar !== null) this.d.recorder.goToBar(bar);
  }

  /** Selects the previous or next flagged bar (from the selection, or the video position) and plays it. */
  private nextProblem(dir: 1 | -1): void {
    const m = this.map;
    if (!m) return;
    const breaks = breakProblems(m);
    const flagged = [...new Set([...m.anchors.filter((a) => a.flag).map((a) => a.bar), ...breaks.keys()])].sort((a, b) => a - b);
    if (!flagged.length) {
      this.note = 'No flagged bars left. Listen with Preview clicks for anything else that drifts.';
      return;
    }
    let from = this.firstSelected();
    if (from === null) {
      const now = this.d.video.now();
      from = now ? (this.downbeats().filter((a) => a.vSec <= now.vSec).pop()?.bar ?? -1) : -1;
    }
    const target = dir > 0 ? flagged.find((b) => b > from!) ?? flagged[0]! : [...flagged].reverse().find((b) => b < from!) ?? flagged[flagged.length - 1]!;
    this.select(target, false, false);
    const a = m.anchors.find((x) => x.bar === target && x.beat === 0);
    if (a) {
      this.reveal(a.vSec);
      this.setFollow(false);
    }
    const flag = m.anchors.find((x) => x.bar === target && x.flag)?.flag;
    if (!flag && breaks.has(target)) this.showBreakCheck(target);
    else this.hideBreakCheck();
    this.d.recorder.goToBar(target);
    const why = flag ? FLAG_TEXT[flag] ?? flag : breaks.get(target);
    this.note = `Problem ${flagged.indexOf(target) + 1} of ${flagged.length}, bar ${target + 1}${why ? `: ${why}` : ''}.`;
  }

  /** Asks whether beat 1 is right after a break, with the preview clicks on to hear it. */
  private showBreakCheck(bar: number, done = ''): void {
    this.breakBar = bar;
    this.breakText.textContent =
      `${done}Bar ${bar + 1} comes after a break. Listen: does the click land on beat 1 (where the bar starts in the song, e.g. the lyric of bar ${bar + 1})?`;
    this.breakRow.hidden = false;
    this.d.recorder.setPreview(true);
  }

  private hideBreakCheck(): void {
    this.breakBar = null;
    this.breakRow.hidden = true;
  }

  /** The break check's answer: −1/+1 moves the bar lines from the break on one beat, 0 = it's right. */
  private async breakFix(dir: -1 | 0 | 1): Promise<void> {
    const bar = this.breakBar;
    const timeline = this.d.adapter.timeline();
    if (bar === null || !timeline || !this.map) return;
    if (dir === 0) {
      await this.d.session.edit((m) => resolveBreak(m, bar));
      this.hideBreakCheck();
      this.note = `Bar ${bar + 1} checked. Problem ▶ goes to the next problem.`;
      return;
    }
    let changed = 0;
    await this.d.session.edit((m) => {
      const r = shiftBeatsFrom(m, timeline, bar, dir);
      changed = r.changed;
      return r.map;
    });
    if (!changed) {
      this.note = `No beats at bar ${bar + 1} or after to move.`;
      return;
    }
    this.showBreakCheck(bar, `Moved one beat ${dir < 0 ? 'earlier' : 'later'} (Undo takes it back). `);
    this.d.recorder.goToBar(bar);
  }

  // --- Edits

  private selectedKeys(): AnchorKey[] {
    if (!this.map || !this.sel.size) return [];
    return this.map.anchors.filter((a) => this.sel.has(a.bar)).map((a) => ({ bar: a.bar, beat: a.beat }));
  }

  private async fixSelection(): Promise<void> {
    const timeline = this.d.adapter.timeline();
    if (!this.sel.size || !timeline || !this.map) {
      this.note = 'Select the bars that are off first (click, shift-click, ctrl-click).';
      return;
    }
    const bars = [...this.sel];
    let fixed = 0;
    await this.d.session.edit((m) => {
      const r = fixBars(m, timeline, bars);
      fixed = r.fixed;
      return r.map;
    });
    this.note = fixed ? `Rebuilt ${fixed} anchor(s) from the bars around them. Listen again; Undo if it got worse.` : 'Nothing to fix: needs good bars around the selection.';
  }

  private async applyTempo(): Promise<void> {
    const timeline = this.d.adapter.timeline();
    const m = this.map;
    const from = Math.round(Number(this.tempoFrom.value)) - 1;
    const to = Math.round(Number(this.tempoTo.value || this.tempoFrom.value)) - 1;
    const bpm = Number(this.tempoBpm.value);
    if (!timeline || !m) return;
    if (!(from >= 0 && to >= from && to < timeline.bars.length)) {
      this.note = `Set the bars first (1–${timeline.bars.length}): select them, or type them in.`;
      return;
    }
    if (!(bpm >= 20 && bpm <= 400)) {
      this.note = 'Type a tempo in BPM (20–400).';
      return;
    }
    let r: ReturnType<typeof setTempo> | null = null;
    await this.d.session.edit((map) => {
      r = setTempo(map, timeline, from, to, bpm);
      return r.map;
    });
    const res = r as ReturnType<typeof setTempo> | null;
    const which = from === to ? `Bar ${from + 1}` : `Bars ${from + 1}–${to + 1}`;
    this.note = !res || !res.set
      ? 'Couldn’t place the bars: the map needs a synced bar next to them.'
      : `${which} set to ${bpm} BPM (pinned), ${res.direction === 'backward' ? `ending where bar ${to + 2} is` : `starting where bar ${from + 1} is`}. Undo puts them back.`;
  }

  private async moveMap(): Promise<void> {
    const timeline = this.d.adapter.timeline();
    const m = this.map;
    const first = m ? firstMapBar(m) : null;
    const to = Math.round(Number(this.startBar.value)) - 1;
    if (!timeline || !m || first === null) return;
    if (!(to >= 0 && to < timeline.bars.length)) {
      this.note = `There is no bar ${to + 1} (the tab has ${timeline.bars.length}).`;
      return;
    }
    if (to === first) {
      this.note = `The map already starts at bar ${to + 1}.`;
      return;
    }
    let dropped = 0;
    await this.d.session.edit((map) => {
      const r = moveBars(map, timeline, to - first);
      dropped = r.dropped;
      return r.map;
    });
    this.sel.clear();
    this.note = `Moved the map: it now starts at bar ${to + 1} (was ${first + 1}).${dropped ? ` ${dropped} line(s) fell off the start of the tab.` : ''} Undo moves it back.`;
  }

  /** Adds one bar before the map's first bar or after its last, at the tempo next to it. */
  private async addOneBar(side: 'start' | 'end'): Promise<void> {
    const timeline = this.d.adapter.timeline();
    if (!timeline || !this.map) return;
    let r: ReturnType<typeof addBar> = null;
    await this.d.session.edit((m) => {
      r = addBar(m, timeline, side);
      return r?.map ?? m;
    });
    const res = r as ReturnType<typeof addBar>;
    this.note = res
      ? `Added bar ${res.bar + 1} ${side === 'start' ? 'before the map' : 'after the map'}, at ${res.bpm.toFixed(1)} BPM. Press again for another; Undo takes it back.`
      : side === 'start'
        ? "Can't add a bar before: the map already starts at the tab's bar 1 (or has fewer than two bars)."
        : "Can't add a bar after: the map already reaches the tab's last bar (or has fewer than two bars).";
  }

  /** Moves the bar lines from the first selected bar on by one beat (one tap). */
  private async shiftBeats(dir: 1 | -1): Promise<void> {
    const timeline = this.d.adapter.timeline();
    if (!this.sel.size || !timeline || !this.map) {
      this.note = 'Select the first bar that is off by a beat (click it), then ◀ beat or beat ▶.';
      return;
    }
    const bar = Math.min(...this.sel);
    let changed = 0;
    await this.d.session.edit((m) => {
      const r = shiftBeatsFrom(m, timeline, bar, dir);
      changed = r.changed;
      return r.map;
    });
    const unit = this.map?.tapMode === 'downbeat' ? 'bar' : 'beat';
    this.note = changed
      ? `From bar ${bar + 1} on, the bar lines moved one ${unit} ${dir > 0 ? 'later' : 'earlier'}. Listen with Preview clicks; press again if needed, Undo to go back.`
      : `No taps at bar ${bar + 1} or after: nothing to move.`;
  }

  private async deleteSelection(): Promise<void> {
    const timeline = this.d.adapter.timeline();
    if (!this.sel.size || !timeline || !this.map) {
      this.note = 'Select the bars to delete first (click, shift-click, ctrl-click).';
      return;
    }
    const bars = [...this.sel].sort((a, b) => a - b);
    let deleted = 0;
    await this.d.session.edit((m) => {
      const r = deleteBars(m, timeline, bars);
      deleted = r.deleted;
      return r.map;
    });
    const which = bars.length === 1 ? `bar ${bars[0]! + 1}` : `bars ${bars[0]! + 1}–${bars[bars.length - 1]! + 1}`;
    this.note = deleted ? `Deleted ${which} (${deleted} line(s)) and their taps. Undo brings them back.` : `Nothing to delete in ${which}.`;
    this.sel.clear();
  }

  private async useMyTaps(): Promise<void> {
    const keys = this.selectedKeys();
    const timeline = this.d.adapter.timeline();
    if (!keys.length || !this.map || !timeline) {
      this.note = 'Select the bars to put back on your taps first.';
      return;
    }
    let moved = 0;
    let noTap = 0;
    await this.d.session.edit((m) => {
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
    const timeline = this.d.adapter.timeline();
    const value = this.smoothing.value as Smoothing;
    this.smoothing.blur();
    if (!this.map || !timeline || this.map.smoothing === value) return;
    await this.d.session.edit((m) => setSmoothing(m, timeline, value));
    this.note = value === 'off' ? 'Smoothing off: every line is on your tap (missed and double taps are still repaired).' : `Smoothing ${value}: lines re-fitted. Bars you set by hand stay.`;
  }

  private async nudgeSel(deltaSec: number): Promise<void> {
    const keys = this.selectedKeys();
    if (keys.length) await this.d.session.edit((m) => nudge(m, keys, deltaSec));
  }

  private async togglePin(): Promise<void> {
    const keys = this.selectedKeys();
    const timeline = this.d.adapter.timeline();
    if (!keys.length || !this.map || !timeline) return;
    const allPinned = this.map.anchors.filter((a) => this.sel.has(a.bar)).every((a) => a.pinned);
    // Unpinning sends the bars back to the fit, so re-run the cleanup at once.
    await this.d.session.edit((m) => (allPinned ? recompute(setPinned(m, keys, false), timeline) : setPinned(m, keys, true)));
  }

  private async toggleBreak(): Promise<void> {
    const timeline = this.d.adapter.timeline();
    const bar = this.firstSelected();
    if (bar === null || !timeline) return;
    await this.d.session.edit((m) => recompute(toggleSectionBreak(m, bar), timeline));
  }

  private async toggleUnsynced(): Promise<void> {
    const bars = [...this.sel];
    if (!bars.length || !this.map) return;
    const allOff = bars.every((b) => this.map!.unsyncedBars.includes(b));
    await this.d.session.edit((m) => setUnsynced(m, bars, !allOff));
  }

  /** Total of the "from this bar on" shifts in a row at the same bar, for the message. */
  private shiftRun: { bar: number; ms: number } | null = null;

  /** Moves the bar at the video's position (or the selected bar, when paused with one) and all after it. */
  private async shiftFromHere(deltaSec: number): Promise<void> {
    if (!this.map) return;
    const now = this.d.video.now();
    const playing = !!now?.playing;
    let bar = playing || this.firstSelected() === null ? (now ? this.downbeats().filter((a) => a.vSec <= now.vSec).pop()?.bar ?? null : null) : this.firstSelected();
    if (bar === null || bar === undefined) {
      this.note = 'Play the video to the bar where it starts to be off (or select it), then press again.';
      return;
    }
    await this.d.session.edit((m) => shiftFrom(m, bar, deltaSec));
    const ms = Math.round(deltaSec * 1000);
    this.shiftRun = this.shiftRun?.bar === bar ? { bar, ms: this.shiftRun.ms + ms } : { bar, ms };
    const total = this.shiftRun.ms;
    this.note = `Bar ${bar + 1} and every bar after it moved ${Math.abs(ms)} ms ${ms < 0 ? 'earlier' : 'later'}` +
      (total !== ms ? ` (${Math.abs(total)} ms ${total < 0 ? 'earlier' : 'later'} in all)` : '') + '. Undo takes it back.';
  }

  private async shiftAllBars(): Promise<void> {
    const ms = Number(this.shiftMs.value);
    if (!Number.isFinite(ms) || ms === 0) return;
    await this.d.session.edit((m) => shiftAll(m, ms / 1000));
    this.shiftMs.value = '0';
  }

  private toggleMore(): void {
    this.moreRow.hidden = !this.moreRow.hidden;
    this.moreBtn.textContent = this.moreRow.hidden ? 'More ▾' : 'More ▴';
  }

  private updateButtons(): void {
    const { session, recorder } = this.d;
    const m = this.map;
    this.smoothing.value = m?.smoothing ?? 'strong';
    this.undoBtn.disabled = !session.history.canUndo;
    this.redoBtn.disabled = !session.history.canRedo;
    const rec = recorder.isRecording;
    this.recordBtn.textContent = rec ? '■ Stop' : '● Record from bar';
    this.recordBtn.classList.toggle('on', rec);
    this.fromBar.disabled = rec;
    // The tap mode belongs to the map once it has bars.
    // The map's mode while it has bars; a new map starts on the default (every beat).
    if (session.hasMap && m) this.mode.value = m.tapMode;
    else if (this.modeFromMap) this.mode.value = 'beat';
    this.modeFromMap = session.hasMap;
    this.mode.disabled = rec || session.hasMap;
    this.previewBtn.classList.toggle('on', recorder.preview.running);
    this.help.textContent = session.hasMap ? HELP_EDIT : HELP_NEW;
    const mm = recorder.mismatch();
    this.modeWarn.hidden = !mm;
    this.modeFixRow.hidden = !mm;
    if (mm) {
      this.modeWarn.textContent = mm.likely === 'beat'
        ? `Your taps look like one per beat, but this map was saved as "Beat 1 of each bar only", so it runs the video at ${mm.stretch.toFixed(2)}× instead of about 1×.`
        : `Your taps look like one per bar, but this map was saved as "Every beat", so it runs the video at ${mm.stretch.toFixed(2)}× instead of about 1×.`;
      this.modeFixBtn.textContent = mm.likely === 'beat' ? 'Treat my taps as every beat' : 'Treat my taps as beat 1 of each bar';
    }
    this.renderStrip();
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

    const playing = this.d.video.playing;
    this.playBtn.textContent = playing ? '❚❚ Pause' : '▶ Play';

    const m = this.map;
    const hasMap = this.d.session.hasMap;
    const now = this.d.video.now();
    const key = m && hasMap ? `${m.ugTabId}:${m.videoId}` : '';
    if (key && key !== this.fitted) {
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

    // Set tempo follows the selection: its bars, and the first bar's tempo now.
    const selBars = [...this.sel].sort((a, b) => a - b);
    const selKey = selBars.join(',');
    if (selKey !== this.tempoSelKey) {
      this.tempoSelKey = selKey;
      if (selBars.length && m) {
        this.tempoFrom.value = String(selBars[0]! + 1);
        this.tempoTo.value = String(selBars[selBars.length - 1]! + 1);
        const timeline = this.d.adapter.timeline();
        const bpm = timeline ? barTempo(m, timeline, selBars[0]!) : null;
        if (bpm) this.tempoBpm.value = String(Math.round(bpm * 10) / 10);
      }
    }
    const live = this.d.recorder.liveText();
    this.info.textContent = live ?? [m && hasMap ? this.describeSelection(m) : '', this.note].filter(Boolean).join('  ·  ');

    if (!m || !hasMap) {
      g.fillStyle = COLORS.text;
      g.fillText('No map for this tab and video yet: see the steps above.', 10, 10);
      this.drawPlayhead(g, now?.vSec ?? null, hgt);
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

    // The taps of every take.
    const latency = m.offsets.tapLatencyMs / 1000;
    g.strokeStyle = COLORS.tap;
    g.lineWidth = 1;
    for (const take of m.takes) {
      for (const t of take.taps) {
        const x = Math.round(this.x(t - latency)) + 0.5;
        if (x < 0 || x > w) continue;
        g.beginPath();
        g.moveTo(x, tapTop);
        g.lineTo(x, tapBottom);
        g.stroke();
      }
    }
    g.fillStyle = '#7c7f86';
    g.fillText('your taps', 4, tapTop);
    this.drawPlayhead(g, now?.vSec ?? null, hgt);
  }

  private drawPlayhead(g: CanvasRenderingContext2D, vSec: number | null, hgt: number): void {
    if (vSec === null) return;
    const x = Math.round(this.x(vSec)) + 0.5;
    g.strokeStyle = COLORS.playhead;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, hgt - 16);
    g.stroke();
  }

  private describeSelection(m: SyncMap): string {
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
