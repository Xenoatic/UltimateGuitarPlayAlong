// Sync window (ROADMAP Phase 3): record taps on downbeats (or beats) while the video plays,
// clean them up (core/tap-cleanup), save the sync map per (UG tab, video), and preview it with
// clicks at the anchor times over the video (FR-E5). Also records punch-ins for the editor.

import type { UgAdapter } from '../../adapters/adapter';
import { fingerprint, fingerprintMatches, recomputeAnchors, slotsFor, SYNCMAP_SCHEMA, tapModeMismatch, type RawTap, type SyncMapV1, type TapMode } from '../../core/syncmap';
import { changeTapMode, punchIn } from '../../core/syncmap-edit';
import { ClickScheduler } from './metronome';
import type { Profiles } from './profiles';
import type { SyncSession } from './sync-session';
import type { TapCapture } from './tap-capture';
import { button, h } from './ui/dom';
import { FloatingWindow } from './ui/floating-window';
import type { VideoClient } from './video-client';
import type { VideoState } from './video-state';

/** Seconds of lead-in when jumping the video to a bar. */
export const LEAD_IN_SEC = 2;

export const FLAG_TEXT: Record<string, string> = {
  missed: 'missed tap: inserted',
  double: 'double tap: one dropped',
  check: 'bar length looks odd: check',
  residual: 'tap far from its neighbours: check',
};

interface Recording {
  taps: RawTap[];
  firstSlot: number;
  mode: TapMode;
  firstBar: number;
  ignored: number;
  /** A punch-in replaces only the bars it covers. */
  punch: boolean;
}

export class SyncWindow {
  readonly win: FloatingWindow;
  private recording: Recording | null = null;
  private prevOnTap: ((wallMs: number) => void) | null = null;
  readonly preview: ClickScheduler;

  private readonly stateLine = h('div', { className: 'hint' });
  private readonly mapLine = h('div', { className: 'status' });
  /** Shown when the taps look like they were made in the other mode. */
  private readonly modeWarn = h('div', { className: 'status warn' });
  private readonly modeFixBtn = button('', () => void this.fixTapMode(), 'Re-read your saved taps in the other mode and rebuild the sync (undoable)');
  private readonly modeFix = h('div', { className: 'row', hidden: true }, this.modeFixBtn);
  private mismatchFor: { map: SyncMapV1 | null; result: ReturnType<typeof tapModeMismatch> } = { map: null, result: null };
  private readonly firstBar = h('input', { type: 'number', min: '1', value: '1', title: 'The bar of your first tap (as UG numbers it)' });
  private readonly mode = h('select', {}, h('option', { value: 'downbeat', textContent: 'Downbeats' }), h('option', { value: 'beat', textContent: 'Every beat' }));
  private readonly speed = h('select', {}, ...[1, 0.9, 0.75, 0.5].map((s) => h('option', { value: String(s), textContent: `${Math.round(s * 100)}%` })));
  private readonly latency = h('input', { type: 'number', step: '5', value: '0', title: "Your tap latency: taps are moved earlier by this much. Saved in the audio setup chosen in the Play window." });
  private readonly recordBtn: HTMLButtonElement;
  private readonly live = h('div', { className: 'bigbar' });
  private readonly flags = h('div', { className: 'flags' });
  private readonly previewBtn: HTMLButtonElement;
  private readonly fromBar = h('input', { type: 'number', min: '1', value: '1' });
  private readonly previewListeners = new Set<() => void>();
  private readonly recordingListeners = new Set<() => void>();

