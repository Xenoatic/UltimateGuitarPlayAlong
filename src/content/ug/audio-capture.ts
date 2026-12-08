// The video's sound, recorded from inside the YouTube frame (Auto-map, ROADMAP Phase 8). The
// frame sends mono blocks of ~93 ms at about 11 kHz with the video time; this collects them.
//
// Step 1 of the phase is `test()`: can we record YouTube's sound at all, at 1× and at 2×?

import type { VideoAudioEvent } from '../../shared/protocol';
import type { VideoClient } from './video-client';
import type { VideoState } from './video-state';

const sleep = (ms: number): Promise<void> => new Promise((r) => window.setTimeout(r, ms));

export class AudioCapture {
  private blocks: VideoAudioEvent[] = [];
  private stateOn = false;
  private stateDetail = '';
  /** A capture is running (playback leaves the video alone meanwhile). */
  busy = false;
  private stopAsked = false;
  private ended = false;

  constructor(
    private readonly client: VideoClient,
    private readonly video: VideoState,
  ) {
    client.on((e) => {
      if (e.t === 'audio' && this.busy) this.blocks.push(e);
      else if (e.t === 'status' && e.status === 'ended') this.ended = true;
      else if (e.t === 'captureState') {
        this.stateOn = e.on;
        this.stateDetail = e.detail;
      }
    });
  }

  /** Ends a recordSong early (what was heard so far is kept). */
  stopRecording(): void {
    this.stopAsked = true;
  }

  /**
   * Plays the whole video from the start at `rate` while recording its sound (Auto-map). No pitch
   * correction: plain resampling keeps every onset sharp. Returns the blocks, or why it failed.
   */
  async recordSong(
    rate: number,
    progress: (vSec: number, durationSec: number, muted: boolean) => void,
  ): Promise<{ blocks: VideoAudioEvent[]; durationSec: number; stopped: boolean; muted: boolean } | string> {
    if (this.busy) return 'A capture is already running.';
    const durationSec = this.video.durationSec;
    if (!this.client.connected || !this.video.connected) return 'Load a video first (Video window).';
    if (!durationSec) return "The video's length isn't known yet: play it for a moment, then try again.";
    this.busy = true;
    this.blocks = [];
    this.stopAsked = false;
    this.ended = false;
    this.stateOn = false;
    this.stateDetail = '';
    try {
      this.client.send({ t: 'pause' });
      this.client.send({ t: 'setRate', rate, preservesPitch: false });
      this.client.send({ t: 'seek', vSec: 0 });
      // Muted, if the sound can still be recorded that way (checked below).
      let muted = true;
      this.client.send({ t: 'setMuted', muted: true });
      await sleep(300);
      // 6 kHz of sound per 1× of speed: the song's own frequencies up to ~3 kHz are kept, and the
      // analysis sees the same song-time resolution at any speed.
      this.client.send({ t: 'capture', on: true, sampleRate: 6000 * rate });
      this.client.send({ t: 'play' });
      for (let i = 0; i < 100 && !this.stateOn && !this.stopAsked; i++) {
        if (this.stateDetail) return `Recording the sound failed: ${this.stateDetail}`;
        await sleep(100);
      }
      if (!this.stateOn && !this.stopAsked) return "Recording the sound didn't start (no sound from the video within 10 s).";
      // Is anything coming through while muted? If the first 1.5 s of sound are silent, Chrome
      // doesn't record a muted video: unmute and start again from the beginning.
      for (let i = 0; i < 80 && !this.stopAsked && soundSec(this.blocks) < 1.5; i++) await sleep(100);
      if (!this.stopAsked && levelDb(this.blocks) < -60) {
        muted = false;
        this.client.send({ t: 'setMuted', muted: false });
        this.client.send({ t: 'seek', vSec: 0 });
        await sleep(200);
        this.blocks = [];
      }
      const until = performance.now() + ((durationSec / rate) + 120) * 1000;
      for (;;) {
        await sleep(250);
        const now = this.video.now();
        progress(now?.vSec ?? 0, durationSec, muted);
        if (this.stopAsked || this.ended || (now && now.vSec >= durationSec - 0.3) || performance.now() > until) break;
      }
      return { blocks: this.blocks, durationSec, stopped: this.stopAsked, muted };
    } finally {
      this.client.send({ t: 'capture', on: false });
      this.client.send({ t: 'pause' });
      this.client.send({ t: 'setRate', rate: 1 });
      this.client.send({ t: 'setMuted', muted: false });
      this.busy = false;
    }
  }

