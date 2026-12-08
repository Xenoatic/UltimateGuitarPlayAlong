/**
 * VideoBridge protocol (PRODUCT.md §7.2), shared by the UG page (client)
 * and the script controlling the YouTube <video> (server).
 *
 * Handshake: the YouTube frame posts HelloMessage to its parent until the parent
 * answers with ConnectMessage, which transfers a MessagePort. All further traffic
 * (VideoCommand → frame, VideoEvent → page) goes over that port.
 */

export const PROTOCOL_VERSION = 1;

export interface HelloMessage {
  ugpa: 'hello';
  v: number;
}

export interface ConnectMessage {
  ugpa: 'connect';
  v: number;
}

export type VideoCommand =
  | { t: 'play' }
  | { t: 'pause' }
  | { t: 'seek'; vSec: number }
  /** preservesPitch defaults to true (Auto-map records at 2× without it: plain resampling keeps onsets sharp). */
  | { t: 'setRate'; rate: number; preservesPitch?: boolean }
  | { t: 'setVolume'; volume: number }
  /** Mute the video (true), or put back how it was before (false). */
  | { t: 'setMuted'; muted: boolean }
  /** Hide YouTube's own captions (while the lyrics window shows the words, FR-L5). */
  | { t: 'captions'; hide: boolean }
  /** tapKeyCode: KeyboardEvent.code to capture and forward (e.g. 'Space'), or null to stop. */
  | { t: 'config'; tapKeyCode: string | null }
  /** Record the video's sound (Auto-map, Phase 8): `audio` events while on. */
  /** sampleRate: about how many samples per second to send (default ~11 kHz). */
  | { t: 'capture'; on: boolean; sampleRate?: number };

/** A block of the video's sound, mono and downsampled (Auto-map, Phase 8). */
export interface VideoAudioEvent {
  t: 'audio';
  /** Wall ms and video time when the block arrived (its last sample is a little earlier: capture latency). */
  wallMs: number;
  vSec: number;
  rate: number;
  paused: boolean;
  /** An ad was showing (its sound isn't the song). */
  ad: boolean;
  /** The audio clock (AudioContext.currentTime) at the block's start, in seconds. */
  ctxSec: number;
  sampleRate: number;
  samples: Float32Array;
}

export interface VideoSampleEvent {
  t: 'sample';
  /** Wall-clock ms when vSec was read (shared/clock.ts). */
  wallMs: number;
  vSec: number;
  rate: number;
  paused: boolean;
  /** Waiting for data or seeking. */
  buffering: boolean;
  ad: boolean;
  durationSec: number | null;
  preservesPitch: boolean;
}

export type VideoEvent =
  | VideoSampleEvent
  | { t: 'status'; status: 'no-video' | 'ready' | 'ad' | 'ended' }
  | { t: 'error'; detail: string }
  /** A tap key pressed while the YouTube frame had focus. */
  | { t: 'key'; code: string; wallMs: number }
  /** YouTube changed the playback rate behind our back; it has been re-applied. */
  | { t: 'foreignRate'; rate: number; wallMs: number }
  | { t: 'seeked'; wallMs: number; vSec: number }
  | VideoAudioEvent
  /** Audio capture started or stopped (or failed: `detail` says why). */
  | { t: 'captureState'; on: boolean; detail: string };

export const YOUTUBE_ORIGINS: readonly string[] = ['https://www.youtube.com', 'https://www.youtube-nocookie.com'];
export const isYouTubeOrigin = (origin: string): boolean => YOUTUBE_ORIGINS.includes(origin);

/** Origins the YouTube frame script will talk to. */
export const UG_ORIGIN_RE = /^https:\/\/([a-z0-9-]+\.)*ultimate-guitar\.com$/;

/** Range of playback rates Chrome plays with audio. */
export const MIN_RATE = 0.0625;
export const MAX_RATE = 16;
