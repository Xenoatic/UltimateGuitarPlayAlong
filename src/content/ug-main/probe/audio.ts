// Records how UG produces sound and keeps time: Web Audio scheduling (source starts
// with when/offset, playbackRate changes, worklets) and <audio>/<video> use. Samples
// every known clock at 10 Hz, so the report shows which clock moves with the cursor.

import type { ProbeState } from './state';
import { round, wrapGetter, wrapMethod, wrapSetter } from './util';

const SAMPLE_INTERVAL_MS = 100;
const SAMPLE_CAP = 18_000; // 30 minutes

export interface AudioRecorder {
  describe(): unknown;
}

export function installAudioHooks(state: ProbeState): AudioRecorder {
  const contexts: BaseAudioContext[] = [];
  const media: HTMLMediaElement[] = [];
  const rateParams = new WeakSet<AudioParam>();

  const audioEvent = (kind: string, data: Record<string, unknown>): void => {
    state.counts.audioEvents++;
    state.record(state.audioEvents, kind, data);
  };
  const mediaEvent = (kind: string, data: Record<string, unknown>): void => {
    state.counts.mediaEvents++;
    state.record(state.mediaEvents, kind, data);
  };

  const ctxId = (ctx: BaseAudioContext): number => {
    let i = contexts.indexOf(ctx);
    if (i < 0) {
      i = contexts.push(ctx) - 1;
      state.counts.audioContexts = contexts.length;
      audioEvent('context.seen', {
        ctx: i,
        type: ctx.constructor.name,
        sampleRate: ctx.sampleRate,
        state: ctx.state,
        baseLatency: (ctx as AudioContext).baseLatency,
        outputLatency: (ctx as AudioContext).outputLatency,
      });
    }
    return i;
  };

  const mediaSummary = (m: HTMLMediaElement): Record<string, unknown> => ({
    src: (m.currentSrc || m.src || '').slice(0, 300),
    currentTime: round(m.currentTime),
    paused: m.paused,
    rate: m.playbackRate,
    preservesPitch: m.preservesPitch,
    volume: m.volume,
    muted: m.muted,
    inDom: m.isConnected,
  });

  const mediaId = (m: HTMLMediaElement): number => {
    let i = media.indexOf(m);
    if (i < 0) {
      i = media.push(m) - 1;
      state.counts.mediaElements = media.length;
      mediaEvent('media.seen', { media: i, tag: m.tagName, ...mediaSummary(m) });
      for (const type of ['play', 'pause', 'seeked', 'ratechange', 'ended', 'volumechange']) {
        m.addEventListener(type, () => mediaEvent(`media.event.${type}`, { media: i, ...mediaSummary(m) }));
      }
    }
    return i;
  };

  // --- Web Audio
  const onSourceStart = (self: unknown, args: unknown[]): void => {
    const node = self as AudioScheduledSourceNode;
    const ctx = node.context;
    const data: Record<string, unknown> = { ctx: ctxId(ctx), ctxTime: round(ctx.currentTime), when: args[0], offset: args[1], duration: args[2] };
    if (node instanceof AudioBufferSourceNode) {
      Object.assign(data, {
        bufferDuration: node.buffer ? round(node.buffer.duration) : null,
        bufferChannels: node.buffer?.numberOfChannels ?? null,
        loop: node.loop,
        loopStart: node.loopStart,
        loopEnd: node.loopEnd,
        playbackRate: node.playbackRate.value,
      });
    }
    audioEvent(`${node.constructor.name}.start`, data);
  };
  wrapMethod(AudioBufferSourceNode.prototype, 'start', { before: onSourceStart });
  wrapMethod(AudioScheduledSourceNode.prototype, 'start', { before: onSourceStart });
  const onSourceStop = (self: unknown, args: unknown[]): void => {
    const node = self as AudioScheduledSourceNode;
    audioEvent(`${node.constructor.name}.stop`, { ctx: ctxId(node.context), ctxTime: round(node.context.currentTime), when: args[0] });
  };
  wrapMethod(AudioBufferSourceNode.prototype, 'stop', { before: onSourceStop });
  wrapMethod(AudioScheduledSourceNode.prototype, 'stop', { before: onSourceStop });

  // playbackRate of buffer sources: tag the AudioParam when it is read, log when it is set.
  wrapGetter(AudioBufferSourceNode.prototype, 'playbackRate', (_self, param) => rateParams.add(param as AudioParam));
  const onRateParam = (kind: string) => (self: unknown, args: unknown[]): void => {
    if (rateParams.has(self as AudioParam)) audioEvent(`bufferSource.playbackRate.${kind}`, { args });
  };
  wrapSetter(AudioParam.prototype, 'value', (self, value) => onRateParam('value')(self, [value]));
  for (const method of ['setValueAtTime', 'linearRampToValueAtTime', 'exponentialRampToValueAtTime', 'setTargetAtTime']) {
    wrapMethod(AudioParam.prototype, method, { before: onRateParam(method) });
  }

  wrapMethod(BaseAudioContext.prototype, 'decodeAudioData', {
    after: (self, args, result) => {
      const ctx = self as BaseAudioContext;
      const input = args[0] as ArrayBuffer | undefined;
      void (result as Promise<AudioBuffer>)?.then?.((buf) =>
        audioEvent('decodeAudioData', { ctx: ctxId(ctx), inputBytes: input?.byteLength, duration: round(buf.duration), channels: buf.numberOfChannels, sampleRate: buf.sampleRate }),
      );
    },
  });
  wrapMethod(BaseAudioContext.prototype, 'createMediaElementSource', {
    before: (self, args) => audioEvent('createMediaElementSource', { ctx: ctxId(self as BaseAudioContext), media: mediaId(args[0] as HTMLMediaElement) }),
  });
  wrapMethod(BaseAudioContext.prototype, 'createScriptProcessor', {
    before: (self, args) => audioEvent('createScriptProcessor', { ctx: ctxId(self as BaseAudioContext), bufferSize: args[0] }),
  });
  for (const method of ['resume', 'suspend', 'close']) {
    wrapMethod(AudioContext.prototype, method, {
      before: (self) => {
        const ctx = self as AudioContext;
        audioEvent(`context.${method}`, { ctx: ctxId(ctx), ctxTime: round(ctx.currentTime), state: ctx.state });
      },
    });
  }
  // addModule is inherited from Worklet.prototype, not an own method of AudioWorklet.prototype.
  wrapMethod(Worklet.prototype, 'addModule', {
    before: (_self, args) => audioEvent('audioWorklet.addModule', { url: String(args[0]).slice(0, 300) }),
  });

  // --- <audio> / <video>
  for (const method of ['play', 'pause', 'load', 'fastSeek']) {
    wrapMethod(HTMLMediaElement.prototype, method, {
      before: (self, args) => {
        const m = self as HTMLMediaElement;
        mediaEvent(`media.${method}()`, { media: mediaId(m), args, ...mediaSummary(m) });
      },
    });
  }
  for (const prop of ['playbackRate', 'defaultPlaybackRate', 'currentTime', 'src', 'preservesPitch', 'volume', 'muted']) {
    wrapSetter(HTMLMediaElement.prototype, prop, (self, value) => {
      const m = self as HTMLMediaElement;
      mediaEvent(`media.set.${prop}`, { media: mediaId(m), value: typeof value === 'string' ? value.slice(0, 300) : value, before: mediaSummary(m) });
    });
  }

  // --- Clock samples at 10 Hz
  window.setInterval(() => {
    if ((contexts.length === 0 && media.length === 0) || state.clockSamples.length >= SAMPLE_CAP) return;
    state.clockSamples.push({
      t: Math.round(performance.timeOrigin + performance.now()),
      ctx: contexts.map((c) => [round(c.currentTime), c.state]),
      media: media.map((m) => [round(m.currentTime), m.paused, m.playbackRate]),
    });
  }, SAMPLE_INTERVAL_MS);

  return {
    describe: () => ({
      contexts: contexts.map((c, i) => ({
        ctx: i,
        type: c.constructor.name,
        sampleRate: c.sampleRate,
        state: c.state,
        currentTime: round(c.currentTime),
        baseLatency: (c as AudioContext).baseLatency,
        outputLatency: (c as AudioContext).outputLatency,
      })),
      media: media.map((m, i) => ({ media: i, tag: m.tagName, ...mediaSummary(m) })),
      clockSampleFormat: 'ctx: [currentTime, state] per context; media: [currentTime, paused, playbackRate] per element',
    }),
  };
}
