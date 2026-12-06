import { describe, expect, it } from 'vitest';
import { scoreEndSec } from './adapter';

describe('scoreEndSec', () => {
  it('reads large durations as ms and small ones as seconds', () => {
    expect(scoreEndSec(316032)).toBeCloseTo(316.032, 6); // UG meta for a 5:16 song (Q1)
    expect(scoreEndSec(316.5)).toBe(316.5);
    expect(scoreEndSec(null)).toBeNull();
    expect(scoreEndSec(0)).toBeNull();
  });
});
