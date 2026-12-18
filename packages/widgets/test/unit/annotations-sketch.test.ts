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
import { maxGapMs, scale, type Stroke } from '../../src/annotations/model';
import {
  drawStroke,
  timelineOf,
  touchesStroke,
} from '../../src/annotations/sketch';

const stroke = (points: Array<number>, dts: Array<number>): Stroke => ({
  color: '#e05a51',
  size: 4,
  points,
  dts,
});

/**
 * `recorder` is a 2D context that logs the path calls it receives.
 */
function recorder() {
  const calls: Array<string> = [];
  const ctx = new Proxy(
    {},
    {
      get:
        (_, key) =>
        (...args: Array<number>) =>
          calls.push(
            `${String(key)}(${args.map((a) => Math.round(a)).join(',')})`,
          ),
      set: () => true,
    },
  ) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

describe('annotations sketch', () => {
  it('lays strokes one after another, cutting long pauses', () => {
    const { times, duration } = timelineOf([
      stroke([0, 0, 10, 10, 20, 20], [0, 30, 40]),
      stroke([5, 5, 6, 6], [60000, 10]),
    ]);
    expect(times).toEqual([
      [0, 30, 70],
      [70 + maxGapMs, 70 + maxGapMs + 10],
    ]);
    expect(duration).toBe(70 + maxGapMs + 10);
    expect(timelineOf([])).toEqual({ times: [], duration: 0 });
  });

  it('draws a stroke up to a replay time, in the area’s pixels', () => {
    const s = stroke([0, 0, scale / 2, scale / 2, scale, 0], [0, 10, 10]);
    const box = { left: 100, top: 50, width: 200, height: 100 };
    const all = recorder();
    drawStroke(all.ctx, s, box);
    expect(all.calls).toEqual([
      'beginPath()',
      'moveTo(100,50)',
      'quadraticCurveTo(200,100,250,75)',
      'lineTo(300,50)',
      'stroke()',
    ]);

    const part = recorder();
    drawStroke(part.ctx, s, box, [0, 10, 20], 10);
    expect(part.calls).toEqual([
      'beginPath()',
      'moveTo(100,50)',
      'lineTo(200,100)',
      'stroke()',
    ]);

    const none = recorder();
    drawStroke(none.ctx, s, box, [5, 10, 20], 0);
    expect(none.calls).toEqual([]);

    // A single point is a dot.
    const dot = recorder();
    drawStroke(dot.ctx, stroke([scale, scale], [0]), box);
    expect(dot.calls).toEqual([
      'beginPath()',
      'moveTo(300,150)',
      'lineTo(300,150)',
      'stroke()',
    ]);
  });

  it('finds strokes near a point for the eraser', () => {
    // A horizontal line across the middle of a 1000px square.
    const line = stroke([0, scale / 2, scale, scale / 2], [0, 0]);
    expect(touchesStroke(line, 500, 505, 1000, 1000, 6)).toBe(true);
    expect(touchesStroke(line, 500, 520, 1000, 1000, 6)).toBe(false);
    const dot = stroke([scale / 10, scale / 10], [0]);
    expect(touchesStroke(dot, 103, 100, 1000, 1000, 2)).toBe(true);
    expect(touchesStroke(dot, 120, 100, 1000, 1000, 2)).toBe(false);
    expect(touchesStroke(stroke([], []), 0, 0, 1000, 1000, 50)).toBe(false);
  });
});
