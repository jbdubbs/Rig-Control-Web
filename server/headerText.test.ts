// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { HEADER_TEXT_MAX, sanitizeHeaderText } from './headerText.ts';

describe('sanitizeHeaderText (#136)', () => {
  it('rejects non-strings with null', () => {
    for (const v of [undefined, null, 5, true, {}, ['a']]) expect(sanitizeHeaderText(v)).toBeNull();
  });

  it('passes ordinary text through unchanged', () => {
    expect(sanitizeHeaderText('FT-710 · Hartford, CT')).toBe('FT-710 · Hartford, CT');
  });

  it('trims and collapses whitespace', () => {
    expect(sanitizeHeaderText('   Shack   radio  ')).toBe('Shack radio');
  });

  it('turns newlines, tabs and other controls into a single space', () => {
    expect(sanitizeHeaderText('a\nb\tc\u0000d')).toBe('a b c d');
  });

  it('strips ANSI escape bytes', () => {
    expect(sanitizeHeaderText('\u001b[31mred\u001b[0m')).toBe('[31mred [0m');
  });

  it('strips zero-width, bidi override/isolate characters and BOM', () => {
    expect(sanitizeHeaderText('a​b‮c⁦d﻿e')).toBe('abcde');
  });

  it('returns an empty string for empty or whitespace-only input (meaning cleared)', () => {
    expect(sanitizeHeaderText('')).toBe('');
    expect(sanitizeHeaderText(' \n\t ')).toBe('');
  });

  it('limits to 50 characters', () => {
    expect(HEADER_TEXT_MAX).toBe(50);
    expect(sanitizeHeaderText('A'.repeat(51))).toBe('A'.repeat(50));
    expect(sanitizeHeaderText('A'.repeat(50))).toBe('A'.repeat(50));
  });

  it('counts code points, so an emoji is never split mid-pair', () => {
    const out = sanitizeHeaderText('😀'.repeat(60))!;
    expect(Array.from(out)).toHaveLength(50);
    expect(out).toBe('😀'.repeat(50));
  });

  it('does not leave trailing whitespace when truncation lands on a space', () => {
    expect(sanitizeHeaderText('A'.repeat(49) + ' B')).toBe('A'.repeat(49));
  });

  it('normalizes to NFC', () => {
    expect(sanitizeHeaderText('é')).toBe('é');
  });
});
