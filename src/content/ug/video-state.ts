// The video's clock as seen from the UG page: a rolling buffer of the embed's samples
// (PRODUCT.md §6.4), plus an epoch that changes on every seek, play/pause or rate change, so
// click scheduling can start over.

import { SampleBuffer, type VideoClockSample } from '../../core/samples';
import { wallNowMs } from '../../shared/clock';
import type { VideoSampleEvent } from '../../shared/protocol';
import type { VideoClient } from './video-client';

export interface VideoNow {
  vSec: number;
  rate: number;
  playing: boolean;
  epoch: number;
}

export class VideoState {
  private readonly buf = new SampleBuffer(30_000);
  private last: VideoSampleEvent | null = null;
  private epochN = 0;
  private seekedMs = -Infinity;

  constructor(client: VideoClient) {
    client.on((e) => {
      if (e.t === 'seeked') this.seekedMs = e.wallMs;
      if (e.t === 'sample') this.onSample(e);
      else if (e.t === 'seeked' || e.t === 'foreignRate' || e.t === 'connected' || e.t === 'detached') this.bump();
      if (e.t === 'detached') {
        this.buf.clear();
        this.last = null;
        this.seekedMs = -Infinity;
      }
    });
  }

  get connected(): boolean {
    return this.last !== null;
  }

  get durationSec(): number | null {
    return this.last?.durationSec ?? null;
  }

  get epoch(): number {
    return this.epochN;
  }

  /** Video time at a wall time (a tap's timestamp), or null without samples. */
  timeAt(wallMs: number): number | null {
    return this.buf.videoTimeAt(wallMs);
  }

  /** Is the video playing normally (not paused, buffering or in an ad)? */
  get playing(): boolean {
    const s = this.last;
    return !!s && !s.paused && !s.buffering && !s.ad;
  }

  now(wallMs = wallNowMs()): VideoNow | null {
    const s = this.last;
    if (!s) return null;
    const vSec = this.buf.videoTimeAt(wallMs);
    if (vSec === null) return null;
    return { vSec, rate: s.paused ? 0 : s.rate, playing: this.playing, epoch: this.epochN };
  }

  /** The last sample's flags, plus when the video last finished a seek. */
  info(): { paused: boolean; buffering: boolean; ad: boolean; seekedWallMs: number } | null {
    const s = this.last;
    return s ? { paused: s.paused, buffering: s.buffering, ad: s.ad, seekedWallMs: this.seekedMs } : null;
  }

  private bump(): void {
    this.epochN++;
  }

  private onSample(e: VideoSampleEvent): void {
    const prev = this.last;
    if (prev && (prev.paused !== e.paused || prev.rate !== e.rate || prev.buffering !== e.buffering || prev.ad !== e.ad)) this.bump();
    if (prev && !e.paused && !prev.paused) {
      // A jump the embed didn't announce (e.g. YouTube's own seek bar).
      const predicted = prev.vSec + (prev.rate * (e.wallMs - prev.wallMs)) / 1000;
      if (Math.abs(e.vSec - predicted) > 0.25) this.bump();
    }
    this.last = e;
    const s: VideoClockSample = { wallMs: e.wallMs, vSec: e.vSec, rate: e.rate, paused: e.paused };
    this.buf.push(s);
  }
}
