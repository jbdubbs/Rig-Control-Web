import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useHuntedSpots } from './useHuntedSpots';
import type { HuntedCurrent } from '../utils/huntedSpots';

const ns = (key: string) => `W1ABC:${key}`;
const KEY = 'hunted-pota';
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);

const current: HuntedCurrent = { band: '20M', mode: 'FT8', ref: 'K-1234' };
const noSpots = new Map<string, HuntedCurrent>();

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useHuntedSpots', () => {
  it('toggles a station on and off and persists under the namespaced key', () => {
    const { result } = renderHook(() => useHuntedSpots(ns, KEY, 'W1ABC', noSpots));

    expect(result.current.isHunted('K1ABC', current)).toBe(false);

    act(() => result.current.toggle('K1ABC', current));
    expect(result.current.isHunted('K1ABC', current)).toBe(true);
    expect(JSON.parse(localStorage.getItem(ns(KEY))!)).toEqual({
      K1ABC: { day: '2026-11-30', ...current },
    });

    act(() => result.current.toggle('K1ABC', current));
    expect(result.current.isHunted('K1ABC', current)).toBe(false);
    expect(localStorage.getItem(ns(KEY))).toBeNull();
  });

  it('starts from stored marks', () => {
    localStorage.setItem(ns(KEY), JSON.stringify({ K1ABC: { day: '2026-11-30', ...current } }));
    const { result } = renderHook(() => useHuntedSpots(ns, KEY, 'W1ABC', noSpots));

    expect(result.current.isHunted('K1ABC', current)).toBe(true);
  });

  it('is not hunted once the band, mode or reference differ', () => {
    const { result } = renderHook(() => useHuntedSpots(ns, KEY, 'W1ABC', noSpots));
    act(() => result.current.toggle('K1ABC', current));

    expect(result.current.isHunted('K1ABC', { ...current, band: '40M' })).toBe(false);
    expect(result.current.isHunted('K1ABC', { ...current, mode: 'CW' })).toBe(false);
    expect(result.current.isHunted('K1ABC', { ...current, ref: 'K-9999' })).toBe(false);
  });

  it('resets at the UTC day rollover', () => {
    const { result } = renderHook(() => useHuntedSpots(ns, KEY, 'W1ABC', noSpots));
    act(() => result.current.toggle('K1ABC', current));
    expect(result.current.isHunted('K1ABC', current)).toBe(true);

    vi.setSystemTime(Date.UTC(2026, 11, 1, 0, 0, 1));

    expect(result.current.isHunted('K1ABC', current)).toBe(false);
  });

  it('drops a mark from an earlier day when it loads', () => {
    localStorage.setItem(ns(KEY), JSON.stringify({ K1ABC: { day: '2026-11-29', ...current } }));
    renderHook(() => useHuntedSpots(ns, KEY, 'W1ABC', noSpots));

    expect(localStorage.getItem(ns(KEY))).toBeNull();
  });

  it('does not bring a mark back when the station changes and then changes back', () => {
    const { result, rerender } = renderHook(
      ({ spots }) => useHuntedSpots(ns, KEY, 'W1ABC', spots),
      { initialProps: { spots: new Map<string, HuntedCurrent>([['K1ABC', current]]) } },
    );
    act(() => result.current.toggle('K1ABC', current));
    expect(result.current.isHunted('K1ABC', current)).toBe(true);

    rerender({ spots: new Map([['K1ABC', { ...current, ref: 'K-9999' }]]) });
    rerender({ spots: new Map([['K1ABC', current]]) });

    expect(result.current.isHunted('K1ABC', current)).toBe(false);
  });

  it('does not write anything before the callsign is known', () => {
    const { result } = renderHook(() => useHuntedSpots(ns, KEY, '', noSpots));

    act(() => result.current.toggle('K1ABC', current));

    expect(localStorage.getItem(ns(KEY))).toBeNull();
  });

  it('re-reads the namespaced marks once the callsign resolves', () => {
    localStorage.setItem(ns(KEY), JSON.stringify({ K1ABC: { day: '2026-11-30', ...current } }));
    // Like the real hooks, the namespace is only applied once the callsign is known.
    const { result, rerender } = renderHook(
      ({ callsign }) => useHuntedSpots((k) => (callsign ? ns(k) : k), KEY, callsign, noSpots),
      { initialProps: { callsign: '' } },
    );
    expect(result.current.isHunted('K1ABC', current)).toBe(false);

    rerender({ callsign: 'W1ABC' });

    expect(result.current.isHunted('K1ABC', current)).toBe(true);
  });
});
