/*
 * Copyright 2026 The Yorkie Authors. All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import { describe, expect, it } from 'vitest';
import {
  adjectives,
  animals,
  colorFor,
  createIdentity,
  initialOf,
  isPaletteColor,
  palette,
  textOn,
} from '../../src/presence/names';

/**
 * `luminance` is the WCAG 2 relative luminance of a `#rrggbb` color.
 */
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/**
 * `contrast` is the WCAG 2 contrast ratio of two colors.
 */
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('presence names', () => {
  it('has 32 distinct adjectives and animals', () => {
    expect(new Set(adjectives).size).toBe(32);
    expect(new Set(animals).size).toBe(32);
  });

  it('makes a name and a palette color from the random source', () => {
    expect(createIdentity(() => 0)).toEqual({
      name: `${adjectives[0]} ${animals[0]}`,
      color: palette[0].color,
    });
    const last = createIdentity(() => 0.999999);
    expect(last.name).toBe(`${adjectives[31]} ${animals[31]}`);
    expect(last.color).toBe(palette[palette.length - 1].color);
    // A source that misbehaves still lands inside the lists.
    expect(isPaletteColor(createIdentity(() => 1).color)).toBe(true);
    expect(createIdentity(() => -1).name).toBe(
      `${adjectives[0]} ${animals[0]}`,
    );
  });

  it('gives every palette color readable text and a visible fill', () => {
    expect(palette.length).toBe(8);
    for (const { color, text } of palette) {
      expect(contrast(color, text)).toBeGreaterThanOrEqual(4.5);
      expect(textOn(color)).toBe(text);
      // Board Ink, the lifted dark-host board and a Flap White board.
      expect(contrast(color, '#16181b')).toBeGreaterThanOrEqual(3);
      expect(contrast(color, '#2e3033')).toBeGreaterThanOrEqual(3);
      expect(contrast(color, '#f1f0ea')).toBeGreaterThanOrEqual(3);
    }
  });

  it('accepts only palette colors', () => {
    expect(isPaletteColor(palette[3].color)).toBe(true);
    expect(isPaletteColor('red')).toBe(false);
    expect(isPaletteColor('#fff;background:url(x)')).toBe(false);
  });

  it('picks a stable palette color for a name', () => {
    expect(colorFor('Amber Otter')).toBe(colorFor('Amber Otter'));
    expect(isPaletteColor(colorFor(''))).toBe(true);
    expect(isPaletteColor(colorFor('x'.repeat(100)))).toBe(true);
  });

  it('takes the first letter or digit as the initial', () => {
    expect(initialOf('amber Otter')).toBe('A');
    expect(initialOf('  \u{1F600} 9 lives')).toBe('9');
    expect(initialOf('éclair')).toBe('É');
    expect(initialOf('한글')).toBe('한');
    expect(initialOf('')).toBe('?');
    expect(initialOf('!!!')).toBe('?');
  });
});
