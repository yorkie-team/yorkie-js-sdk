// Sketches live in board coordinates: whole CSS pixels measured from the
// board's centre, so a sketch keeps its shape on every screen and each
// viewer pans and scales the board to fit their window.

export const penColors = [
  '#332e2b',
  '#f44954',
  '#fc8539',
  '#fdc433',
  '#23c176',
  '#3c9af1',
  '#855cf9',
  '#c2bdba',
  '#fefdfb',
];
export const penSizes = [2, 4, 8];
// The eraser's reach, in board pixels, around the pointer.
export const eraserReach = 10;
// Segments per curve when the eraser tests a smoothed stroke.
const curveSteps = 8;
// A stroke longer than this is finished and a new one continues from its
// last point, so one presence update or document string stays small.
export const maxStrokePoints = 300;
// Pauses between strokes longer than this are shortened on replay.
export const maxGapMs = 600;

/**
 * `encodePoints` turns a flat `[x0, y0, x1, y1, ...]` array (or a list of
 * time deltas) into the string stored in the document. A finished stroke
 * never changes, so one string is much lighter than an array holding a
 * CRDT element per number.
 */
export function encodePoints(points) {
  return points.join(',');
}

/**
 * `decodePoints` reverses `encodePoints`.
 */
export function decodePoints(encoded) {
  return encoded ? encoded.split(',').map(Number) : [];
}

/**
 * `encodeStroke` packs a stroke being drawn (`points` and `dts` as arrays)
 * into its stored form.
 */
export function encodeStroke({ color, size, points, dts }) {
  return {
    color,
    size,
    points: encodePoints(points),
    dts: encodePoints(dts),
  };
}

/**
 * `decodeStroke` unpacks a stored stroke. `times` holds when each point was
 * drawn, in milliseconds from the start of the sketch, given the time the
 * stroke started at.
 */
export function decodeStroke(stored, start = 0) {
  const points = decodePoints(stored.points);
  const dts = decodePoints(stored.dts);
  const times = [];
  let t = start;
  for (let i = 0; i < points.length / 2; i++) {
    // The first delta is the pause since the previous stroke.
    t += i === 0 ? Math.min(dts[0] ?? 0, maxGapMs) : (dts[i] ?? 0);
    times.push(t);
  }
  return { color: stored.color, size: stored.size, points, times };
}

/**
 * `decodeSketch` unpacks the strokes of one comment, timed one after the
 * other, and returns them with the sketch's total duration.
 */
export function decodeSketch(strokes = []) {
  const decoded = [];
  let end = 0;
  for (const stored of strokes) {
    const stroke = decodeStroke(stored, end);
    if (stroke.times.length) end = stroke.times.at(-1);
    decoded.push(stroke);
  }
  return { strokes: decoded, duration: end };
}

/**
 * `bounds` returns the box `{ minX, minY, maxX, maxY }` around the points
 * of `strokes`, or null if there are none.
 */
export function bounds(strokes) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const { points } of strokes) {
    for (let i = 0; i < points.length; i += 2) {
      minX = Math.min(minX, points[i]);
      maxX = Math.max(maxX, points[i]);
      minY = Math.min(minY, points[i + 1]);
      maxY = Math.max(maxY, points[i + 1]);
    }
  }
  return minX === Infinity ? null : { minX, minY, maxX, maxY };
}

/**
 * `drawStroke` draws the points of one stroke drawn up to time `until`
 * (all of them if omitted), smoothing it with quadratic curves through the
 * midpoints between its points. `view` places the board on the screen
 * (see `viewFor` in App.jsx).
 */
export function drawStroke(ctx, stroke, view, until = Infinity) {
  const { points, times, color, size } = stroke;
  let n = points.length / 2;
  if (times && until !== Infinity) {
    n = 0;
    while (n < times.length && times[n] <= until) n++;
  }
  if (n === 0) return;
  const px = (i) => view.cx + (points[i * 2] + view.x) * view.scale;
  const py = (i) => view.cy + (points[i * 2 + 1] + view.y) * view.scale;

  ctx.save();
  ctx.lineWidth = size * view.scale;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  // White ink gets a faint edge so it still shows on the light board.
  if (color === '#fefdfb') {
    ctx.shadowColor = 'rgb(51 46 43 / 45%)';
    ctx.shadowBlur = 2;
  }
  ctx.beginPath();
  ctx.moveTo(px(0), py(0));
  // A single point: a dot.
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
  ctx.restore();
}

/**
 * `distToSegment` calculates the distance from a point to a line segment.
 */
function distToSegment(px, py, ax, ay, bx, by) {
  const abx = bx - ax,
    aby = by - ay;
  const ab2 = abx * abx + aby * aby || 1;
  const t = Math.min(1, Math.max(0, ((px - ax) * abx + (py - ay) * aby) / ab2));
  return Math.hypot(px - (ax + t * abx), py - (ay + t * aby));
}

/**
 * `smoothedPath` flattens the path `drawStroke` paints, quadratic curves
 * through the midpoints, into a polyline of board points.
 */
function smoothedPath(points) {
  const n = points.length / 2;
  const out = [points[0], points[1]];
  let sx = points[0],
    sy = points[1];
  for (let i = 1; i + 1 < n; i++) {
    const cx = points[i * 2],
      cy = points[i * 2 + 1];
    const ex = (cx + points[i * 2 + 2]) / 2,
      ey = (cy + points[i * 2 + 3]) / 2;
    for (let k = 1; k <= curveSteps; k++) {
      const t = k / curveSteps,
        u = 1 - t;
      out.push(
        u * u * sx + 2 * u * t * cx + t * t * ex,
        u * u * sy + 2 * u * t * cy + t * t * ey,
      );
    }
    sx = ex;
    sy = ey;
  }
  if (n > 1) out.push(points[n * 2 - 2], points[n * 2 - 1]);
  return out;
}

/**
 * `touchesStroke` reports whether the board point (`x`, `y`) is within the
 * eraser's reach of the stroke as it is drawn on the canvas.
 */
export function touchesStroke(points, x, y) {
  if (points.length === 2) {
    return Math.hypot(points[0] - x, points[1] - y) <= eraserReach;
  }
  const path = smoothedPath(points);
  for (let i = 2; i < path.length; i += 2) {
    const d = distToSegment(
      x,
      y,
      path[i - 2],
      path[i - 1],
      path[i],
      path[i + 1],
    );
    if (d <= eraserReach) return true;
  }
  return false;
}
