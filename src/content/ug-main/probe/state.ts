import { emptyCounts, type ProbeCounts } from '../../../shared/probe';
import { wallMs } from './util';

export interface TimedEvent {
  /** Wall-clock ms. */
  t: number;
  kind: string;
  [key: string]: unknown;
}

export interface NetEntry {
  id: number;
  api: 'fetch' | 'xhr';
  method: string;
  url: string;
  startMs: number;
  endMs?: number;
  status?: number;
  contentType?: string;
  size?: number;
  bodyEncoding?: 'text' | 'base64';
  body?: string;
  head?: { hex: string; ascii: string };
  note?: string;
  /** Who made the request: helps find the player code in UG's bundles. */
  stack: string;
}

const EVENT_CAP = 6000;
const DETAIL_PER_KIND = 300;

/** Everything the probe records, in memory until the report is saved. */
export class ProbeState {
  readonly startedMs = wallMs();
  readonly counts: ProbeCounts = emptyCounts();
  readonly network: NetEntry[] = [];
  readonly audioEvents: TimedEvent[] = [];
  readonly mediaEvents: TimedEvent[] = [];
  /** Totals per event kind, including events beyond the detail cap. */
  readonly kindCounts: Record<string, number> = {};
  readonly clockSamples: unknown[] = [];
  readonly interactions: TimedEvent[] = [];
  readonly markers: TimedEvent[] = [];
  readonly navigations: TimedEvent[] = [];
  readonly pageErrors: TimedEvent[] = [];
  readonly misc: TimedEvent[] = [];
  /** UG player engine calls and callbacks (see xtz.ts). */
  readonly xtzEvents: TimedEvent[] = [];
  earlyGlobals: unknown = null;

  /** Adds an event, keeping at most DETAIL_PER_KIND detailed events per kind. */
  record(list: TimedEvent[], kind: string, data: Record<string, unknown> = {}): void {
    const n = (this.kindCounts[kind] = (this.kindCounts[kind] ?? 0) + 1);
    if (n <= DETAIL_PER_KIND && list.length < EVENT_CAP) list.push({ t: wallMs(), kind, ...data });
  }
}
