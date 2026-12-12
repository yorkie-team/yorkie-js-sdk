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

// Ported from examples/simultaneous-cursors/src/ink.js:1-15. Cursors and
// ink are kept as fractions of the area so peers with different sizes draw
// them in the same place, quantized to integers in [0, inkScale] to keep
// presence updates small.
export const inkScale = 10000;

// Fading ink disappears this long (ms) after it is drawn (ink.js:14-15).
export const fadeMs = 1500;

// A stroke never carries more points than this. The example caps fading
// ink at 64 (`chunkPoints`, App.jsx:342-347) because it also commits saved
// ink in chunks; fading ink here is the only kind, and 1.5 s of drawing
// fits in 256 points at pointer-event rates. The whole stroke is sent
// each time, never as deltas (#1540), so this bounds each update.
export const maxPoints = 256;

/**
 * `quantize` converts a pixel offset into an area `size` pixels long to an
 * ink coordinate (ink.js:20-22 `toInk`).
 */
export function quantize(px: number, size: number): number {
  if (!(size > 0) || !Number.isFinite(px)) return 0;
  return Math.round(Math.min(1, Math.max(0, px / size)) * inkScale);
}

/**
 * `dequantize` converts an ink coordinate back to pixels in an area `size`
 * pixels long.
 */
export function dequantize(value: number, size: number): number {
  return (value / inkScale) * size;
}

/**
 * `FadingStroke` is the stroke the local visitor is drawing. It eats its
 * own tail: `trim` drops points older than `fadeMs`, and the sender's frame
 * loop sends what is left whole (App.jsx:289-299).
 */
export class FadingStroke {
  // Flat `[x0, y0, x1, y1, ...]` in ink coordinates, oldest first.
  private flat: Array<number> = [];
  private times: Array<number> = [];

  constructor(
    private readonly fade: number = fadeMs,
    private readonly cap: number = maxPoints,
  ) {}

  /**
   * `add` appends the ink point (`x`, `y`) drawn at `now`, dropping the
   * oldest once the stroke holds `cap` points.
   */
  public add(x: number, y: number, now: number): void {
    this.flat.push(clampInk(x), clampInk(y));
    this.times.push(now);
    const over = this.times.length - this.cap;
    if (over > 0) {
      this.flat.splice(0, over * 2);
      this.times.splice(0, over);
    }
  }

  /**
   * `trim` drops the points older than the fade time and reports whether
   * any went, that is, whether the stroke needs sending again
   * (App.jsx:289-299).
   */
  public trim(now: number): boolean {
    let drop = 0;
    while (drop < this.times.length && now - this.times[drop] > this.fade) {
      drop++;
    }
    if (drop === 0) return false;
    this.flat.splice(0, drop * 2);
    this.times.splice(0, drop);
    return true;
  }

  /**
   * `points` returns a copy of the stroke as `[x0, y0, x1, y1, ...]`.
   */
  public points(): Array<number> {
    return this.flat.slice();
  }

  /**
   * `empty` reports whether every point has faded.
   */
  public get empty(): boolean {
    return this.times.length === 0;
  }
}

/**
 * `clampInk` rounds `value` into [0, inkScale], reading junk as 0.
 */
function clampInk(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.min(inkScale, Math.max(0, value)));
}

export type PathSegment =
  | { type: 'move'; x: number; y: number }
  | { type: 'line'; x: number; y: number }
  | { type: 'quad'; cx: number; cy: number; x: number; y: number };

/**
 * `strokePath` returns, in pixels of a `width` × `height` area, the path
 * the canvas draws for a stroke: quadratic curves through the midpoints
 * between its points, a dot for a single point (ink.js:44-73 `drawStroke`).
 */
export function strokePath(
  points: ReadonlyArray<number>,
  width: number,
  height: number,
): Array<PathSegment> {
  if (points.length < 2) return [];
  const sx = width / inkScale;
  const sy = height / inkScale;
  const path: Array<PathSegment> = [
    { type: 'move', x: points[0] * sx, y: points[1] * sy },
  ];
  if (points.length < 4) {
    // A single point: a dot, drawn by the round cap.
    path.push({ type: 'line', x: points[0] * sx, y: points[1] * sy });
    return path;
  }
  for (let i = 2; i + 3 < points.length; i += 2) {
    const x = points[i] * sx;
    const y = points[i + 1] * sy;
    const nx = points[i + 2] * sx;
    const ny = points[i + 3] * sy;
    path.push({ type: 'quad', cx: x, cy: y, x: (x + nx) / 2, y: (y + ny) / 2 });
  }
  const end = points.length - (points.length % 2);
  path.push({ type: 'line', x: points[end - 2] * sx, y: points[end - 1] * sy });
  return path;
}
