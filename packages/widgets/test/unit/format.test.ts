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
  announcement,
  digits,
  displayName,
  reactionLabel,
  timeFace,
  viewFaces,
  viewsLabel,
} from '../../src/format';

describe('digits', () => {
  it('fills to two tiles with blanks and grows past 99', () => {
    expect(digits(3)).toEqual(['', '3']);
    expect(digits(34)).toEqual(['3', '4']);
    expect(digits(1204)).toEqual(['1', '2', '0', '4']);
  });

  it('never pads with a zero, and the last tile always shows a figure', () => {
    expect(digits(2)).not.toContain('0');
    expect(digits(0)).toEqual(['', '0']);
    expect(digits(-2)).toEqual(['', '0']);
    expect(digits(10)).toEqual(['1', '0']);
    expect(digits(100)).toEqual(['1', '0', '0']);
  });

  it('pads to a longer minimum with blanks', () => {
    expect(digits(7, 4)).toEqual(['', '', '', '7']);
    expect(digits(1204, 2)).toEqual(['1', '2', '0', '4']);
  });
});

describe('viewFaces', () => {
  const face = (n: number) => viewFaces(n).join('');

  it('shows every digit, at least two, up to 999,999', () => {
    expect(viewFaces(0)).toEqual(['', '0']);
    expect(viewFaces(7)).toEqual(['', '7']);
    expect(viewFaces(1248)).toEqual(['1', '2', '4', '8']);
    expect(face(999_999)).toBe('999999');
  });

  it('turns compact from a million, one decimal under 10', () => {
    expect(viewFaces(1_234_567)).toEqual(['1', '.', '2', 'M']);
    expect(face(1_000_000)).toBe('1M');
    expect(face(12_345_678)).toBe('12M');
    expect(face(123_456_789)).toBe('123M');
    expect(face(1_234_567_890)).toBe('1.2B');
    expect(face(12_000_000_000)).toBe('12B');
    expect(face(3_400_000_000_000)).toBe('3.4T');
  });

  it('truncates instead of rounding up', () => {
    expect(face(1_999_999)).toBe('1.9M');
    expect(face(1_099_999)).toBe('1M');
    expect(face(9_999_999)).toBe('9.9M');
    expect(face(999_999_999)).toBe('999M');
    expect(face(1_000_000_000)).toBe('1B');
    expect(face(1_250_000.9)).toBe('1.2M');
  });

  it('shows a negative count as zero and an unknown one as dashes', () => {
    expect(viewFaces(-5)).toEqual(['', '0']);
    expect(viewFaces(Number.NaN)).toEqual(['–', '–']);
    expect(viewFaces(Number.POSITIVE_INFINITY)).toEqual(['–', '–']);
  });
});

describe('viewsLabel', () => {
  it('gives the full number with en-US grouping', () => {
    expect(viewsLabel(1)).toBe('1 view.');
    expect(viewsLabel(0)).toBe('0 views.');
    expect(viewsLabel(1_234_567)).toBe('1,234,567 views.');
    expect(viewsLabel(-3)).toBe('0 views.');
    expect(viewsLabel(Number.NaN)).toBe('Views unavailable.');
  });
});

describe('timeFace', () => {
  const now = new Date(2026, 11, 10, 15, 30).getTime();

  it('shows hours and minutes for today', () => {
    const face = timeFace(new Date(2026, 11, 10, 14, 2).getTime(), now);
    expect(face.tiles.join('')).toBe('14:02');
    expect(face.iso).toBe(new Date(2026, 11, 10, 14, 2).toISOString());
    expect(face.label).toBeTruthy();
  });

  it('shows month and day, with a short year before this year', () => {
    expect(timeFace(new Date(2026, 1, 3).getTime(), now).tiles.join('')).toBe(
      'FEB 03',
    );
    const older = timeFace(new Date(2025, 5, 1, 9, 30).getTime(), now);
    expect(older.tiles.join('')).toBe('JUN 01 ’25');
    // The full timestamp stays in the title and the screen-reader label.
    expect(older.label).toContain('2025');
    expect(timeFace(new Date(2009, 0, 5).getTime(), now).tiles.join('')).toBe(
      'JAN 05 ’09',
    );
  });

  it('gives unknown and out-of-range times an empty face', () => {
    for (const ms of [NaN, Infinity, -1e17, 8.64e15 + 1]) {
      expect(timeFace(ms, now)).toEqual({ tiles: [], iso: '', label: '' });
    }
    expect(timeFace(-8.64e15, now).tiles.join('')).toMatch(
      /^[A-Z]{3} \d\d ’\d\d$/,
    );
  });

  it('reads a future time as now', () => {
    expect(timeFace(now + 3_600_000, now).tiles.join('')).toBe('15:30');
  });
});

describe('labels', () => {
  it('names reactions for assistive technology', () => {
    expect(reactionLabel('👍', 1, false)).toBe('Thumbs up, 1 reaction');
    expect(reactionLabel('👀', 3, true)).toBe(
      'Eyes, 3 reactions, including yours',
    );
  });

  it('announces one arrival by name and several by count', () => {
    expect(announcement([])).toBe('');
    expect(announcement(['jkim'])).toBe('New comment from jkim');
    expect(announcement(['a', 'b', 'c'])).toBe('3 new comments');
  });

  it('falls back to Anonymous', () => {
    expect(displayName('')).toBe('Anonymous');
    expect(displayName('mina')).toBe('mina');
  });
});
