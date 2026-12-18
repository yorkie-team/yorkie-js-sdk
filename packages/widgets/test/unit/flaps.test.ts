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
import { renderFlaps } from '../../src/flaps';
import { digits } from '../../src/format';

const mountFlaps = () => document.createElement('span');
const faces = (flaps: Element) =>
  [...flaps.children].map((flap) => flap.textContent);
const blanks = (flaps: Element) =>
  [...flaps.children].map((flap) => flap.classList.contains('blank'));
const flips = (flaps: Element) =>
  [...flaps.children].map((flap) => flap.classList.contains('flip'));

describe('renderFlaps', () => {
  it('keeps a blank tile in front of a single digit', () => {
    const flaps = mountFlaps();
    renderFlaps(flaps, digits(2));
    // Two tiles stay in the row; only the second has a figure, so the
    // count reads "2", not "zero two".
    expect(flaps.children).toHaveLength(2);
    expect(faces(flaps)).toEqual(['', '2']);
    expect(blanks(flaps)).toEqual([true, false]);
    expect(flips(flaps)).toEqual([false, false]);
  });

  it('shows a blank and a zero for zero', () => {
    const flaps = mountFlaps();
    renderFlaps(flaps, digits(0));
    expect(faces(flaps)).toEqual(['', '0']);
    expect(blanks(flaps)).toEqual([true, false]);
  });

  it('flips a blank that gains a digit, as 9 turns to 10', () => {
    const flaps = mountFlaps();
    renderFlaps(flaps, digits(9));
    expect(flips(flaps)).toEqual([false, false]);
    renderFlaps(flaps, digits(10));
    expect(faces(flaps)).toEqual(['1', '0']);
    expect(blanks(flaps)).toEqual([false, false]);
    expect(flips(flaps)).toEqual([true, true]);
  });

  it('goes blank again without a flip when the count falls back', () => {
    const flaps = mountFlaps();
    renderFlaps(flaps, digits(9));
    renderFlaps(flaps, digits(10));
    expect(flips(flaps)).toEqual([true, true]);
    renderFlaps(flaps, digits(8));
    expect(faces(flaps)).toEqual(['', '8']);
    expect(blanks(flaps)).toEqual([true, false]);
    // The ones digit changed from 0 to 8 and flips; the emptied tile has
    // no figure left to flip.
    expect(flips(flaps)).toEqual([false, true]);
  });

  it('flips the ones digit only when a blank neighbor stays blank', () => {
    const flaps = mountFlaps();
    renderFlaps(flaps, digits(3));
    renderFlaps(flaps, digits(4));
    expect(faces(flaps)).toEqual(['', '4']);
    expect(flips(flaps)).toEqual([false, true]);
  });

  it('lands the first figures and the unknown dash without a flip', () => {
    const flaps = mountFlaps();
    renderFlaps(flaps, ['–', '–']);
    expect(flips(flaps)).toEqual([false, false]);
    expect(blanks(flaps)).toEqual([false, false]);
    renderFlaps(flaps, digits(5));
    expect(faces(flaps)).toEqual(['', '5']);
    expect(blanks(flaps)).toEqual([true, false]);
    expect(flips(flaps)).toEqual([false, false]);
  });

  it('adds a tile on the left when the count outgrows the row', () => {
    const flaps = mountFlaps();
    renderFlaps(flaps, digits(99));
    renderFlaps(flaps, digits(100));
    expect(faces(flaps)).toEqual(['1', '0', '0']);
    expect(blanks(flaps)).toEqual([false, false, false]);
    renderFlaps(flaps, digits(7));
    expect(faces(flaps)).toEqual(['', '7']);
    expect(blanks(flaps)).toEqual([true, false]);
  });
});
