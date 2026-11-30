import { describe, expect, it } from 'vitest';
import {
  applyFuncChange,
  BUTTON_ORDER,
  CONTROL_BUTTONS,
  CONTROL_LEVELS,
  EMPTY_RIG_EXTRA_CAPABILITIES,
  formatCtcss,
  formatLevelValue,
  listButtons,
  listLevels,
  visibleButtons,
  visibleLevels,
  watchedControls,
} from './controlsRegistry';
import type { RigExtraCapabilities } from '../types';

const FTDX3000: RigExtraCapabilities = {
  funcs: ['COMP', 'VOX', 'MON', 'LOCK', 'MN', 'APF', 'NB2', 'RIT', 'XIT', 'TONE', 'TSQL', 'FBKIN'],
  levels: {
    MICGAIN: { min: 0, max: 1, step: 0.01 },
    COMP: { min: 0, max: 1, step: 0.01 },
    RIT: { min: -9999, max: 9999, step: 10 },
  },
  ctcssTones: [670, 1000],
};

describe('default visibility', () => {
  it('keeps today\'s compact buttons, in today\'s order, when nothing is saved', () => {
    expect(visibleButtons('compact', {}, EMPTY_RIG_EXTRA_CAPABILITIES).map((d) => d.key)).toEqual(
      ['power', 'ptt', 'tune', 'atten', 'preamp', 'nb', 'anf', 'agc', 'nr'],
    );
  });

  it('keeps today\'s phone buttons, in today\'s order (no PTT, AGC before ANF)', () => {
    expect(visibleButtons('phone', {}, EMPTY_RIG_EXTRA_CAPABILITIES).map((d) => d.key)).toEqual(
      ['power', 'tune', 'atten', 'preamp', 'nb', 'agc', 'anf', 'nr'],
    );
  });

  it('keeps today\'s four sliders when nothing is saved, even on a rig with extras', () => {
    expect(visibleLevels({}, FTDX3000).map((d) => d.key)).toEqual(['rfpower', 'rflevel', 'dnr', 'nblevel']);
    expect(visibleButtons('compact', {}, FTDX3000)).toHaveLength(9);
  });
});

describe('overrides', () => {
  it('shows a supported new button once enabled', () => {
    const keys = visibleButtons('compact', { vox: true, proc: true }, FTDX3000).map((d) => d.key);
    expect(keys.slice(-2)).toEqual(['vox', 'proc']);
  });

  it('never shows a new button the rig does not support, even if enabled', () => {
    expect(visibleButtons('compact', { vox: true }, EMPTY_RIG_EXTRA_CAPABILITIES).map((d) => d.key)).not.toContain('vox');
  });

  it('can hide a builtin button', () => {
    expect(visibleButtons('compact', { ptt: false }, EMPTY_RIG_EXTRA_CAPABILITIES).map((d) => d.key)).not.toContain('ptt');
  });

  it('can add PTT on phone', () => {
    expect(visibleButtons('phone', { ptt: true }, EMPTY_RIG_EXTRA_CAPABILITIES).map((d) => d.key)).toContain('ptt');
  });

  it('shows new sliders, offsets and the tone select only when supported and enabled', () => {
    const on = { MICGAIN: true, RIT: true, CTCSS: true, XIT: true };
    const keys = visibleLevels(on, FTDX3000).map((d) => d.key);
    expect(keys).toEqual(expect.arrayContaining(['MICGAIN', 'RIT', 'CTCSS']));
    expect(keys).not.toContain('XIT'); // not advertised by this rig
    expect(visibleLevels(on, EMPTY_RIG_EXTRA_CAPABILITIES).map((d) => d.key)).toEqual(['rfpower', 'rflevel', 'dnr', 'nblevel']);
  });
});

describe('dialog lists', () => {
  it('lists builtin buttons always and new ones only when supported', () => {
    expect(listButtons(EMPTY_RIG_EXTRA_CAPABILITIES)).toHaveLength(9);
    expect(listButtons(FTDX3000).map((d) => d.key)).toEqual(
      expect.arrayContaining(['vox', 'proc', 'tone', 'tsql', 'rit']),
    );
  });

  it('lists the tone select only when the rig has a tone list', () => {
    expect(listLevels(EMPTY_RIG_EXTRA_CAPABILITIES).map((d) => d.key)).not.toContain('CTCSS');
    expect(listLevels(FTDX3000).map((d) => d.key)).toContain('CTCSS');
  });
});

