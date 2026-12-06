import { describe, expect, it } from 'vitest';
import { PROBE_FLAG_KEY, PROBE_MAX_ARMED_MS, probeArmedAt } from './probe';

const storage = (value: string | null) => ({ getItem: (key: string) => (key === PROBE_FLAG_KEY ? value : null) });

describe('probeArmedAt', () => {
  const now = 1_800_000_000_000;

  it('is null when not armed', () => {
    expect(probeArmedAt(storage(null), now)).toBeNull();
  });

  it('returns the arm time while fresh', () => {
    expect(probeArmedAt(storage(String(now - 60_000)), now)).toBe(now - 60_000);
  });

  it('expires', () => {
    expect(probeArmedAt(storage(String(now - PROBE_MAX_ARMED_MS)), now)).toBeNull();
  });

  it('rejects garbage and future times', () => {
    expect(probeArmedAt(storage('yes'), now)).toBeNull();
    expect(probeArmedAt(storage(String(now + 1000)), now)).toBeNull();
  });

  it('survives a throwing storage', () => {
    expect(probeArmedAt({ getItem: () => { throw new Error('denied'); } }, now)).toBeNull();
  });
});
