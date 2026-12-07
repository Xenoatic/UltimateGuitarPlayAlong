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
  /**
   * Priming: right after a paused load, YouTube's player is started muted and stopped again at
   * once, so its <video> is loaded and a later play needs no click on the video. `wantPlay`: a
   * play was asked for meanwhile (then it keeps playing, unmuted). `hide`: its samples are
   * hidden until it is paused again, so playback doesn't take it for you starting the video.
   */
  private priming: { untilMs: number; wantPlay: boolean } | null = null;
  private hideUntilPausedMs = 0;
  /**
   * YouTube's player ignores IFrame API commands until its own script has loaded, which is well
   * after our embed script says hello. So commands wait here until the player has answered our
   * "listening" message (asked every 250 ms until it does).
   */
  private apiReady = false;
  private apiQueue: { func: string; args: unknown[] }[] = [];
  private listenTimer = 0;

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
    this.priming = null;
    this.hideUntilPausedMs = 0;
    this.apiReady = false;
    this.apiQueue = [];
    window.clearInterval(this.listenTimer);
    this.listenTimer = 0;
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
    if (this.priming && (cmd.t === 'play' || cmd.t === 'pause')) {
      // Already starting (muted): decide what happens once it has. If it hasn't started within
      // 3 s of a play, priming is given up and the play goes the normal way.
      this.priming.wantPlay = cmd.t === 'play';
      if (cmd.t === 'play') this.priming.untilMs = Math.min(this.priming.untilMs, wallNowMs() + 3000);
      return;
    }
    if (!this.started && cmd.t === 'play') {
      if (this.pendingSeekSec !== null) this.youtube('seekTo', [this.pendingSeekSec, true]);
      else this.youtube('playVideo');
      this.pendingSeekSec = null;
    }
    this.port?.postMessage(cmd);
  }

  /** A command to YouTube's player through its IFrame API message protocol. */
  private youtube(func: string, args: unknown[] = []): void {
    if (!this.apiReady) {
      this.apiQueue.push({ func, args });
      this.listen();
      return;
    }
    this.post({ event: 'command', func, args, id: 'ugpa', channel: 'widget' });
  }

  private post(msg: object): void {
    this.frame?.contentWindow?.postMessage(JSON.stringify(msg), 'https://www.youtube.com');
  }

  /** Says "listening" to YouTube's player until it answers (then it accepts commands). */
  private listen(): void {
    if (this.listenTimer || this.apiReady) return;
    const say = (): void => this.post({ event: 'listening', id: 'ugpa', channel: 'widget' });
    say();
    this.listenTimer = window.setInterval(say, 250);
  }

  /** A message from YouTube's player itself (JSON text): the first one means it is ready. */
  private onPlayerMessage(text: string): void {
    let msg: { event?: unknown } | null = null;
    try {
      msg = JSON.parse(text) as { event?: unknown };
    } catch {
      return;
    }
    if (this.apiReady || typeof msg?.event !== 'string') return;
    this.apiReady = true;
    console.info('[UG Play-Along] YouTube player ready for commands;', this.apiQueue.length, 'queued');
    window.clearInterval(this.listenTimer);
    this.listenTimer = 0;
    const queued = this.apiQueue;
    this.apiQueue = [];
    for (const c of queued) this.youtube(c.func, c.args);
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
    if (typeof e.data === 'string') return this.onPlayerMessage(e.data);
    const data = e.data as Partial<HelloMessage> | null;
    if (data?.ugpa !== 'hello') return;
    if (data.v !== PROTOCOL_VERSION) {
      this.emit({ t: 'error', detail: `Protocol mismatch (frame v${data.v}, page v${PROTOCOL_VERSION}): reload the extension, then the page.` });
      return;
    }
    const channel = new MessageChannel();
    channel.port1.onmessage = (ev: MessageEvent<VideoEvent>) => {
      const e = ev.data;
      if (e.t === 'sample') {
        if (this.priming && !e.paused && !e.ad) {
          this.primed();
          return;
        }
        if (this.priming && wallNowMs() > this.priming.untilMs) this.endPriming();
        if (!e.paused) {
          this.started = true;
          this.pendingSeekSec = null;
        }
        if (this.hideUntilPausedMs) {
          if (e.paused || wallNowMs() > this.hideUntilPausedMs) this.hideUntilPausedMs = 0;
          else return;
        }
      }
      this.emit(e);
    };
    this.port?.close();
    this.port = channel.port1;
    const connect: ConnectMessage = { ugpa: 'connect', v: PROTOCOL_VERSION };
    (e.source as Window).postMessage(connect, { targetOrigin: e.origin, transfer: [channel.port2] });
    this.emit({ t: 'connected' });
    this.prime();
  };

  /** Starts a paused, never-played video muted, to stop it again as soon as it plays (see `priming`). */
  private prime(): void {
    if (this.started || this.priming || !this.frame || /[?&]autoplay=1/.test(this.frame.src)) return;
    // Long enough for a pre-roll ad (it plays muted; the video is stopped once it starts).
    this.priming = { untilMs: wallNowMs() + 60_000, wantPlay: false };
    this.youtube('mute');
    this.youtube('playVideo');
  }

  /** The primed video has started: stop it where it should be, or keep it playing if asked to. */
  private primed(): void {
    const p = this.priming!;
    this.priming = null;
    console.info('[UG Play-Along] video primed', p.wantPlay ? '(keeps playing)' : '(stopped, ready for Play)');
    this.started = true;
    if (p.wantPlay) {
      if (this.pendingSeekSec !== null) this.port?.postMessage({ t: 'seek', vSec: this.pendingSeekSec } satisfies VideoCommand);
    } else {
      this.port?.postMessage({ t: 'pause' } satisfies VideoCommand);
      this.port?.postMessage({ t: 'seek', vSec: this.pendingSeekSec ?? 0 } satisfies VideoCommand);
      this.hideUntilPausedMs = wallNowMs() + 2000;
    }
    this.pendingSeekSec = null;
    this.youtube('unMute');
  }

  /** Priming didn't get the video going: back to starting it on the first play. */
  private endPriming(): void {
    const wantPlay = this.priming?.wantPlay ?? false;
    console.warn("[UG Play-Along] priming didn't start the video; apiReady =", this.apiReady);
    this.priming = null;
    this.youtube('unMute');
    if (wantPlay) this.send({ t: 'play' });
  }
}
