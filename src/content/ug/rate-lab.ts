// Phase 1 "rate lab": proves fine-grained, pitch-preserving rate control of the
// embedded video (ROADMAP.md Phase 1) and tests tap timestamping (FR-T2, FR-V6).

import { SampleBuffer, measureRate, type VideoClockSample } from '../../core/samples';
import { wallNowMs } from '../../shared/clock';
import type { VideoSampleEvent } from '../../shared/protocol';
import type { TapCapture } from './tap-capture';
import { button, h } from './ui/dom';
import { FloatingWindow } from './ui/floating-window';
import type { ClientEvent, VideoClient } from './video-client';

const RATE_MIN = 0.5;
const RATE_MAX = 1.5;
const PRESETS = [0.9, 1, 1.037, 1.1];
const WOBBLE_DEPTH = 0.03;
const WOBBLE_PERIOD_MS = 3000;
const WOBBLE_STEP_MS = 100; // 10 rate updates per second
const MEASURE_WINDOW_MS = 60_000;

interface Tap {
  wallMs: number;
  vSec: number | null;
  from: 'page' | 'video';
}

type Field = 'conn' | 'vt' | 'cmd' | 'rep' | 'meas' | 'dev' | 'pp' | 'sps' | 'age' | 'ovr' | 'ad' | 'taps';

export class RateLab {
  readonly win: FloatingWindow;
  private readonly buf = new SampleBuffer(15_000);
  /** Samples from the current steady stretch, for measuring the real rate. */
  private steady: VideoClockSample[] = [];
  private commanded = 1;
  private wobbleTimer: number | undefined;
  private last: VideoSampleEvent | null = null;
  private lastAgeMs = 0;
  private arrivals: number[] = [];
  private overrides = 0;
  private taps: Tap[] = [];
  private tapCount = 0;
  private readonly slider: HTMLInputElement;
  private readonly num: HTMLInputElement;
  private readonly wobbleBtn: HTMLButtonElement;
  private readonly tapBtn: HTMLButtonElement;
  private readonly tapList: HTMLDivElement;
  private readonly out = {} as Record<Field, HTMLSpanElement>;

  constructor(
    container: HTMLElement,
    private readonly client: VideoClient,
    private readonly tapCapture: TapCapture,
  ) {
    this.win = new FloatingWindow(container, {
      id: 'ratelab',
      title: 'Play-Along · Rate lab',
      defaultGeom: () => ({ x: Math.max(window.innerWidth - 520, 0), y: 430, w: 500, h: 340 }),
      minW: 400,
      minH: 220,
    });

    this.slider = h('input', { type: 'range', min: String(RATE_MIN), max: String(RATE_MAX), step: '0.001', value: '1' });
    this.slider.addEventListener('input', () => this.setRate(Number(this.slider.value)));
    this.num = h('input', { type: 'number', min: String(RATE_MIN), max: String(RATE_MAX), step: '0.001', value: '1.000' });
    this.num.style.width = '80px';
    this.num.addEventListener('change', () => this.setRate(Number(this.num.value)));
    this.wobbleBtn = button('Wobble ±3%', () => this.toggleWobble(), 'Sweep the rate ±3% around the set rate, 10 updates per second');
    this.tapBtn = button('Tap test (Space)', () => this.toggleTapTest(), 'Count Space presses and stamp them with the video time');
    this.tapList = h('div', { className: 'taps' });

    const grid = h('div', { className: 'grid' });
    const field = (key: Field, label: string): void => {
      this.out[key] = h('span', { textContent: '—' });
      grid.append(h('span', { className: 'k', textContent: label }), this.out[key]);
    };
    field('conn', 'Connection');
    field('vt', 'Video time');
    field('cmd', 'Commanded');
    field('rep', 'Reported rate');
    field('meas', 'Measured rate');
    field('dev', 'Deviation');
    field('pp', 'preservesPitch');
    field('sps', 'Samples/s');
    field('age', 'Sample age');
    field('ovr', 'YouTube overrides');
    field('ad', 'Ad');
    field('taps', 'Taps');

    this.win.body.append(
      h('div', { className: 'row' }, h('span', { className: 'k', textContent: 'Rate' }), this.slider, this.num,
        ...PRESETS.map((r) => button(String(r), () => this.setRate(r)))),
      h('div', { className: 'row' },
        button('Play', () => client.send({ t: 'play' })),
        button('Pause', () => client.send({ t: 'pause' })),
        button('−5 s', () => this.seekBy(-5)),
        button('+5 s', () => this.seekBy(5)),
        this.wobbleBtn,
        this.tapBtn),
      grid,
      this.tapList,
    );

    client.on((e) => this.onEvent(e));
    tapCapture.onTap = (wallMs) => this.recordTap(wallMs, 'page');
    window.setInterval(() => this.render(), 250);
  }

  init(): Promise<void> {
    return this.win.restore();
  }

  private get wobbling(): boolean {
    return this.wobbleTimer !== undefined;
  }

  private setRate(rate: number): void {
    if (!Number.isFinite(rate)) return;
    this.commanded = Math.min(RATE_MAX, Math.max(RATE_MIN, rate));
    this.slider.value = String(this.commanded);
    this.num.value = this.commanded.toFixed(3);
    if (!this.wobbling) this.client.send({ t: 'setRate', rate: this.commanded });
    this.steady = [];
  }

  private seekBy(deltaSec: number): void {
    const now = this.buf.videoTimeAt(wallNowMs());
    if (now !== null) this.client.send({ t: 'seek', vSec: Math.max(0, now + deltaSec) });
  }

