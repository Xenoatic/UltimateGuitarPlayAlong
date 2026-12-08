// Auto-map (ROADMAP Phase 8): the Sync window's ✨ Auto-map button. Plays the whole video at
// double speed while recording its sound (audio-capture), finds the beats and lines the tab up
// with them (core/auto-map), and saves the result as one take in every-beat mode, so the cleanup,
// smoothing and every edit work on it as on taps. With a map already there, it compares the two
// and asks before replacing yours.

import type { UgAdapter } from '../../adapters/adapter';
import { autoMap, compareDownbeats, envelopeFromBlocks, type TabBeat } from '../../core/auto-map';
import { recomputeAnchors, slotsFor, type SyncMap } from '../../core/syncmap';
import type { AudioCapture } from './audio-capture';
import type { SyncRecorder } from './sync-recorder';
import type { SyncSession } from './sync-session';

/** Listening speeds offered (× the song). 2× is tested (the capture test, Father Christmas); higher is faster but may be less accurate. */
export const AUTO_MAP_RATES = [1, 2, 3, 4] as const;
export type AutoMapRate = (typeof AUTO_MAP_RATES)[number];
const SPEED_WORD: Record<AutoMapRate, string> = { 1: 'normal speed', 2: 'double speed', 3: 'triple speed', 4: '4× speed' };
/**
 * How late the recorded sound is against the video time it is stamped with, in video seconds.
 * 0 until measured against tapped maps (Phase 8, step 7): Auto-map's comparison reports it.
 */
const CAPTURE_LATENCY_SEC = 0;

const fmt = (sec: number): string => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1]! : NaN;
};

export class AutoMapper {
  running = false;
  /** Where messages go (the Sync window sets this). */
  say: (text: string) => void = () => undefined;

  constructor(
    private readonly adapter: UgAdapter,
    private readonly session: SyncSession,
    private readonly recorder: SyncRecorder,
    private readonly capture: AudioCapture,
  ) {}

  stop(): void {
    this.capture.stopRecording();
  }

  async run(rate: AutoMapRate = 2): Promise<void> {
    if (this.running) return;
    if (!this.session.ids) return this.say('Load a video first (Video window).');
    if (this.recorder.isRecording) return this.say('Stop the recording first.');
    this.running = true;
    try {
      await this.runInner(rate);
    } finally {
      this.running = false;
    }
  }

  /** Scans the bars (UG paused first), if they aren't yet. */
  private async scanBars(): Promise<string | null> {
    this.say("✨ Auto-map: scanning the bars first (UG's cursor runs through the song)…");
    await this.adapter.control('pause');
    this.adapter.scan('bar');
    const until = performance.now() + 180_000;
    await new Promise((r) => window.setTimeout(r, 300));
    while (this.adapter.scanState()?.state === 'running' && performance.now() < until) await new Promise((r) => window.setTimeout(r, 250));
    const st = this.adapter.scanState();
    if (this.adapter.timeline()) return null;
    return `the bar scan didn't work${st?.detail ? ` (${st.detail})` : ''}. Turn UG's loop off and try Scan bars (top left).`;
  }

