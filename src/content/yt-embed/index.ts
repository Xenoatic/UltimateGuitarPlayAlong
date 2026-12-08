// VideoBridge server inside a youtube.com/embed iframe (PRODUCT.md §7.2, D1).
// The manifest injects this into every YouTube embed on every site, so it stays
// inert unless the embedding page is Ultimate Guitar.

import { eventWallMs, wallNowMs } from '../../shared/clock';
import {
  MAX_RATE,
  MIN_RATE,
  PROTOCOL_VERSION,
  UG_ORIGIN_RE,
  type ConnectMessage,
  type HelloMessage,
  type VideoCommand,
  type VideoEvent,
} from '../../shared/protocol';

const parentOrigin = location.ancestorOrigins?.item(0) ?? null;
if (window !== window.top && parentOrigin !== null && UG_ORIGIN_RE.test(parentOrigin)) {
  startBridge(parentOrigin);
}

function startBridge(parentOrigin: string): void {
  const MEDIA_EVENTS = ['play', 'pause', 'playing', 'waiting', 'seeking', 'seeked', 'ended', 'canplay', 'loadedmetadata'];

  let port: MessagePort | null = null;
  let video: HTMLVideoElement | null = null;
  let desiredRate = 1;
  let desiredPitch = true;
  /** Whether the video was muted before we muted it (null: we haven't). */
  let mutedBefore: boolean | null = null;
  let tapKeyCode: string | null = null;
  let waiting = false;
  let lastStatus = '';
  let lastError = '';

  const send = (event: VideoEvent): void => port?.postMessage(event);

  // --- Handshake: announce ourselves until the UG page hands us a MessagePort.
  const hello = (): void => {
    if (!port) window.parent.postMessage({ ugpa: 'hello', v: PROTOCOL_VERSION } satisfies HelloMessage, parentOrigin);
  };
  hello();
  const helloTimer = window.setInterval(hello, 500);

  window.addEventListener('message', (e) => {
    if (e.source !== window.parent || e.origin !== parentOrigin) return;
    const data = e.data as Partial<ConnectMessage> | null;
    const newPort = e.ports[0];
    if (data?.ugpa !== 'connect' || data.v !== PROTOCOL_VERSION || !newPort) return;
    port?.close();
    port = newPort;
    port.onmessage = (ev: MessageEvent<VideoCommand>) => handle(ev.data);
    window.clearInterval(helloTimer);
    lastStatus = '';
    lastError = '';
    tick();
  });

  // --- Tap keys: while a tap key is configured, YouTube never sees it (Space would
  // toggle play); the press is forwarded with its own timestamp (FR-V6).
  // Registered at document_start, so this runs before YouTube's own key handlers.
  // Escape is forwarded too while tapping, so it can end a recording from the video.
  const onKey = (e: KeyboardEvent): void => {
    if (tapKeyCode === null || (e.code !== tapKeyCode && e.code !== 'Escape')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === 'keydown' && !e.repeat) send({ t: 'key', code: e.code, wallMs: eventWallMs(e) });
  };
  for (const type of ['keydown', 'keyup', 'keypress']) window.addEventListener(type, onKey as EventListener, true);

  // --- The <video> element. YouTube can swap it (e.g. around ads), so re-find it each tick.
  const playerEl = (): HTMLElement | null => document.querySelector<HTMLElement>('.html5-video-player');
  const isAd = (): boolean => playerEl()?.classList.contains('ad-showing') ?? false;

  function applyRate(): void {
    if (!video || isAd()) return;
    if (video.preservesPitch !== desiredPitch) video.preservesPitch = desiredPitch;
    if (video.playbackRate !== desiredRate) video.playbackRate = desiredRate;
  }

  function onMediaEvent(e: Event): void {
    if (e.type === 'waiting') waiting = true;
    if (e.type === 'playing' || e.type === 'canplay' || e.type === 'seeked') waiting = false;
    if (e.type === 'playing' || e.type === 'loadedmetadata') applyRate();
    if (e.type === 'seeked' && video) send({ t: 'seeked', wallMs: wallNowMs(), vSec: video.currentTime });
    if (e.type === 'ended') send({ t: 'status', status: 'ended' });
    sendSample();
  }

  function onRateChange(): void {
    if (!video || isAd()) return;
    if (Math.abs(video.playbackRate - desiredRate) > 1e-9) {
      send({ t: 'foreignRate', rate: video.playbackRate, wallMs: wallNowMs() });
      applyRate();
    }
    sendSample();
  }

  function ensureVideo(): HTMLVideoElement | null {
    const found = document.querySelector<HTMLVideoElement>('video.html5-main-video') ?? document.querySelector('video');
    if (found !== video) {
      if (video) {
        for (const type of MEDIA_EVENTS) video.removeEventListener(type, onMediaEvent);
        video.removeEventListener('ratechange', onRateChange);
      }
      video = found;
      if (video) {
        for (const type of MEDIA_EVENTS) video.addEventListener(type, onMediaEvent);
        video.addEventListener('ratechange', onRateChange);
        applyRate();
      }
    }
    return video;
  }

  function sendSample(): void {
    if (!port || !video) return;
    send({
      t: 'sample',
      wallMs: wallNowMs(),
      vSec: video.currentTime,
      rate: video.playbackRate,
      paused: video.paused,
      buffering: waiting || video.seeking || video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA,
      ad: isAd(),
      durationSec: Number.isFinite(video.duration) ? video.duration : null,
      preservesPitch: video.preservesPitch,
    });
  }

  // YouTube's caption overlay; hidden with a style rule, so the viewer's caption setting is untouched.
  let captionStyle: HTMLStyleElement | null = null;
  function hideCaptions(hide: boolean): void {
    if (hide && !captionStyle) {
      captionStyle = document.createElement('style');
      captionStyle.textContent = '.ytp-caption-window-container, .caption-window { display: none !important; }';
      (document.head ?? document.documentElement).append(captionStyle);
    } else if (!hide && captionStyle) {
      captionStyle.remove();
      captionStyle = null;
    }
  }

  // --- Audio capture (Auto-map, Phase 8): the video's sound through captureStream, mono,
  // downsampled to about 11 kHz, sent in blocks of ~93 ms with the video time.
  let capture: { ctx: AudioContext; node: ScriptProcessorNode; stream: MediaStream; src: MediaStreamAudioSourceNode | null } | null = null;
  const DEFAULT_RATE = 11025;

  function stopCapture(detail: string): void {
    if (capture) {
      capture.node.disconnect();
      capture.src?.disconnect();
      void capture.ctx.close();
      capture = null;
    }
    send({ t: 'captureState', on: false, detail });
  }

  function startCapture(targetRate: number): void {
    if (capture) return;
    const v = ensureVideo();
    const grab = v && (v as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream;
    if (!v || !grab) return send({ t: 'captureState', on: false, detail: v ? 'This browser has no video.captureStream().' : 'No video element yet.' });
    let stream: MediaStream;
    try {
      stream = grab.call(v);
    } catch (err) {
      return send({ t: 'captureState', on: false, detail: `captureStream() failed: ${String(err)}` });
    }
    const ctx = new AudioContext();
    const node = ctx.createScriptProcessor(4096, 2, 1);
    const cap = { ctx, node, stream, src: null as MediaStreamAudioSourceNode | null };
    capture = cap;
    const factor = Math.max(1, Math.round(ctx.sampleRate / targetRate));
    node.onaudioprocess = (e) => {
      const input = e.inputBuffer;
      const chans = Array.from({ length: input.numberOfChannels }, (_, i) => input.getChannelData(i));
      const out = new Float32Array(Math.floor(input.length / factor));
      for (let i = 0; i < out.length; i++) {
        let sum = 0;
        for (let j = i * factor; j < (i + 1) * factor; j++) for (const c of chans) sum += c[j]!;
        out[i] = sum / (factor * chans.length);
      }
      const vid = video;
      const event: VideoEvent = {
        t: 'audio', wallMs: wallNowMs(), vSec: vid?.currentTime ?? 0, rate: vid?.playbackRate ?? 1, paused: vid?.paused ?? true, ad: isAd(),
        ctxSec: e.playbackTime, sampleRate: ctx.sampleRate / factor, samples: out,
      };
      port?.postMessage(event, [out.buffer]);
    };
    node.connect(ctx.destination); // a ScriptProcessor only runs when connected (its output is silence)
    // The stream has an audio track only once the video has sound: connect when it appears.
    const connect = (): boolean => {
      if (cap.src || capture !== cap || stream.getAudioTracks().length === 0) return !!cap.src;
      cap.src = ctx.createMediaStreamSource(stream);
      cap.src.connect(node);
      send({ t: 'captureState', on: true, detail: `capturing at ${ctx.sampleRate} Hz → ${ctx.sampleRate / factor} Hz, audio ${ctx.state}` });
      return true;
    };
    if (!connect()) stream.addEventListener('addtrack', () => connect());
    void ctx.resume().catch(() => undefined);
  }

  function handle(cmd: VideoCommand): void {
    const v = ensureVideo();
    switch (cmd.t) {
      case 'play':
        if (!v || (!v.currentSrc && v.readyState === HTMLMediaElement.HAVE_NOTHING)) {
          // Before the first play the embed hasn't attached a source yet. The page asks YouTube's
          // player to start (IFrame API); if that hasn't worked within a second, press YouTube's
          // big start button (only that one: the control-bar button toggles, and could pause it).
          window.setTimeout(() => {
            const now = ensureVideo();
            if (now && (now.currentSrc || now.readyState > HTMLMediaElement.HAVE_NOTHING)) return;
            // Only while YouTube still shows its start screen: once it is loading, a click would pause it.
            if (!playerEl()?.classList.contains('unstarted-mode')) return;
            const button = document.querySelector<HTMLElement>('.ytp-large-play-button');
            if (button?.checkVisibility()) button.click();
            else send({ t: 'error', detail: "The video didn't start: click it once to load it." });
          }, 1000);
        } else {
          v.play().catch((err: unknown) => {
            send({ t: 'error', detail: `play() was rejected: ${err instanceof Error ? err.name : String(err)}` });
          });
        }
        break;
      case 'pause':
        v?.pause();
        break;
      case 'seek':
        if (v) v.currentTime = Math.max(0, cmd.vSec);
        break;
      case 'setRate':
        desiredRate = Math.min(MAX_RATE, Math.max(MIN_RATE, cmd.rate));
        desiredPitch = cmd.preservesPitch ?? true;
        applyRate();
        break;
      case 'setVolume':
        if (v) v.volume = Math.min(1, Math.max(0, cmd.volume));
        break;
      case 'setMuted':
        if (!v) break;
        if (cmd.muted) {
          mutedBefore ??= v.muted;
          v.muted = true;
        } else if (mutedBefore !== null) {
          v.muted = mutedBefore;
          mutedBefore = null;
        }
        break;
      case 'config':
        tapKeyCode = cmd.tapKeyCode;
        break;
      case 'captions':
        hideCaptions(cmd.hide);
        break;
      case 'capture':
        if (cmd.on) startCapture(cmd.sampleRate ?? DEFAULT_RATE);
        else stopCapture('stopped');
        break;
    }
    sendSample();
  }

  // --- 20 Hz tick: samples, status changes, YouTube error screens.
  function tick(): void {
    ensureVideo();
    if (!port) return;

    const errorEl = document.querySelector<HTMLElement>('.ytp-error');
    const errorText = errorEl?.checkVisibility() ? (errorEl.textContent ?? '').replace(/\s+/g, ' ').trim() : '';
    if (errorText !== lastError) {
      lastError = errorText;
      if (errorText) send({ t: 'error', detail: `YouTube: ${errorText}` });
    }

    // YouTube can reset the rate without a ratechange event (loading a new source resets it to
    // the default): put ours back whenever it differs.
    if (video && !isAd() && Math.abs(video.playbackRate - desiredRate) > 1e-9) onRateChange();

    const status = !video ? 'no-video' : isAd() ? 'ad' : 'ready';
    if (status !== lastStatus) {
      if (lastStatus === 'ad') applyRate();
      lastStatus = status;
      send({ t: 'status', status });
    }
    sendSample();
  }
  window.setInterval(tick, 50);
}