  /** Plays 6 s at 1× and 4 s at 2× while recording, and says what came through. */
  async test(): Promise<string> {
    if (this.busy) return 'A capture is already running.';
    if (!this.client.connected || !this.video.connected) return 'Load a video first (Video window).';
    this.busy = true;
    this.blocks = [];
    this.stateOn = false;
    this.stateDetail = '';
    try {
      const now = this.video.now();
      const dur = this.video.durationSec;
      // From the middle of the song (an intro may be quiet), unless you've placed it already.
      if (now && now.vSec < 10 && dur && dur > 60) this.client.send({ t: 'seek', vSec: dur * 0.3 });
      this.client.send({ t: 'setRate', rate: 1 });
      this.client.send({ t: 'capture', on: true });
      this.client.send({ t: 'play' });
      for (let i = 0; i < 40 && !this.stateOn && !this.stateDetail; i++) await sleep(100);
      if (!this.stateOn) return `Audio capture didn't start: ${this.stateDetail || 'no answer from the YouTube frame (reload the extension and the page).'}`;
      const startDetail = this.stateDetail;
      await sleep(6000);
      const split = this.blocks.length;
      this.client.send({ t: 'setRate', rate: 2 });
      await sleep(4000);
      this.client.send({ t: 'capture', on: false });
      this.client.send({ t: 'pause' });
      this.client.send({ t: 'setRate', rate: 1 });
      const a = describe(this.blocks.slice(2, split)); // the first blocks may predate the play
      const b = describe(this.blocks.slice(split + 2));
      const ok = a.ok && b.ok;
      return (
        `Audio capture test: ${ok ? '✓ works' : '✗ problem'} (${startDetail}). ` +
        `At 1×: ${a.text}. At 2×: ${b.text}.` +
        (ok ? ' Tell Claude these numbers.' : ' Tell Claude this line.')
      );
    } finally {
      this.client.send({ t: 'capture', on: false });
      this.busy = false;
    }
  }
}

/** Seconds of sound recorded while the video played. */
function soundSec(blocks: readonly VideoAudioEvent[]): number {
  return blocks.filter((b) => !b.paused && !b.ad).reduce((s, b) => s + b.samples.length / b.sampleRate, 0);
}

/** Level of the sound recorded while the video played, in dB (−120 for none). */
function levelDb(blocks: readonly VideoAudioEvent[]): number {
  let sq = 0;
  let n = 0;
  for (const b of blocks) {
    if (b.paused || b.ad) continue;
    for (const x of b.samples) sq += x * x;
    n += b.samples.length;
  }
  return n ? 10 * Math.log10(sq / n + 1e-12) : -120;
}

/** What a run of blocks holds: seconds of sound, level, how far the video moved, gaps. */
function describe(blocks: VideoAudioEvent[]): { ok: boolean; text: string } {
  const playing = blocks.filter((b) => !b.paused);
  if (playing.length < 3) return { ok: false, text: `only ${playing.length} block(s) of sound arrived` };
  let n = 0;
  let sq = 0;
  let audioSec = 0;
  let gaps = 0;
  for (let i = 0; i < playing.length; i++) {
    const b = playing[i]!;
    for (const x of b.samples) sq += x * x;
    n += b.samples.length;
    const blockSec = b.samples.length / b.sampleRate;
    audioSec += blockSec;
    const next = playing[i + 1];
    if (next && next.ctxSec - b.ctxSec > 1.5 * blockSec) gaps++;
  }
  const db = 10 * Math.log10(sq / Math.max(1, n) + 1e-12);
  const first = playing[0]!;
  const last = playing[playing.length - 1]!;
  const videoSec = last.vSec - first.vSec;
  const audioSpan = last.ctxSec - first.ctxSec;
  const ratio = audioSpan > 0 ? videoSec / audioSpan : 0;
  const silent = db < -60;
  return {
    ok: !silent && gaps === 0,
    text:
      `${audioSec.toFixed(1)} s of sound at ${Math.round(first.sampleRate)} Hz, level ${db.toFixed(0)} dB${silent ? ' (silent!)' : ''}, ` +
      `video moved ${ratio.toFixed(2)}× the audio clock, ${gaps} gap(s)`,
  };
}