  private async runInner(rate: AutoMapRate): Promise<void> {
    if (!this.adapter.timeline()) {
      const problem = await this.scanBars();
      if (problem) return this.say(`Auto-map: ${problem}`);
    }
    const timeline = this.adapter.timeline()!;
    const slots = slotsFor(timeline, 'beat');
    const tab: TabBeat[] = slots.map((s) => ({ bar: s.bar, beat: s.beat, tSec: s.tSec }));
    const gaps = slots.slice(1).map((s, i) => s.tSec - slots[i]!.tSec).filter((d) => d > 0);
    let expected = median(gaps);
    if (!(expected > 0)) return this.say("Auto-map needs the tab's beats, and this tab has none.");
    // A song speed you set says the recording is faster or slower than the tab.
    const speed = this.session.map?.song.speed;
    if (typeof speed === 'number' && speed > 0) expected /= speed / 100;

    {
      const rec = await this.capture.recordSong(rate, (v, d, muted) =>
        this.say(`✨ Auto-map: listening at ${SPEED_WORD[rate]}${muted ? ', video muted' : ''}… ${fmt(v)} / ${fmt(d)} (■ Stop Auto-map ends early and uses what it heard)`),
      );
      if (typeof rec === 'string') return this.say(`Auto-map: ${rec}`);
      this.say('✨ Auto-map: working it out…');
      await new Promise((r) => window.setTimeout(r, 30)); // let the message show
      const t0 = performance.now();
      const env = envelopeFromBlocks(rec.blocks, rec.durationSec, 0.01, CAPTURE_LATENCY_SEC);
      const result = autoMap(env, tab, expected);
      const ms = Math.round(performance.now() - t0);
      if (!result || result.times.length < 8) return this.say("Auto-map: couldn't find a steady beat in the video's sound. Tap it instead (● Record).");

      const old = this.session.map;
      const base: SyncMap = this.recorder.emptyMap('beat');
      const latencySec = base.offsets.tapLatencyMs / 1000; // the cleanup subtracts it again
      base.takes = [{ bar: tab[0]!.bar, beat: tab[0]!.beat, taps: result.times.map((t) => t + latencySec) }];
      base.sectionBreaks = result.breaks;
      if (result.quietBars.length) base.quietBars = result.quietBars;
      base.notes = `Auto-map ${new Date().toISOString().slice(0, 10)}: ${result.times.length} beats.`;
      base.anchors = recomputeAnchors(base, timeline).anchors;

      const bars = new Set(base.anchors.map((a) => a.bar)).size;
      const bpm = 60 / result.periodSec;
      const pct = Math.round((expected / result.periodSec) * (typeof speed === 'number' ? speed : 100));
      const clarity = result.downbeatContrast > 1 ? 'clear' : result.downbeatContrast > 0.4 ? 'fairly clear' : 'unclear: check bar 1';
      const summary =
        `✨ Auto-map (listened at ${rate}×): ${bars} bars from ${fmt(result.musicStartSec)} to ${fmt(result.musicEndSec)}, ` +
        `${bpm.toFixed(1)} BPM in the video (${pct}% of the tab's tempo), beat 1 ${clarity}${rec.stopped ? ' (stopped early)' : ''}.` +
        (result.breaks.length ? ` ${result.breaks.length} break(s) found (no beats heard): Problem ▶ goes to each, to check beat 1 after it.` : '') +
        (rec.muted ? '' : " (Chrome records nothing from a muted video, so it played out loud.)");
      console.info('[UG Play-Along] Auto-map', { ...result, times: result.times.length, expected, analysisMs: ms, blocks: rec.blocks.length });

      const c = old && old.anchors.length > 0 ? compareDownbeats(base.anchors, old.anchors) : null;
      const report = {
        schema: 'ugpa.automap-report/1', at: new Date().toISOString(), tabId: base.ugTabId, videoId: base.videoId, label: old?.label ?? base.label,
        rate, latencySec: CAPTURE_LATENCY_SEC, expectedBeatSec: expected, analysisMs: ms, stopped: rec.stopped, muted: rec.muted,
        blocks: rec.blocks.map((b) => [r4(b.vSec), r4(b.ctxSec), b.rate, b.paused ? 1 : 0, b.ad ? 1 : 0, b.samples.length, b.sampleRate]),
        env: { stepSec: env.stepSec, flux: Array.from(env.flux, r3), low: Array.from(env.low, r3), chroma: Array.from(env.chroma, (x) => Math.round(x * 100) / 100) },
        result: { ...result, times: result.times.map(r4), beats: result.beats.map(r4) },
        tab: slots.map((s) => [s.bar, s.beat, r4(s.tSec)]),
        // The tab's sung syllables (tab seconds), to test lining up the singing after a break.
        lyrics: this.adapter.lyrics().lines.flatMap((l) => l.syllables.filter((y) => y.sec !== null).map((y) => [r4(y.sec!), y.text])),
        yours: old?.anchors.map((a) => [a.bar, a.beat, r4(a.vSec)]) ?? null,
        auto: base.anchors.map((a) => [a.bar, a.beat, r4(a.vSec)]),
        comparison: c,
      };

      if (old && old.anchors.length > 0) {
        const cmp = c
          ? `Against your map (${c.n} bars): ${c.barShift === 0 ? 'same bar 1' : `its bar 1 is your bar ${1 + c.barShift}`}; ` +
            `Auto-map is ${Math.abs(c.medianMs)} ms ${c.medianMs >= 0 ? 'later' : 'earlier'} on average; apart from that, bars differ by ${c.spreadMs} ms typically, ${Math.round(c.within30 * 100)}% within 30 ms.`
          : "It doesn't overlap your map enough to compare.";
        console.info('[UG Play-Along] Auto-map vs your map', c);
        const replace = window.confirm(`${summary}\n\n${cmp}\n\nReplace your map with Auto-map's? (Undo brings yours back.)`);
        if (replace) await this.session.set(base);
        downloadReport(report); // after the question: a download at the same moment can dismiss it
        return this.say(`${summary} ${cmp} ${replace ? 'Your map was replaced (Undo brings it back).' : 'Your map is unchanged.'} Tell Claude these numbers.`);
      }
      await this.session.set(base);
      downloadReport(report);
      this.say(`${summary} Check it with Preview clicks; if bar 1 is off, use Move (Map chip).`);
    }
  }
}

const r3 = (x: number): number => Math.round(x * 1000) / 1000;
const r4 = (x: number): number => Math.round(x * 10000) / 10000;

/** Downloads what Auto-map heard and found (no sound, only onset strength and times), for Claude to analyse. */
function downloadReport(report: object): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `ugpa-automap-report-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