  constructor(
    container: HTMLElement,
    private readonly adapter: UgAdapter,
    private readonly client: VideoClient,
    private readonly video: VideoState,
    private readonly session: SyncSession,
    private readonly tapCapture: TapCapture,
    private readonly profiles: Profiles,
  ) {
    this.win = new FloatingWindow(container, {
      id: 'sync',
      title: 'Play-Along · Sync',
      defaultGeom: () => ({ x: 40, y: 70, w: 460, h: 520 }),
      minW: 340,
      minH: 220,
    });
    this.firstBar.style.width = '64px';
    this.latency.style.width = '64px';
    this.fromBar.style.width = '64px';
    this.recordBtn = button('● Record', () => this.toggleRecord(), 'Start recording, then tap Space on every downbeat while the video plays. Esc or Stop ends it.');
    this.previewBtn = button('Preview clicks', () => this.togglePreview(), 'A click at every synced bar, over the video');
    this.preview = new ClickScheduler({
      now: (wallMs) => {
        const v = this.video.now(wallMs);
        return v ? { pos: v.vSec, rate: v.rate, playing: v.playing, epoch: v.epoch } : null;
      },
      clicksIn: (from, to) => {
        const m = this.session.map;
        if (!m) return [];
        const off = new Set(m.unsyncedBars);
        return m.anchors.filter((a) => a.vSec > from && a.vSec <= to && !off.has(a.bar)).map((a) => ({ sec: a.vSec, accent: a.beat === 0 }));
      },
    });

    this.win.body.append(
      this.stateLine,
      this.mapLine,
      this.modeWarn,
      this.modeFix,
      h('div', { className: 'section', textContent: 'Record' }),
      h('div', { className: 'row' }, h('span', { className: 'k', textContent: 'First tap on bar' }), this.firstBar, this.mode),
      h('div', { className: 'row' }, h('span', { className: 'k', textContent: 'Video speed' }), this.speed, h('span', { className: 'k', textContent: 'Tap latency' }), this.latency, h('span', { className: 'k', textContent: 'ms' })),
      h('div', { className: 'row' }, this.recordBtn),
      this.live,
      h('div', {
        className: 'hint',
        textContent: 'Play the video, then tap Space on beat 1 of every bar from the bar you chose. Skip parts that are hard to tap and come back in on a clear beat 1. Esc or Stop ends the recording.',
      }),
      h('div', { className: 'section', textContent: 'Check' }),
      h('div', { className: 'row' }, this.previewBtn, h('span', { className: 'k', textContent: 'from bar' }), this.fromBar, button('Go', () => this.goToBar(Number(this.fromBar.value) - 1), 'Jump the video to just before this bar and play')),
      h('div', { className: 'row' }, button('Re-run cleanup', () => void this.recompute(), 'Clean up the raw taps again (e.g. after changing the tap latency). Pinned bars stay.')),
      this.flags,
    );

    window.addEventListener('keydown', (e) => {
      if (this.recording && e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        void this.stopRecording();
      }
    }, true);
    client.on((e) => {
      if (e.t !== 'key' || !this.recording) return;
      if (e.code === 'Escape') void this.stopRecording();
      else if (e.code === this.tapCapture.code) this.onTap(e.wallMs);
    });
    session.onChange(() => this.renderFlags());
    window.setInterval(() => this.render(), 250);
  }

  async init(): Promise<void> {
    await this.win.restore();
    const show = (): void => {
      // Don't overwrite the field while it's being typed in.
      if ((this.latency.getRootNode() as Document | ShadowRoot).activeElement !== this.latency) this.latency.value = String(this.profiles.active.tapLatencyMs);
    };
    this.profiles.onChange(show);
    show();
    this.latency.addEventListener('change', () => void this.profiles.update({ tapLatencyMs: Number(this.latency.value) || 0 }));
    await this.session.load();
  }

  get isRecording(): boolean {
    return this.recording !== null;
  }

  get isPunchIn(): boolean {
    return this.recording?.punch ?? false;
  }

  /** Called when a recording or punch-in starts or stops. */
  onRecordingChange(listener: () => void): void {
    this.recordingListeners.add(listener);
  }

  private recordingChanged(): void {
    for (const l of this.recordingListeners) l();
  }

  /** The live recording line (bar counter), or the last result message. */
  get liveText(): string {
    return this.live.textContent ?? '';
  }

  // --- Recording

  private toggleRecord(): void {
    if (this.recording) void this.stopRecording();
    else this.startRecording(Math.max(0, (Number(this.firstBar.value) || 1) - 1), false);
    this.recordBtn.blur();
  }

  /** Re-records from `bar` (0-based): only the bars tapped are replaced (FR-T5). */
  startPunchIn(bar: number): void {
    if (this.recording) return;
    if (!this.session.map) return this.say('Punch-in needs a saved map: record the song first.');
    this.startRecording(bar, true);
  }

  private startRecording(firstBar: number, punch: boolean): void {
    const timeline = this.adapter.timeline();
    if (!this.session.ids || !timeline) return this.say('Needs a scanned tab (UG link → Scan bars) and a loaded video first.');
    const mode = punch ? this.session.map!.tapMode : (this.mode.value as TapMode);
    const bar = Math.min(timeline.bars.length - 1, firstBar);
    const firstSlot = slotsFor(timeline, mode).findIndex((s) => s.bar === bar && s.beat === 0);
    this.recording = { taps: [], firstSlot, mode, firstBar: bar, ignored: 0, punch };
    this.prevOnTap = this.tapCapture.onTap;
    this.tapCapture.onTap = (wallMs) => this.onTap(wallMs);
    this.tapCapture.enabled = true;
    this.client.send({ t: 'config', tapKeyCode: this.tapCapture.code });
    this.client.send({ t: 'setRate', rate: Number(this.speed.value) });
    if (punch) {
      // Start the video a little before the punch-in bar, so the first tap can be on time.
      const a = this.session.map?.anchors.find((x) => x.bar === bar && x.beat === 0);
      if (a) this.client.send({ t: 'seek', vSec: Math.max(0, a.vSec - 2 * LEAD_IN_SEC) });
      this.client.send({ t: 'play' });
    }
    this.recordBtn.textContent = '■ Stop';
    this.recordBtn.classList.add('on');
    this.render();
    this.recordingChanged();
  }

