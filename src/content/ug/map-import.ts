// Importing and exporting many maps at once (ROADMAP F11), with no rebuild: map files someone
// shared (from the repo's maps/ folder, or an "Export all" file) are saved as local maps, each
// under its own UG tab and video. Used by the Video window (Details) and the Sync window.

import { parseMapFile, serializeMapLibrary, serializeSyncMap, type SyncMap } from '../../core/syncmap';
import type { MapStore } from './map-store';
import { h } from './ui/dom';

export interface ImportSummary {
  added: number;
  replaced: number;
  unchanged: number;
  /** Your own maps kept because you chose not to replace them. */
  kept: number;
  problems: string[];
  maps: SyncMap[];
}

/** Reads every file (each may hold one map or many) and saves the maps. Asks once before replacing your own maps. */
export async function importMapFiles(files: readonly File[], store: MapStore): Promise<ImportSummary> {
  const sum: ImportSummary = { added: 0, replaced: 0, unchanged: 0, kept: 0, problems: [], maps: [] };
  const found = new Map<string, SyncMap>();
  for (const file of files) {
    let json: unknown;
    try {
      json = JSON.parse(await file.text());
    } catch {
      sum.problems.push(`${file.name}: not a JSON file`);
      continue;
    }
    const r = parseMapFile(json);
    for (const p of r.problems) sum.problems.push(`${file.name}: ${p}`);
    if (r.maps.length === 0 && r.problems.length === 0) sum.problems.push(`${file.name}: no maps in it`);
    // The same tab and video twice: the newest edit wins.
    for (const m of r.maps) {
      const key = `${m.ugTabId}:${m.videoId}`;
      const prev = found.get(key);
      if (!prev || m.updatedAt > prev.updatedAt) found.set(key, m);
    }
  }

  const plan: { map: SyncMap; existing: Awaited<ReturnType<MapStore['load']>> }[] = [];
  for (const map of found.values()) plan.push({ map, existing: await store.load(map.ugTabId, map.videoId) });
  const same = (p: (typeof plan)[number]): boolean => !!p.existing.map && serializeSyncMap(p.existing.map) === serializeSyncMap(p.map);
  const mine = plan.filter((p) => !same(p) && p.existing.map && p.existing.map.anchors.length > 0 && p.existing.source !== 'bundled');
  const replaceMine =
    mine.length === 0 ||
    window.confirm(
      `${mine.length} of the imported maps would replace a map you made or edited:\n\n` +
        mine.slice(0, 12).map((p) => `• ${p.map.label || `UG tab ${p.map.ugTabId}`} (video ${p.map.videoId})`).join('\n') +
        (mine.length > 12 ? `\n… and ${mine.length - 12} more` : '') +
        '\n\nOK replaces them. Cancel keeps yours (the other maps are still imported).',
    );

  for (const p of plan) {
    if (same(p)) {
      sum.unchanged++;
      continue;
    }
    if (mine.includes(p) && !replaceMine) {
      sum.kept++;
      continue;
    }
    await store.save(p.map, p.existing.source === 'none' ? 'none' : p.existing.source);
    if (p.existing.map) sum.replaced++;
    else sum.added++;
    sum.maps.push(p.map);
  }
  return sum;
}

export function describeImport(s: ImportSummary): string {
  const parts = [
    `${s.added} added`,
    s.replaced ? `${s.replaced} replaced` : '',
    s.unchanged ? `${s.unchanged} already there` : '',
    s.kept ? `${s.kept} of yours kept` : '',
  ].filter(Boolean);
  const probs = s.problems.length ? ` Skipped: ${s.problems.slice(0, 4).join('; ')}${s.problems.length > 4 ? ` (+${s.problems.length - 4} more)` : ''}.` : '';
  return `Maps imported: ${parts.join(', ')}.${probs}`;
}

/** What a save or export of every map covered, for the note under the buttons. */
export function describeAll(what: string, maps: readonly SyncMap[], unreadable: readonly string[]): string {
  const names = maps.map((m) => m.label || `tab ${m.ugTabId}`).join(', ');
  const bad = unreadable.length ? ` ⚠ ${unreadable.length} stored map(s) couldn't be read and were left out: ${unreadable.join('; ')}. Tell Claude.` : '';
  return `${what} ${maps.length} map(s)${maps.length ? `: ${names}` : ''}.${bad}`;
}

/** Downloads every map (bundled and yours) as one file that Import maps… reads back. */
export async function exportAllMaps(store: MapStore, container: HTMLElement): Promise<string> {
  const { maps, unreadable } = await store.listAll();
  const blob = new Blob([serializeMapLibrary(maps)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: `ugpa-maps-${new Date().toISOString().slice(0, 10)}.json` });
  container.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return `${describeAll('Exported', maps, unreadable)} Import maps… reads the file back.`;
}
