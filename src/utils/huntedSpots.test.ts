import { describe, expect, it } from 'vitest';
import {
  bandOfKhz,
  isStillHunted,
  parseHunted,
  pruneHunted,
  utcDay,
  type HuntedCurrent,
  type HuntedEntry,
} from './huntedSpots';

const TODAY = '2026-11-30';
const entry: HuntedEntry = { day: TODAY, band: '20M', mode: 'FT8', ref: 'K-1234' };
const current: HuntedCurrent = { band: '20M', mode: 'FT8', ref: 'K-1234' };

describe('utcDay', () => {
  it('uses the UTC date, not the local one', () => {
    expect(utcDay(Date.UTC(2026, 10, 30, 23, 59, 59))).toBe('2026-11-30');
    expect(utcDay(Date.UTC(2026, 11, 1, 0, 0, 0))).toBe('2026-12-01');
  });
});

describe('bandOfKhz', () => {
  it('maps kHz to the POTA_BANDS label', () => {
    expect(bandOfKhz(14074)).toBe('20M');
    expect(bandOfKhz(7200)).toBe('40M');
    expect(bandOfKhz(146520)).toBe('144');
  });

  it('treats the lower edge as in band and the upper edge as out', () => {
    expect(bandOfKhz(14000)).toBe('20M');
    expect(bandOfKhz(15000)).toBe('');
  });

  it('returns an empty label outside every band', () => {
    expect(bandOfKhz(5357)).toBe('60M');
    expect(bandOfKhz(4500)).toBe('');
  });
});

describe('isStillHunted', () => {
  it('holds while day, band, mode and reference are unchanged', () => {
    expect(isStillHunted(entry, current, TODAY)).toBe(true);
  });

  it('is false with no entry', () => {
    expect(isStillHunted(undefined, current, TODAY)).toBe(false);
  });

  it('resets on a new UTC day', () => {
    expect(isStillHunted(entry, current, '2026-12-01')).toBe(false);
  });

  it('resets when the band changes', () => {
    expect(isStillHunted(entry, { ...current, band: '40M' }, TODAY)).toBe(false);
  });

  it('resets when the mode changes', () => {
    expect(isStillHunted(entry, { ...current, mode: 'CW' }, TODAY)).toBe(false);
  });

  it('resets when the park/summit/reference changes', () => {
    expect(isStillHunted(entry, { ...current, ref: 'K-5678' }, TODAY)).toBe(false);
  });
});

describe('pruneHunted', () => {
  it('returns the same object when nothing needs dropping', () => {
    const map = { W1ABC: entry };
    expect(pruneHunted(map, new Map([['W1ABC', current]]), TODAY)).toBe(map);
  });

  it('drops marks from an earlier day even when the station is not listed', () => {
    const map = { W1ABC: { ...entry, day: '2026-11-29' } };
    expect(pruneHunted(map, new Map(), TODAY)).toEqual({});
  });

  it('drops a listed station whose band, mode or reference changed', () => {
    const map = { W1ABC: entry, W2XYZ: entry, W3DEF: entry };
    const out = pruneHunted(
      map,
      new Map<string, HuntedCurrent>([
        ['W1ABC', { ...current, band: '40M' }],
        ['W2XYZ', { ...current, ref: 'K-9' }],
        ['W3DEF', current],
      ]),
      TODAY,
    );
    expect(Object.keys(out)).toEqual(['W3DEF']);
  });

  it('keeps a mark for a station that is not in the current list', () => {
    const map = { W1ABC: entry };
    expect(pruneHunted(map, new Map(), TODAY)).toBe(map);
  });

  it('does not mutate its input', () => {
    const map = { W1ABC: { ...entry, day: '2026-11-29' } };
    pruneHunted(map, new Map(), TODAY);
    expect(Object.keys(map)).toEqual(['W1ABC']);
  });
});

describe('parseHunted', () => {
  it('returns an empty map for missing or malformed data', () => {
    expect(parseHunted(null)).toEqual({});
    expect(parseHunted('')).toEqual({});
    expect(parseHunted('not json')).toEqual({});
    expect(parseHunted('[1,2]')).toEqual({});
    expect(parseHunted('"x"')).toEqual({});
  });

  it('keeps well-formed entries and drops the rest', () => {
    const raw = JSON.stringify({
      good: entry,
      missingRef: { day: TODAY, band: '20M', mode: 'FT8' },
      wrongType: { day: 5, band: '20M', mode: 'FT8', ref: 'x' },
      notAnObject: true,
    });
    expect(parseHunted(raw)).toEqual({ good: entry });
  });
});