describe('registry integrity', () => {
  it('has unique keys and every button appears exactly once in each layout order', () => {
    const keys = CONTROL_BUTTONS.map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const variant of ['compact', 'phone'] as const) {
      expect([...BUTTON_ORDER[variant]].sort()).toEqual([...keys].sort());
    }
    const levelKeys = CONTROL_LEVELS.map((d) => d.key);
    expect(new Set(levelKeys).size).toBe(levelKeys.length);
  });

  it('gives every non-builtin button a Hamlib func', () => {
    for (const d of CONTROL_BUTTONS.filter((b) => !b.builtin)) expect(d.func).toBeTruthy();
  });
});

describe('formatting', () => {
  it('formats units', () => {
    expect(formatLevelValue('percent', 0.5)).toBe('50%');
    expect(formatLevelValue('signedHz', 120)).toBe('+120 Hz');
    expect(formatLevelValue('signedHz', -40)).toBe('-40 Hz');
    expect(formatLevelValue('signedHz', 0)).toBe('0 Hz');
    expect(formatLevelValue('tenthsSec', 15)).toBe('1.5 s');
    expect(formatLevelValue('wpm', 20)).toBe('20 WPM');
    expect(formatCtcss(1000)).toBe('100.0');
    expect(formatCtcss(670)).toBe('67.0');
  });
});

describe('applyFuncChange', () => {
  it('sets one function without touching the others', () => {
    expect(applyFuncChange({ VOX: false }, 'vox', true)).toEqual({ VOX: true });
    expect(applyFuncChange(undefined, 'COMP', true)).toEqual({ COMP: true });
  });

  it('turns TSQL off when TONE turns on, and the reverse', () => {
    expect(applyFuncChange({ TSQL: true }, 'TONE', true)).toEqual({ TONE: true, TSQL: false });
    expect(applyFuncChange({ TONE: true }, 'TSQL', true)).toEqual({ TSQL: true, TONE: false });
  });

  it('leaves the other one alone when TONE or TSQL turns off', () => {
    expect(applyFuncChange({ TONE: true, TSQL: false }, 'TONE', false)).toEqual({ TONE: false, TSQL: false });
  });
});

describe('watchedControls', () => {
  const both = { buttons: true, levels: true };

  it('watches nothing by default, even on a rig with many extras', () => {
    expect(watchedControls('compact', {}, {}, FTDX3000, both)).toEqual({ funcs: [], levels: [] });
  });

  it('watches the functions of enabled buttons and the levels of enabled sliders', () => {
    expect(watchedControls('compact', { vox: true, proc: true }, { MICGAIN: true }, FTDX3000, both)).toEqual({
      funcs: ['COMP', 'VOX'],
      levels: ['MICGAIN'],
    });
  });

  it('also watches the value a button shows under its label', () => {
    const w = watchedControls('compact', { rit: true, tone: true }, {}, FTDX3000, both);
    expect(w.funcs).toEqual(['RIT', 'TONE']);
    expect(w.levels).toEqual(['CTCSS', 'RIT']);
  });

  it('does not watch what the rig does not support', () => {
    expect(watchedControls('compact', { vox: true, xit: true }, { MICGAIN: true, XIT: true }, EMPTY_RIG_EXTRA_CAPABILITIES, both))
      .toEqual({ funcs: [], levels: [] });
  });

  it('ignores a panel that is not in the current layout', () => {
    const o = { vox: true };
    const l = { MICGAIN: true };
    expect(watchedControls('compact', o, l, FTDX3000, { buttons: false, levels: true })).toEqual({ funcs: [], levels: ['MICGAIN'] });
    expect(watchedControls('compact', o, l, FTDX3000, { buttons: true, levels: false })).toEqual({ funcs: ['VOX'], levels: [] });
  });

  it('does not watch an enabled item that the user switched off again', () => {
    expect(watchedControls('compact', { vox: false }, {}, FTDX3000, both).funcs).toEqual([]);
  });
});
