// Starts the probe (MAIN world, document_start) and answers the panel.

import { PROBE_VERSION, isProbeCommand, type ProbeReply } from '../../../shared/probe';
import { installAudioHooks } from './audio';
import { DomRecorder, domInventory, probeFrameworks, readPageStore } from './dom';
import { searchGlobals, searchPageStore, snapshotGlobals } from './globals';
import { installMiscHooks } from './misc';
import { installNetworkHooks } from './network';
import { ProbeState } from './state';
import { XtzRecorder } from './xtz';

export function startProbe(): void {
  const state = new ProbeState();
  installNetworkHooks(state);
  const audio = installAudioHooks(state);
  installMiscHooks(state);
  const dom = new DomRecorder(state);
  dom.logInteractions();
  const xtz = new XtzRecorder(state);
  xtz.start();

  // Skip the page's own start-up churn; begin counting DOM changes once it has settled.
  const afterLoad = (): void => {
    window.setTimeout(() => {
      try {
        state.earlyGlobals = snapshotGlobals();
      } catch {
        /* ignore */
      }
      dom.observe();
    }, 2000);
  };
  if (document.readyState === 'complete') afterLoad();
  else window.addEventListener('load', afterLoad, { once: true });

  // '/' = same-origin only (also valid for opaque origins, unlike location.origin).
  const reply = (message: ProbeReply): void => window.postMessage(message, '/');

  window.addEventListener('message', (e) => {
    if (e.source !== window || !isProbeCommand(e.data)) return;
    if (e.data.kind === 'mark') {
      state.counts.markers++;
      state.record(state.markers, 'marker', { label: e.data.label.slice(0, 200) });
    } else if (e.data.kind === 'scanBars') {
      void xtz.scanBars();
    } else {
      try {
        const report = buildReport(state, dom, audio.describe(), xtz);
        const tabId = /(\d{3,})(?:[/?#]|$)/.exec(location.pathname)?.[1] ?? 'page';
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        reply({ ugpaProbe: 'reply', kind: 'report', fileName: `ugpa-probe-${tabId}-${stamp}.json`, json: JSON.stringify(report) });
      } catch (err) {
        reply({ ugpaProbe: 'reply', kind: 'error', detail: `Building the report failed: ${String(err)}` });
      }
    }
  });

  // 4 Hz, so the panel's live readout of UG's player keeps up.
  window.setInterval(() => reply({ ugpaProbe: 'reply', kind: 'status', sinceMs: state.startedMs, counts: { ...state.counts }, xtz: { ...xtz.live } }), 250);
  console.info('[UG Play-Along] probe is recording on this page');
}

function buildReport(state: ProbeState, dom: DomRecorder, audio: unknown, xtz: XtzRecorder): unknown {
  const pageStore = readPageStore();
  return {
    probeVersion: PROBE_VERSION,
    url: location.href,
    title: document.title,
    startedAt: new Date(state.startedMs).toISOString(),
    savedAt: new Date().toISOString(),
    startedMs: Math.round(state.startedMs),
    userAgent: navigator.userAgent,
    counts: state.counts,
    kindCounts: state.kindCounts,
    xtz: { ...(xtz.report() as object), events: state.xtzEvents },
    markers: state.markers,
    interactions: state.interactions,
    navigations: state.navigations,
    pageErrors: state.pageErrors,
    workersAndWasm: state.misc,
    network: state.network,
    audio: { ...(audio as object), events: state.audioEvents, clockSamples: state.clockSamples },
    media: { events: state.mediaEvents },
    dom: { ...(dom.summary() as object), inventory: domInventory() },
    frameworks: probeFrameworks(dom),
    globals: { atLoad: state.earlyGlobals, atSave: snapshotGlobals(), search: searchGlobals() },
    pageStoreSearch: searchPageStore(pageStore),
  };
}