  private toggleWobble(): void {
    if (this.wobbling) {
      window.clearInterval(this.wobbleTimer);
      this.wobbleTimer = undefined;
      this.client.send({ t: 'setRate', rate: this.commanded });
    } else {
      const t0 = wallNowMs();
      this.wobbleTimer = window.setInterval(() => {
        const phase = (2 * Math.PI * (wallNowMs() - t0)) / WOBBLE_PERIOD_MS;
        this.client.send({ t: 'setRate', rate: this.commanded * (1 + WOBBLE_DEPTH * Math.sin(phase)) });
      }, WOBBLE_STEP_MS);
    }
    this.wobbleBtn.classList.toggle('on', this.wobbling);
    this.steady = [];
  }

  private toggleTapTest(): void {
    this.tapCapture.enabled = !this.tapCapture.enabled;
    this.tapBtn.classList.toggle('on', this.tapCapture.enabled);
    this.tapBtn.blur();
    this.sendConfig();
  }

  private sendConfig(): void {
    this.client.send({ t: 'config', tapKeyCode: this.tapCapture.enabled ? this.tapCapture.code : null });
  }

  private onEvent(e: ClientEvent): void {
    switch (e.t) {
      case 'connected':
        this.buf.clear();
        this.steady = [];
        this.overrides = 0;
        this.client.send({ t: 'setRate', rate: this.commanded });
        this.sendConfig();
        break;
      case 'detached':
        this.last = null;
        this.buf.clear();
        this.steady = [];
        break;
      case 'sample':
        this.onSample(e);
        break;
      case 'seeked':
        this.steady = [];
        break;
      case 'foreignRate':
        this.overrides++;
        this.steady = [];
        break;
      case 'key':
        if (e.code === this.tapCapture.code) this.recordTap(e.wallMs, 'video');
        break;
      default:
        break;
    }
  }

  private onSample(e: VideoSampleEvent): void {
    const now = wallNowMs();
    this.last = e;
    // Receive time minus sample time: tiny if the two frames' clocks agree (PRODUCT.md §6.4).
    this.lastAgeMs = now - e.wallMs;
    this.arrivals.push(now);
    const s: VideoClockSample = { wallMs: e.wallMs, vSec: e.vSec, rate: e.rate, paused: e.paused };
    this.buf.push(s);

    const isSteady = !e.paused && !e.buffering && !e.ad && !this.wobbling && Math.abs(e.rate - this.commanded) < 1e-9;
    if (!isSteady) {
      this.steady = [];
      return;
    }
    this.steady.push(s);
    while (this.steady.length > 0 && this.steady[0]!.wallMs < e.wallMs - MEASURE_WINDOW_MS) this.steady.shift();
  }

  private recordTap(wallMs: number, from: Tap['from']): void {
    this.tapCount++;
    this.taps.unshift({ wallMs, vSec: this.buf.videoTimeAt(wallMs), from });
    this.taps.length = Math.min(this.taps.length, 8);
    this.tapList.textContent = this.taps
      .map((tap, i) => {
        const prev = this.taps[i + 1];
        const v = tap.vSec === null ? '—' : `${tap.vSec.toFixed(3)} s`;
        const gap = prev && tap.vSec !== null && prev.vSec !== null ? `   Δ ${(tap.vSec - prev.vSec).toFixed(3)} s` : '';
        return `#${this.tapCount - i}  video ${v}  (${tap.from})${gap}`;
      })
      .join('\n');
  }

  private render(): void {
    const now = wallNowMs();
    while (this.arrivals.length > 0 && this.arrivals[0]! < now - 2000) this.arrivals.shift();
    const s = this.last;
    const o = this.out;
    const fresh = s !== null && now - s.wallMs < 1000;
    o.conn.textContent = this.client.connected ? (fresh ? 'connected' : 'connected, no samples') : 'not connected';

    const vt = this.buf.videoTimeAt(now);
    o.vt.textContent = s && vt !== null ? `${vt.toFixed(3)} s${s.paused ? ' (paused)' : ''}${s.buffering ? ' (buffering)' : ''}` : '—';
    o.cmd.textContent = this.wobbling ? `${this.commanded.toFixed(3)} ± 3%` : this.commanded.toFixed(3);
    o.rep.textContent = s ? s.rate.toFixed(4) : '—';

    const m = this.wobbling ? null : measureRate(this.steady, 2000);
    o.meas.textContent = this.wobbling
      ? '— (wobble on)'
      : m
        ? `${m.rate.toFixed(4)} over ${m.spanSec.toFixed(0)} s`
        : s?.paused
          ? 'paused: press Play'
          : s?.buffering || s?.ad
            ? 'waiting for steady playback'
            : 'collecting…';
    o.dev.textContent = m ? `${((m.rate / this.commanded - 1) * 100).toFixed(3)} %` : '—';

    o.pp.textContent = s ? String(s.preservesPitch) : '—';
    o.sps.textContent = (this.arrivals.length / 2).toFixed(1);
    o.age.textContent = s ? `${this.lastAgeMs.toFixed(1)} ms` : '—';
    o.ovr.textContent = String(this.overrides);
    o.ad.textContent = s ? (s.ad ? 'yes (paused sync)' : 'no') : '—';
    o.taps.textContent = `${this.tapCount}${this.tapCapture.enabled ? ' (Space captured)' : ' (off)'}`;
  }
}
