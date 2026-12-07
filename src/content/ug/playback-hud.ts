// How the video is following UG (FR-P5): a one-line summary that is always shown under the video,
// and the details (bar, error, rate, seeks, range) for when something seems off. Both live in the
// Video window (ROADMAP F9); the details start collapsed.

import type { EngineState } from '../../core/sync-engine';
import type { UgAdapter } from '../../adapters/adapter';
import type { Playback } from './playback';
import { h } from './ui/dom';

const STATE_TEXT: Record<EngineState, string> = {
  waiting: 'Ready: press Play in UG',
  starting: 'Starting the video…',
  seeking: 'Seeking…',
  following: 'Following UG',
  unsynced: 'Unsynced bar: running free',
  'out-of-range': 'Outside the synced bars: video paused',
  'before-video': 'Waiting for the video to start',
  'after-video': 'Past the end of the video',
  'video-paused': "Video paused: press UG's Play to restart it",
  ad: 'An ad is playing: waiting',
};

const msText = (ms: number | null): string => (ms === null ? '–' : `${ms >= 0 ? '+' : ''}${Math.round(ms)} ms`);

export class PlaybackHud {
  /** One line, always visible. */
  readonly summary = h('div', { className: 'status' });
  /** The numbers, for the collapsible Details. */
  readonly details = h('div');
  private readonly grid = h('div', { className: 'grid2' });
  private readonly notes = h('div', { className: 'status warn' });

  constructor(
    private readonly playback: Playback,
    private readonly adapter: UgAdapter,
  ) {
    this.details.append(h('div', { className: 'section', textContent: 'Following UG' }), this.grid, this.notes);
    window.setInterval(() => this.render(), 250);
  }

  private render(): void {
    const v = this.playback.state;
    const s = v.status;
    const text = v.idle ?? (s ? STATE_TEXT[s.state] : '');
    // The free-run warning is the one thing that must be seen without opening Details (F10).
    this.summary.textContent = v.free ? `${text} · ⚠ ${v.free}` : text;
    this.summary.className = v.free ? 'status warn' : s?.state === 'following' ? 'status ok' : 'status';
    const sp = this.adapter.speedInfo();
    const rows: [string, string][] = s
      ? [
          ['Bar', v.bar === null ? '–' : String(v.bar + 1)],
          ['Error', msText(s.errorSec === null ? null : s.errorSec * 1000)],
          ['Error (p95, 30 s)', v.p95Ms === null ? '–' : `${Math.round(v.p95Ms)} ms`],
          ['Video rate', s.rate === null ? '–' : `${s.rate.toFixed(3)}×${s.feedForward ? ` (base ${s.feedForward.toFixed(3)})` : ''}`],
          ['Seeks', `${s.seeks} (each ~${Math.round(s.seekLatencyMs)} ms)`],
          ['Synced range', v.free ? 'none (free run)' : s.range === 'in' ? 'inside' : s.range === 'before' ? 'before the first synced bar' : 'after the last synced bar'],
        ]
      : [];
    if (sp.factor !== 1) rows.push(['UG speed', `${sp.ui === null ? '?' : Math.round(sp.ui * 100)}% shown × song speed ${(sp.factor * 100).toFixed(1)}%`]);
    this.grid.replaceChildren(...rows.flatMap(([k, val]) => [h('span', { className: 'k', textContent: k }), h('span', { textContent: val })]));
    this.notes.textContent = v.notes.join(' ');
    this.notes.hidden = v.notes.length === 0;
  }
}
