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
import { maxGapMs, scale, type Stroke } from './model';

/**
 * `Timeline` holds when each point of a sketch is drawn on replay, in ms
 * from its start, and how long the whole replay runs.
 */
export type Timeline = { times: Array<Array<number>>; duration: number };

/**
 * `timelineOf` lays a sketch's strokes one after the other on a replay
 * clock (examples/react-drawing-comment/src/ink.js `decodeSketch`). The
 * pause before each stroke is cut to `maxGapMs`; the delays inside a stroke
 * were already capped when it was read.
 */
export function timelineOf(strokes: ReadonlyArray<Stroke>): Timeline {
  const times: Array<Array<number>> = [];
  let t = 0;
  strokes.forEach((stroke, index) => {
    const at: Array<number> = [];
    const count = stroke.points.length / 2;
    for (let i = 0; i < count; i++) {
      const dt = stroke.dts[i] ?? 0;
      // The first stroke starts the replay at once.
      t += i === 0 ? (index === 0 ? 0 : Math.min(dt, maxGapMs)) : dt;
      at.push(t);
    }
    times.push(at);
  });
  return { times, duration: t };
}

/**
 * `Box` places `scale` units on the page: the area's left and top in the
 * canvas's coordinates, and its size in CSS pixels.
 */
export type Box = { left: number; top: number; width: number; height: number };

/**
 * `drawStroke` draws a stroke's points, up to the replay time `until` when
 * `times` is given, smoothed with quadratic curves through the midpoints
 * (ink.js `drawStroke`). A single point is a dot.
 */
export function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  box: Box,
  times?: ReadonlyArray<number>,
  until = Infinity,
): void {
  const { points } = stroke;
  let n = points.length / 2;
  if (times && until !== Infinity) {
    n = 0;
    while (n < times.length && times[n] <= until) n++;
  }
  if (n === 0) return;
  const sx = box.width / scale;
  const sy = box.height / scale;
  const px = (i: number) => box.left + points[i * 2] * sx;
  const py = (i: number) => box.top + points[i * 2 + 1] * sy;
  ctx.lineWidth = stroke.size;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = stroke.color;
  ctx.beginPath();
  ctx.moveTo(px(0), py(0));
  if (n === 1) ctx.lineTo(px(0), py(0));
  for (let i = 1; i + 1 < n; i++) {
    ctx.quadraticCurveTo(
      px(i),
      py(i),
      (px(i) + px(i + 1)) / 2,
      (py(i) + py(i + 1)) / 2,
    );
  }
  if (n > 1) ctx.lineTo(px(n - 1), py(n - 1));
  ctx.stroke();
}

/**
 * `distToSegment` is the distance from (`px`, `py`) to the segment from
 * (`ax`, `ay`) to (`bx`, `by`).
 */
function distToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const ab2 = abx * abx + aby * aby || 1;
  const t = Math.min(1, Math.max(0, ((px - ax) * abx + (py - ay) * aby) / ab2));
  return Math.hypot(px - (ax + t * abx), py - (ay + t * aby));
}

/**
 * `touchesStroke` reports whether the pixel point (`x`, `y`) of an area
 * `width` by `height` lies within `reach` pixels of the stroke, plus half
 * its width. It tests the polyline through the points; the curves drawn
 * through their midpoints stay inside it.
 */
export function touchesStroke(
  stroke: Stroke,
  x: number,
  y: number,
  width: number,
  height: number,
  reach: number,
): boolean {
  const { points } = stroke;
  const sx = width / scale;
  const sy = height / scale;
  const limit = reach + stroke.size / 2;
  if (points.length < 4) {
    return (
      points.length === 2 &&
      Math.hypot(points[0] * sx - x, points[1] * sy - y) <= limit
    );
  }
  for (let i = 2; i + 1 < points.length; i += 2) {
    const d = distToSegment(
      x,
      y,
      points[i - 2] * sx,
      points[i - 1] * sy,
      points[i] * sx,
      points[i + 1] * sy,
    );
    if (d <= limit) return true;
  }
  return false;
}
