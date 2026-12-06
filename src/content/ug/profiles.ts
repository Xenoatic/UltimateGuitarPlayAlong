// Audio setup profiles (FR-P5): your audio output varies (wired, Bluetooth, an interface), and
// each has its own delay. A profile holds the A/V offset used in playback and the tap latency used
// when recording. The last one used is remembered.

import { loadJson, saveJson } from '../../shared/storage';

export interface AudioProfile {
  name: string;
  /** Added to the video's target time: positive plays the video earlier (for audio that arrives late). */
  avOffsetMs: number;
  /** Taps are moved earlier by this much when recording. */
  tapLatencyMs: number;
}

interface StoredProfiles {
  schema: 'ugpa.profiles/1';
  active: number;
  list: AudioProfile[];
}

const KEY = 'settings:profiles';
/** Before profiles, the tap latency was stored on its own. */
const OLD_LATENCY_KEY = 'settings:tapLatencyMs';

export class Profiles {
  private data: StoredProfiles = { schema: 'ugpa.profiles/1', active: 0, list: [{ name: 'Default', avOffsetMs: 0, tapLatencyMs: 0 }] };
  private readonly listeners = new Set<() => void>();

  async load(): Promise<void> {
    const stored = await loadJson<StoredProfiles>(KEY);
    if (stored?.schema === 'ugpa.profiles/1' && Array.isArray(stored.list) && stored.list.length > 0) {
      this.data = { ...stored, active: Math.min(Math.max(0, stored.active), stored.list.length - 1) };
    } else {
      const old = await loadJson<number>(OLD_LATENCY_KEY);
      if (typeof old === 'number') this.data.list[0]!.tapLatencyMs = old;
      await this.save();
    }
    this.emit();
  }

  get list(): readonly AudioProfile[] {
    return this.data.list;
  }

  get activeIndex(): number {
    return this.data.active;
  }

  get active(): AudioProfile {
    return this.data.list[this.data.active]!;
  }

  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }

  async setActive(index: number): Promise<void> {
    if (index < 0 || index >= this.data.list.length || index === this.data.active) return;
    this.data.active = index;
    await this.save();
  }

  /** Changes the active profile. */
  async update(patch: Partial<AudioProfile>): Promise<void> {
    const p = this.active;
    if (patch.name !== undefined) p.name = patch.name.trim() || p.name;
    if (patch.avOffsetMs !== undefined && Number.isFinite(patch.avOffsetMs)) p.avOffsetMs = patch.avOffsetMs;
    if (patch.tapLatencyMs !== undefined && Number.isFinite(patch.tapLatencyMs)) p.tapLatencyMs = patch.tapLatencyMs;
    await this.save();
  }

  /** Adds a copy of the active profile and makes it active. */
  async add(): Promise<void> {
    const names = new Set(this.data.list.map((p) => p.name));
    let n = this.data.list.length + 1;
    while (names.has(`Setup ${n}`)) n++;
    this.data.list.push({ ...this.active, name: `Setup ${n}` });
    this.data.active = this.data.list.length - 1;
    await this.save();
  }

  /** Removes the active profile (the last one can't be removed). */
  async removeActive(): Promise<void> {
    if (this.data.list.length <= 1) return;
    this.data.list.splice(this.data.active, 1);
    this.data.active = Math.min(this.data.active, this.data.list.length - 1);
    await this.save();
  }

  private async save(): Promise<void> {
    await saveJson(KEY, this.data);
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}