  private onTap(wallMs: number): void {
    const rec = this.recording;
    const timeline = this.adapter.timeline();
    if (!rec || !timeline) return;
    const vSec = this.video.timeAt(wallMs);
    if (vSec === null || !this.video.playing) {
      rec.ignored++;
      return;
    }
    const slot = slotsFor(timeline, rec.mode)[rec.firstSlot + rec.taps.length];
    rec.taps.push({ bar: slot?.bar ?? -1, beat: slot?.beat ?? 0, vSec });
  }

  async stopRecording(): Promise<void> {
    const rec = this.recording;
    this.recording = null;
    this.tapCapture.enabled = false;
    this.tapCapture.onTap = this.prevOnTap;
    this.client.send({ t: 'config', tapKeyCode: null });
    this.client.send({ t: 'setRate', rate: 1 });
    this.recordBtn.textContent = '● Record';
    this.recordBtn.classList.remove('on');
    this.recordingChanged();
    const ids = this.session.ids;
    const timeline = this.adapter.timeline();
    if (!rec || !ids || !timeline) return;
    const ignored = rec.ignored ? ` ${rec.ignored} tap(s) while the video wasn't playing ignored.` : '';

    if (rec.punch) {
      if (rec.taps.length < 2 || !this.session.map) return this.say(`Punch-in: only ${rec.taps.length} tap(s), nothing changed.${ignored}`);
      const r = punchIn(this.session.map, timeline, rec.firstBar, rec.taps.map((t) => t.vSec));
      await this.session.set(r.map);
      return this.say(`Punch-in: ${r.replaced} anchors from bar ${rec.firstBar + 1} replaced and pinned${r.dropped ? `, ${r.dropped} double tap(s) dropped` : ''}.${ignored}`);
    }

    if (rec.taps.length < 4) return this.say(`Only ${rec.taps.length} tap(s): nothing saved. Tap at least 4 bars.${ignored}`);
    const now = new Date().toISOString();
    const old = this.session.map;
    const map: SyncMapV1 = {
      schema: SYNCMAP_SCHEMA,
      ugTabId: ids.tabId,
      ugTabUrl: location.href,
      ugFingerprint: fingerprint(timeline),
      videoId: ids.videoId,
      videoDurationSec: this.video.durationSec,
      isDefault: true,
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
      tapMode: rec.mode,
      firstTapBar: rec.firstBar,
      recordRate: Number(this.speed.value),
      offsets: { tapLatencyMs: Number(this.latency.value) || 0, avOffsetMs: old?.offsets.avOffsetMs ?? 0 },
      rawTaps: rec.taps,
      anchors: [],
      sectionBreaks: [],
      unsyncedBars: [],
      notes: '',
      smoothing: old?.smoothing ?? 'strong',
    };
    const r = recomputeAnchors(map, timeline);
    map.anchors = r.anchors;
    await this.session.set(map);
    this.say(`Saved ${r.anchors.length} anchors.${this.summary(r.dropped, r.overflow)}${ignored}`);
  }

  private summary(dropped: number, overflow: number): string {
    const parts = [dropped ? `${dropped} double tap(s) dropped` : '', overflow ? `${overflow} tap(s) after the last bar ignored` : ''].filter(Boolean);
    return parts.length ? ` ${parts.join('; ')}.` : '';
  }

  private async recompute(): Promise<void> {
    const timeline = this.adapter.timeline();
    const m = this.session.map;
    if (!m || !timeline) return;
    const next: SyncMapV1 = { ...structuredClone(m), offsets: { ...m.offsets, tapLatencyMs: Number(this.latency.value) || 0 } };
    const r = recomputeAnchors(next, timeline);
    next.anchors = r.anchors;
    await this.session.set(next);
    this.say(`Cleaned up again: ${r.anchors.length} anchors.${this.summary(r.dropped, r.overflow)}`);
  }

  /** The tap-mode check for the current map (cached per map object). */
  mismatch(): ReturnType<typeof tapModeMismatch> {
    const m = this.session.map;
    const timeline = this.adapter.timeline();
    if (!m || !timeline) return null;
    if (this.mismatchFor.map !== m) this.mismatchFor = { map: m, result: tapModeMismatch(m, timeline) };
    return this.mismatchFor.result;
  }

