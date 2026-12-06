// Panel for the UG probe (isolated world): arm it, watch it read UG's player, save the report.
// The recorder itself runs in the MAIN world (src/content/ug-main).

import { PROBE_FLAG_KEY, isProbeReply, probeArmedAt, type ProbeCommand, type ProbeCounts, type XtzLive } from '../../shared/probe';
import { button, h } from './ui/dom';
import { FloatingWindow } from './ui/floating-window';

const STEPS = [
  'Open an Official tab that has lyrics. Click "Arm & reload" and wait until the line above says "UG player: connected".',
  "Using UG's own Play button: play about 15 s, then pause.",
  "Set UG's speed to 70%, play about 10 s, pause. Then set it back to 100%.",
  'Click a bar further along in the tab, play about 5 s, pause.',
  "Turn on UG's loop over a few bars, let it loop twice, then turn it off.",
  'With UG paused, click "Step through all bars" below and wait until it says Done.',
  "If UG's player has a Video button on this tab, open it, play about 10 s, then close it.",
  'Click "Save report" and move the file into investigation/captures/ (no HAR needed). Then click "Disarm".',
];

export class ProbePanel {
  readonly win: FloatingWindow;
  private readonly status: HTMLDivElement;
  private readonly player: HTMLDivElement;
  private readonly counts: HTMLDivElement;
  private readonly scan: HTMLDivElement;
  private readonly note: HTMLInputElement;
  private lastStatusAt = 0;
  private sinceMs = 0;
  private lastCounts: ProbeCounts | null = null;
  private xtz: XtzLive | null = null;

