// VideoBridge client on the UG page (PRODUCT.md §7.2): answers the YouTube frame's
// hello with a MessageChannel port, then sends commands and fans out events.

import { PROTOCOL_VERSION, isYouTubeOrigin, type ConnectMessage, type HelloMessage, type VideoCommand, type VideoEvent } from '../../shared/protocol';
import { wallNowMs } from '../../shared/clock';

export type ClientEvent = VideoEvent | { t: 'connected' } | { t: 'detached' };

export class VideoClient {
  private port: MessagePort | null = null;
  private frame: HTMLIFrameElement | null = null;
  private readonly listeners = new Set<(event: ClientEvent) => void>();
  /** Wall ms of the last play we sent (so a play we didn't send is known to be yours). */
  lastPlaySentMs = -Infinity;
  /** The video has played at least once in this frame (before that, YouTube hasn't loaded it). */
  private started = false;
  /** A seek asked for before the first play: applied when the video is started. */
  private pendingSeekSec: number | null = null;

  constructor() {
    window.addEventListener('message', this.onWindowMessage);
  }

  /** Points the client at a new player iframe (or none), dropping any old connection. */
  setFrame(frame: HTMLIFrameElement | null): void {
    this.port?.close();
    this.port = null;
    this.frame = frame;
    this.started = false;
    this.pendingSeekSec = null;
    this.emit({ t: 'detached' });
  }

  get connected(): boolean {
    return this.port !== null;
  }

  send(cmd: VideoCommand): void {
    if (cmd.t === 'play') this.lastPlaySentMs = wallNowMs();
    // Before the first play, YouTube's embed has no video loaded, so play and seek on the <video>
    // do nothing: ask YouTube's own player (its IFrame API, enablejsapi=1) instead.
    // YouTube's seekTo *starts* a video that hasn't played yet, so before the first play a seek is
    // only remembered, and the play starts the video there.
    if (!this.started && cmd.t === 'seek') this.pendingSeekSec = Math.max(0, cmd.vSec);
    if (!this.started && cmd.t === 'play') {
      if (this.pendingSeekSec !== null) this.youtube('seekTo', [this.pendingSeekSec, true]);
      else this.youtube('playVideo');
      this.pendingSeekSec = null;
    }
    this.port?.postMessage(cmd);
  }

  /** A command to YouTube's player through its IFrame API message protocol. */
  private youtube(func: string, args: unknown[] = []): void {
    const w = this.frame?.contentWindow;
    if (!w) return;
    w.postMessage(JSON.stringify({ event: 'listening', id: 'ugpa', channel: 'widget' }), 'https://www.youtube.com');
    w.postMessage(JSON.stringify({ event: 'command', func, args, id: 'ugpa', channel: 'widget' }), 'https://www.youtube.com');
  }

  on(listener: (event: ClientEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: ClientEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private readonly onWindowMessage = (e: MessageEvent): void => {
    if (!this.frame || e.source !== this.frame.contentWindow || !isYouTubeOrigin(e.origin)) return;
    const data = e.data as Partial<HelloMessage> | null;
    if (data?.ugpa !== 'hello') return;
    if (data.v !== PROTOCOL_VERSION) {
      this.emit({ t: 'error', detail: `Protocol mismatch (frame v${data.v}, page v${PROTOCOL_VERSION}): reload the extension, then the page.` });
      return;
    }
    const channel = new MessageChannel();
    channel.port1.onmessage = (ev: MessageEvent<VideoEvent>) => {
      if (ev.data.t === 'sample' && !ev.data.paused) {
        this.started = true;
        this.pendingSeekSec = null;
      }
      this.emit(ev.data);
    };
    this.port?.close();
    this.port = channel.port1;
    const connect: ConnectMessage = { ugpa: 'connect', v: PROTOCOL_VERSION };
    (e.source as Window).postMessage(connect, { targetOrigin: e.origin, transfer: [channel.port2] });
    this.emit({ t: 'connected' });
  };
}