  private async fixTapMode(): Promise<void> {
    const timeline = this.adapter.timeline();
    const mm = this.mismatch();
    if (!timeline || !mm) return;
    await this.session.edit((m) => changeTapMode(m, timeline, mm.likely));
    this.mode.value = mm.likely;
    this.say(`Re-read your taps as ${mm.likely === 'beat' ? 'every beat' : 'downbeats'}: ${this.session.map?.anchors.length ?? 0} anchors. (Undo in the editor if it's worse.)`);
  }

  // --- Preview

  onPreviewChange(listener: () => void): void {
    this.previewListeners.add(listener);
  }

  togglePreview(): void {
    if (this.preview.running) this.preview.stop();
    else this.preview.start();
    this.previewBtn.classList.toggle('on', this.preview.running);
    this.previewBtn.blur();
    for (const l of this.previewListeners) l();
  }

  /**
   * Plays the video from one bar before `bar` (from the previous bar's anchor), so there is a
   * run-up to hear the bar arrive. Without a synced previous bar, LEAD_IN_SEC before it.
   */
  goToBar(bar: number): void {
    const downbeats = (this.session.map?.anchors ?? []).filter((x) => x.beat === 0);
    const a = downbeats.find((x) => x.bar === bar);
    if (!a) return this.say(`Bar ${bar + 1} isn't synced.`);
    const prev = downbeats.find((x) => x.bar === bar - 1);
    const from = prev && a.vSec - prev.vSec < 2 * LEAD_IN_SEC ? prev.vSec : a.vSec - LEAD_IN_SEC;
    this.client.send({ t: 'seek', vSec: Math.max(0, from) });
    this.client.send({ t: 'play' });
  }

  // --- Display

  say(text: string): void {
    this.live.textContent = text;
  }

  private render(): void {
    const timeline = this.adapter.timeline();
    const ids = this.session.ids;
    this.stateLine.textContent = [
      timeline ? `Tab: ${timeline.bars.length} bars` : 'Tab: not scanned yet (UG link → Scan bars)',
      ids ? `Video: ${ids.videoId}${this.video.connected ? '' : ' (not connected)'}` : 'Video: none loaded (Video window)',
    ].join(' · ');
    const m = this.session.map;
    if (!m) {
      this.mapLine.textContent = ids ? 'No sync map for this tab and video yet.' : '';
      this.mapLine.className = 'status';
    } else {
      const flagged = m.anchors.filter((a) => a.flag).length;
      const bars = m.anchors.filter((a) => a.beat === 0);
      const stale = timeline && !fingerprintMatches(m, timeline);
      this.mapLine.textContent = stale
        ? "Saved map, but UG's tab has changed since it was made: re-record or check it."
        : `Saved map: bars ${bars.length ? `${bars[0]!.bar + 1}–${bars[bars.length - 1]!.bar + 1}` : '–'}, ${m.anchors.length} anchors, ${flagged} flagged · ${new Date(m.updatedAt).toLocaleString()}`;
      this.mapLine.className = stale ? 'status warn' : flagged ? 'status' : 'status ok';
    }
    const mm = this.mismatch();
    this.modeWarn.textContent = mm
      ? mm.likely === 'beat'
        ? `Your taps look like one per beat, but this sync was saved as "Downbeats" (one tap per bar), so it runs the video at ${mm.stretch.toFixed(2)}× instead of about 1×.`
        : `Your taps look like one per bar, but this sync was saved as "Every beat", so it runs the video at ${mm.stretch.toFixed(2)}× instead of about 1×.`
      : '';
    this.modeWarn.hidden = !mm;
    this.modeFix.hidden = !mm;
    this.modeFixBtn.textContent = mm?.likely === 'beat' ? 'Treat my taps as every beat' : 'Treat my taps as downbeats';
    const rec = this.recording;
    if (rec && timeline) {
      const slots = slotsFor(timeline, rec.mode);
      const next = slots[rec.firstSlot + rec.taps.length];
      this.live.textContent = `● ${rec.punch ? 'Punch-in' : 'Recording'} · ${rec.taps.length} taps · next: ${next ? `bar ${next.bar + 1}${rec.mode === 'beat' ? ` beat ${next.beat + 1}` : ''}` : 'past the end'}${this.video.playing ? '' : ' · video not playing'}`;
    }
  }

  private renderFlags(): void {
    const flagged = (this.session.map?.anchors ?? []).filter((a) => a.flag);
    this.flags.replaceChildren(
      ...(flagged.length ? [h('div', { className: 'section', textContent: `Flagged (${flagged.length})` })] : []),
      ...flagged.slice(0, 40).map((a) =>
        h('div', { className: 'row' },
          button('Go', () => this.goToBar(a.bar), 'Play the video from just before this bar'),
          h('span', { textContent: `Bar ${a.bar + 1}${a.beat ? ` beat ${a.beat + 1}` : ''}: ${FLAG_TEXT[a.flag!] ?? a.flag}` }))),
    );
  }
}