  constructor(container: HTMLElement) {
    this.win = new FloatingWindow(container, {
      id: 'probe',
      title: 'Play-Along · UG probe',
      defaultGeom: () => ({ x: 20, y: 70, w: 460, h: 560 }),
      minW: 360,
      minH: 240,
    });
    this.status = h('div', { className: 'status' });
    this.player = h('div', { className: 'status' });
    this.counts = h('div', { className: 'grid' });
    this.scan = h('div', { className: 'hint' });
    this.note = h('input', { type: 'text', className: 'grow', placeholder: 'Optional note, e.g. "count-in played 4 clicks"' });
    this.note.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.addNote();
    });

    this.win.body.append(
      h('div', {
        className: 'hint',
        textContent: "This panel only records. Use UG's own buttons to play, pause and change speed. Only \"Step through all bars\" moves UG's player.",
      }),
      h('div', { className: 'row' },
        button('Arm & reload', () => this.arm(), 'Start recording from the next page load'),
        button('Save report', () => this.save(), 'Download the report file'),
        button('Disarm', () => this.disarm(), 'Stop recording on the next page load')),
      this.status,
      this.player,
      this.counts,
      h('div', { className: 'row' },
        button('Step through all bars', () => this.scanBars(), "Test: jumps UG's cursor to every bar in turn, then back. Pause UG first.")),
      this.scan,
      h('div', { className: 'row' }, this.note, button('Add note', () => this.addNote(), 'Adds your note to the report. Does not control UG.')),
      h('ol', { className: 'steps' }, ...STEPS.map((s) => h('li', { textContent: s }))),
    );

    window.addEventListener('message', (e) => {
      if (e.source !== window || !isProbeReply(e.data)) return;
      const msg = e.data;
      if (msg.kind === 'status') {
        this.lastStatusAt = Date.now();
        this.sinceMs = msg.sinceMs;
        this.lastCounts = msg.counts;
        this.xtz = msg.xtz;
        this.render();
      } else if (msg.kind === 'report') {
        this.download(msg.fileName, msg.json);
      } else {
        this.setStatus(msg.detail, 'err');
      }
    });
    window.setInterval(() => this.render(), 1000);
    this.render();
  }

  init(): Promise<void> {
    return this.win.restore();
  }

  private get recording(): boolean {
    return Date.now() - this.lastStatusAt < 3000;
  }

  private arm(): void {
    localStorage.setItem(PROBE_FLAG_KEY, String(Date.now()));
    location.reload();
  }

  private disarm(): void {
    localStorage.removeItem(PROBE_FLAG_KEY);
    this.setStatus(this.recording ? 'Disarmed. Recording stops when you reload or leave this page.' : 'Disarmed.', 'ok');
  }

  private save(): void {
    if (!this.recording) {
      this.setStatus('Nothing is recording on this page. Click "Arm & reload" first.', 'warn');
      return;
    }
    this.setStatus('Building the report…');
    this.send({ ugpaProbe: 'cmd', kind: 'save' });
  }

  private scanBars(): void {
    if (!this.recording) {
      this.setStatus('Nothing is recording on this page. Click "Arm & reload" first.', 'warn');
      return;
    }
    this.send({ ugpaProbe: 'cmd', kind: 'scanBars' });
  }

  private addNote(): void {
    const text = this.note.value.trim();
    if (!text || !this.recording) return;
    this.send({ ugpaProbe: 'cmd', kind: 'mark', label: `note: ${text}` });
    this.note.value = '';
    this.setStatus('Note added to the report.', 'ok');
  }

  private send(cmd: ProbeCommand): void {
    window.postMessage(cmd, '/');
  }

  private download(fileName: string, json: string): void {
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    // Inside our shadow root, so UG's link handling never sees the click.
    const link = h('a', { href: url, download: fileName });
    this.win.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    this.setStatus(`Saved ${fileName} (${(json.length / 1e6).toFixed(1)} MB) to your Downloads.`, 'ok');
  }

  private render(): void {
    const armedAt = probeArmedAt(localStorage);
    if (!this.status.dataset.sticky) {
      if (this.recording) {
        const secs = Math.max(0, Math.round((Date.now() - this.sinceMs) / 1000));
        this.setStatus(`Recording since page load (${Math.floor(secs / 60)} min ${secs % 60} s).`, 'ok', false);
      } else if (armedAt !== null) {
        this.setStatus('Armed, but this page loaded before arming. Reload to start recording.', 'warn', false);
      } else {
        this.setStatus('Not armed. Follow the steps below.', '', false);
      }
    }
    this.renderPlayer();
    const c = this.lastCounts;
    const rows: [string, string][] = c && this.recording
      ? [
          ['UG player calls', `${c.xtzCalls} from UG's buttons, ${c.xtzCallbacks} events back`],
          ['Requests', `${c.requests} (${(c.bodyBytes / 1e6).toFixed(1)} MB kept)`],
          ['Your clicks/keys', String(c.interactions)],
          ['Notes', String(c.markers)],
          ['Page errors', String(c.pageErrors)],
        ]
      : [];
    this.counts.replaceChildren(...rows.flatMap(([k, v]) => [h('span', { className: 'k', textContent: k }), h('span', { textContent: v })]));
    this.scan.textContent = this.recording ? (this.xtz?.scan ?? '') : '';
  }

  private renderPlayer(): void {
    const x = this.xtz;
    if (!this.recording || !x) {
      this.player.textContent = '';
      this.player.className = 'status';
      return;
    }
    if (x.state === 'found') {
      const parts = ['UG player: connected ✓', x.playing === null ? 'not played yet' : x.playing ? 'playing' : 'paused'];
      if (x.sec !== null) parts.push(`${x.sec.toFixed(2)} s`);
      if (x.measure !== null) parts.push(`bar index ${x.measure}`);
      if (x.speed !== null) parts.push(`speed ${x.speed}`);
      this.player.textContent = parts.join(' · ');
      this.player.className = 'status ok';
    } else if (x.state === 'waiting') {
      this.player.textContent = `UG player: looking for it… (${x.reason})`;
      this.player.className = 'status';
    } else {
      this.player.textContent = `UG player: not found (${x.reason}). Save the report anyway and tell me.`;
      this.player.className = 'status err';
    }
  }

  /** Messages from actions stay visible for 6 s before the live status returns. */
  private setStatus(text: string, kind: '' | 'ok' | 'warn' | 'err' = '', sticky = true): void {
    this.status.textContent = text;
    this.status.className = kind ? `status ${kind}` : 'status';
    if (sticky) {
      this.status.dataset.sticky = '1';
      window.setTimeout(() => delete this.status.dataset.sticky, 6000);
    }
  }
}
