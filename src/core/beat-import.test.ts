import { describe, expect, it } from 'vitest';
import { parseBeatTimes } from './beat-import';

describe('parseBeatTimes', () => {
  it('reads one time per line, with comments and blank lines', () => {
    const r = parseBeatTimes('# song\n1.25\n\n3.5  # bar 2\r\n5.75\n8\n');
    expect(r).toEqual({ ok: true, times: [1.25, 3.5, 5.75, 8] });
  });

  it('accepts commas and spaces', () => {
    expect(parseBeatTimes('0, 2.1 4.2;6.3')).toEqual({ ok: true, times: [0, 2.1, 4.2, 6.3] });
  });

  it('rejects junk, negative and non-increasing times with the line number', () => {
    expect(parseBeatTimes('1\n2\nabc\n4\n5')).toMatchObject({ ok: false, reason: expect.stringContaining('Line 3') });
    expect(parseBeatTimes('1\n-2\n3\n4\n5')).toMatchObject({ ok: false, reason: expect.stringContaining('Line 2') });
    expect(parseBeatTimes('1\n2\n2\n4\n5')).toMatchObject({ ok: false, reason: expect.stringContaining('Line 3') });
  });

  it('needs at least 4 times', () => {
    expect(parseBeatTimes('1\n2\n3')).toMatchObject({ ok: false });
  });
});
