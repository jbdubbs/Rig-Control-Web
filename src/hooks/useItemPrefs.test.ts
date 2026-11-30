import { beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { parseOverrides, useItemPrefs } from './useItemPrefs';

const ns = (key: string) => `W1ABC:${key}`;

beforeEach(() => {
  localStorage.clear();
});

describe('parseOverrides', () => {
  it('returns an empty map for missing or malformed data', () => {
    expect(parseOverrides(null)).toEqual({});
    expect(parseOverrides('')).toEqual({});
    expect(parseOverrides('not json')).toEqual({});
    expect(parseOverrides('[1,2]')).toEqual({});
    expect(parseOverrides('"x"')).toEqual({});
  });

  it('keeps only boolean values', () => {
    expect(parseOverrides('{"vox":true,"mon":false,"lock":"yes","tone":1}')).toEqual({ vox: true, mon: false });
  });
});

describe('useItemPrefs', () => {
  it('starts from stored choices and persists changes under the namespaced key', () => {
    localStorage.setItem(ns('compact-controls-items'), JSON.stringify({ vox: true }));
    const { result } = renderHook(() => useItemPrefs(ns, 'compact-controls-items', 'W1ABC'));

    expect(result.current.overrides).toEqual({ vox: true });

    act(() => result.current.setVisible('proc', true));
    act(() => result.current.setVisible('vox', false));

    expect(result.current.overrides).toEqual({ vox: false, proc: true });
    expect(JSON.parse(localStorage.getItem(ns('compact-controls-items'))!)).toEqual({ vox: false, proc: true });
  });

  it('reset clears the overrides and removes the stored key', () => {
    localStorage.setItem(ns('phone-rflevels-items'), JSON.stringify({ MICGAIN: true }));
    const { result } = renderHook(() => useItemPrefs(ns, 'phone-rflevels-items', 'W1ABC'));

    act(() => result.current.reset());

    expect(result.current.overrides).toEqual({});
    expect(localStorage.getItem(ns('phone-rflevels-items'))).toBeNull();
  });

  it('does not write anything before the callsign is known', () => {
    const { result } = renderHook(() => useItemPrefs(ns, 'compact-controls-items', ''));

    act(() => result.current.setVisible('vox', true));

    expect(localStorage.getItem(ns('compact-controls-items'))).toBeNull();
  });

  it('re-reads the namespaced choices once the callsign resolves', () => {
    localStorage.setItem(ns('compact-controls-items'), JSON.stringify({ lock: true }));
    const { result, rerender } = renderHook(
      ({ callsign }) => useItemPrefs(ns, 'compact-controls-items', callsign),
      { initialProps: { callsign: '' } },
    );

    rerender({ callsign: 'W1ABC' });

    expect(result.current.overrides).toEqual({ lock: true });
    expect(JSON.parse(localStorage.getItem(ns('compact-controls-items'))!)).toEqual({ lock: true });
  });
});
