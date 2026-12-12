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
  dequantize,
  FadingStroke,
  inkScale,
  maxPoints,
  quantize,
  strokePath,
} from '../../src/presence/ink';

describe('presence ink', () => {
  it('quantizes against the area size and back', () => {
    expect(quantize(0, 800)).toBe(0);
    expect(quantize(400, 800)).toBe(5000);
    expect(quantize(800, 800)).toBe(inkScale);
    expect(quantize(-20, 800)).toBe(0);
    expect(quantize(900, 800)).toBe(inkScale);
    expect(quantize(10, 0)).toBe(0);
    expect(quantize(NaN, 800)).toBe(0);
    for (const px of [0, 1, 123.4, 799, 800]) {
      // The round trip is off by at most half a unit of the scale.
      expect(
        Math.abs(dequantize(quantize(px, 800), 800) - px),
      ).toBeLessThanOrEqual(800 / inkScale / 2 + 1e-9);
    }
  });

  it('trims points older than 1.5 s', () => {
    const s = new FadingStroke();
    s.add(1, 1, 0);
    s.add(2, 2, 1000);
    s.add(3, 3, 2000);
    expect(s.trim(1500)).toBe(false);
    expect(s.trim(1501)).toBe(true);
    expect(s.points()).toEqual([2, 2, 3, 3]);
    expect(s.trim(3600)).toBe(true);
    expect(s.points()).toEqual([]);
    expect(s.empty).toBe(true);
  });

  it('caps the stroke, dropping the oldest points', () => {
    const s = new FadingStroke();
    for (let i = 0; i < maxPoints + 10; i++) s.add(i, i, 0);
    const points = s.points();
    expect(points.length).toBe(maxPoints * 2);
    expect(points.slice(0, 2)).toEqual([10, 10]);
    expect(points.slice(-2)).toEqual([maxPoints + 9, maxPoints + 9]);
  });

  it('clamps and rounds what it is given', () => {
    const s = new FadingStroke();
    s.add(-5, 12000, 0);
    s.add(10.6, NaN, 0);
    expect(s.points()).toEqual([0, inkScale, 11, 0]);
  });

  it('returns a copy of its points', () => {
    const s = new FadingStroke();
    s.add(1, 2, 0);
    s.points().push(9);
    expect(s.points()).toEqual([1, 2]);
  });

  it('draws nothing for no points and a dot for one', () => {
    expect(strokePath([], 100, 100)).toEqual([]);
    expect(strokePath([5000], 100, 100)).toEqual([]);
    expect(strokePath([5000, 2500], 100, 200)).toEqual([
      { type: 'move', x: 50, y: 50 },
      { type: 'line', x: 50, y: 50 },
    ]);
  });

  it('draws a straight line for two points', () => {
    expect(strokePath([0, 0, 10000, 10000], 100, 100)).toEqual([
      { type: 'move', x: 0, y: 0 },
      { type: 'line', x: 100, y: 100 },
    ]);
  });

  it('curves through the midpoints for three or more points', () => {
    expect(strokePath([0, 0, 1000, 0, 1000, 1000, 0, 1000], 100, 100)).toEqual([
      { type: 'move', x: 0, y: 0 },
      { type: 'quad', cx: 10, cy: 0, x: 10, y: 5 },
      { type: 'quad', cx: 10, cy: 10, x: 5, y: 10 },
      { type: 'line', x: 0, y: 10 },
    ]);
  });

  it('ignores a dangling coordinate', () => {
    expect(strokePath([0, 0, 1000, 0, 1000], 100, 100)).toEqual([
      { type: 'move', x: 0, y: 0 },
      { type: 'line', x: 10, y: 0 },
    ]);
  });
});
