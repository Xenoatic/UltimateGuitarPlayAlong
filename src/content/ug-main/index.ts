// MAIN-world script on UG pages (PRODUCT.md §7.1 "ug-main"): probes and hooks only,
// no app logic. Runs at document_start, before UG's own scripts.
// - The UG bridge (src/adapters/ug/main/bridge.ts) always runs; it stays idle on pages
//   without UG's player.
// - The UG probe stays inert unless armed from its panel.

import { UgBridge } from '../../adapters/ug/main/bridge';
import { probeArmedAt } from '../../shared/probe';
import { startProbe } from './probe/recorder';

try {
  new UgBridge().start();
} catch (err) {
  console.warn('[UG Play-Along] UG bridge failed to start', err);
}

if (probeArmedAt(localStorage) !== null) {
  try {
    startProbe();
  } catch (err) {
    console.warn('[UG Play-Along] probe failed to start', err);
  }
}
