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
import { displayName } from '../format';
import { cleanName, idPattern } from '../identity';
import { colorFor, isPaletteColor } from '../presence/names';
import { bodyMax, cleanBody, toMillis } from '../thread';
import { penColors, penSizes } from './pens';

/**
 * `scale` is the unit of every position: a note's anchor and its strokes'
 * points are integers from 0 to `scale`, the fraction of `area`'s width
 * and height. Presence cursors use 10,000; notes live on long pages whose
 * `area` can be the whole body, where a ten-thousandth of 30,000px would
 * put a stroke's points 3px apart.
 */
export const scale = 100000;

// Limits on what a note holds, enforced when it is written and again when
// it is read, since anyone with the API key can write anything. Text is cut
// by `cleanBody`, at a comment's length.
export const textMax = bodyMax;
export const maxStrokes = 40;
export const maxPoints = 4000;
// The longest an anchor's selector is, written or read (anchor.ts builds it).
export const maxSelector = 300;
// The most notes, and replies on one note, that are rendered: the newest.
export const maxNotes = 200;
export const maxReplies = 100;
// A pause between strokes, and a delta between points, replays at most
// this long (ms), so a sketch drawn over a coffee break replays in seconds.
export const maxGapMs = 600;
export const maxDeltaMs = 1000;

/**
 * `notePrefix` starts every note's key on the document root. Each note
 * lives under its own key, as comments do: a shared `notes` map created by
 * two first posts at once would keep only one of them.
 */
export const notePrefix = 'n_';

/**
 * `StoredStroke` is one stroke as the document keeps it: its points and the
 * milliseconds between them, each one comma-joined string. A posted stroke
 * never changes, so a string costs one CRDT element instead of one per
 * number (examples/react-drawing-comment/src/ink.js).
 */
export type StoredStroke = {
  color: string;
  size: number;
  points: string;
  dts: string;
};

/**
 * `Anchor` ties a note to the page element it was pinned on: `sel` finds the
 * element inside `area` (see `anchor.ts`), and (`fx`, `fy`) is the note's
 * point as a fraction of that element's box, in `scale` units. `h` is the
 * area's height in pixels when the note was posted, like the note's `w` for
 * its width: a sketch is stored as fractions of the area, so with both it is
 * drawn at the size it was drawn at, moved with its element. `k` is a hash
 * of the element's tag and opening text, kept for a path selector: a
 * sibling inserted before the element moves the path onto another one, and
 * `k` tells them apart. The note's `x` and `y` stay, as where it was drawn
 * and where it lands when the element is gone.
 */
export type Anchor = {
  sel: string;
  fx: number;
  fy: number;
  h?: number;
  k?: number;
};

/**
 * `NoteData` is one note as stored, under `n_<id>`. `createdAt` is epoch
 * milliseconds on the author's clock, written as a bigint (a Yorkie Long).
 */
export type NoteData = {
  author: string;
  name: string;
  color: string;
  text: string;
  createdAt: number | bigint;
  x: number;
  y: number;
  w: number;
  // Absent on notes posted without one, or where no element was under the
  // note's spot.
  anchor?: Anchor;
  strokes: Array<StoredStroke>;
  replies: Record<string, ReplyData>;
  resolved: boolean;
  // Who resolved the note and when (epoch ms, a bigint), while it is
  // resolved; reopening deletes both.
  resolvedBy?: Resolver;
  resolvedAt?: number | bigint;
};

/**
 * `Resolver` is the visitor who resolved a note: their id and the name
 * they went by then.
 */
export type Resolver = { id: string; name: string };

export type ReplyData = {
  author: string;
  name: string;
  text: string;
  createdAt: number | bigint;
};

/**
 * `AnnotationsRoot` is the root of a page's notes document.
 */
export type AnnotationsRoot = { [key: `n_${string}`]: NoteData };

/**
 * `Stroke` is a decoded stroke: `points` flat `[x0, y0, x1, y1, ...]` in
 * `scale` units, and `dts` one delay (ms) per point, the first one the pause
 * since the previous stroke.
 */
export type Stroke = {
  color: string;
  size: number;
  points: Array<number>;
  dts: Array<number>;
};

export type ReplyView = {
  id: string;
  authorId: string;
  name: string;
  text: string;
  createdAt: number;
};

/**
 * `NoteView` is a note as the layer renders it. `number` counts notes from
 * the oldest, 1 up; `createdAt` is NaN when unknown, `w` 0.
 */
export type NoteView = {
  id: string;
  number: number;
  authorId: string;
  name: string;
  color: string;
  text: string;
  createdAt: number;
  x: number;
  y: number;
  w: number;
  // Where the note was pinned on the page, when it holds a usable anchor.
  anchor?: Anchor;
  strokes: Array<Stroke>;
  replies: Array<ReplyView>;
  // Replies past `maxReplies`, the oldest, left out.
  earlier: number;
  resolved: boolean;
  // Who resolved the note and when, read only while it is resolved; absent
  // when unknown (a note resolved by an older client, or a malformed
  // value). The id is there only when it is a valid one, so a visitor's
  // other tabs can tell their own resolve.
  resolvedBy?: { id?: string; name: string };
  resolvedAt?: number;
  mine: boolean;
};

/**
 * `NoteInput` is what a visitor posts.
 */
export type NoteInput = {
  id: string;
  author: string;
  name: string;
  color: string;
  text: string;
  createdAt: number;
  x: number;
  y: number;
  w: number;
  anchor?: Anchor;
  strokes: ReadonlyArray<Stroke>;
};

/**
 * `isRecord` reports whether `value` is an object, a plain one or a Yorkie
 * object proxy, and not an array or an array proxy.
 */
export function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !isList(value);
}

/**
 * `isList` reports whether `value` is an array or a Yorkie array proxy,
 * which is not an `Array` but has a length and an iterator.
 */
export function isList(value: unknown): value is ArrayLike<unknown> {
  if (Array.isArray(value)) return true;
  if (typeof value !== 'object' || value === null) return false;
  const list = value as { length?: unknown; [Symbol.iterator]?: unknown };
  return (
    typeof list.length === 'number' &&
    typeof list[Symbol.iterator] === 'function'
  );
}

/**
 * `unit` reads a position in `scale` units: a finite number, clamped and
 * rounded, or undefined.
 */
export function unit(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.round(Math.min(scale, Math.max(0, value)));
}

/**
 * `toUnit` converts a pixel offset into an area `size` pixels long to
 * `scale` units.
 */
export function toUnit(px: number, size: number): number {
  if (!(size > 0) || !Number.isFinite(px)) return 0;
  return Math.round(Math.min(1, Math.max(0, px / size)) * scale);
}

/**
 * `fromUnit` converts `scale` units back to pixels of an area `size` long.
 */
export function fromUnit(value: number, size: number): number {
  return (value / scale) * size;
}

/**
 * `readAnchor` reads a note's anchor: a selector no longer than
 * `maxSelector` and two finite fractions within `scale`, the area's height
 * when posted if that is a positive number, and the element's hash if it is
 * a 32-bit unsigned integer. Anything else, and anything that throws on
 * read, is no anchor (an unusable height or hash is only left out). How the selector is resolved is `anchor.ts`'s to guard.
 */
export function readAnchor(raw: unknown): Anchor | undefined {
  try {
    if (!isRecord(raw)) return undefined;
    const { sel, fx, fy, h, k } = raw;
    if (typeof sel !== 'string' || sel === '' || sel.length > maxSelector) {
      return undefined;
    }
    for (const f of [fx, fy]) {
      if (typeof f !== 'number' || !Number.isFinite(f)) return undefined;
      if (f < 0 || f > scale) return undefined;
    }
    const anchor: Anchor = { sel, fx: Math.round(fx), fy: Math.round(fy) };
    if (typeof h === 'number' && Number.isFinite(h) && h > 0) {
      anchor.h = Math.min(scale, Math.max(1, Math.round(h)));
    }
    if (
      typeof k === 'number' &&
      Number.isInteger(k) &&
      k >= 0 &&
      k <= 0xffffffff
    ) {
      anchor.k = k;
    }
    return anchor;
  } catch {
    return undefined;
  }
}

/**
 * `penColor` reads a stroke or author color: palette colors only, since
 * colors arrive from anyone with the API key.
 */
function penColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && isPaletteColor(value) ? value : fallback;
}

/**
 * `penSize` reads a stroke size, the middle size when it is not one of
 * `penSizes`.
 */
function penSize(value: unknown): number {
  return typeof value === 'number' && penSizes.some((p) => p.size === value)
    ? value
    : penSizes[1].size;
}

/**
 * `encodeStroke` packs a stroke for the document.
 */
export function encodeStroke(stroke: Stroke): StoredStroke {
  return {
    color: stroke.color,
    size: stroke.size,
    points: stroke.points.join(','),
    dts: stroke.dts.join(','),
  };
}

// The longest a stored list of numbers is read: `maxPoints` pairs of
// "100000," is far past anything honest, and a longer string is cut before
// it is split, so a hostile one costs nothing more.
const maxListChars = maxPoints * 2 * 7;

/**
 * `decodeList` splits a comma-joined string into finite numbers, reading at
 * most `limit` of them; anything else is an empty list.
 */
function decodeList(raw: unknown, limit: number): Array<number> {
  if (typeof raw !== 'string' || raw === '') return [];
  const parts = raw.slice(0, maxListChars).split(',', limit);
  const out: Array<number> = [];
  for (const part of parts) {
    const n = Number(part);
    out.push(Number.isFinite(n) ? n : NaN);
  }
  return out;
}

/**
 * `readStrokes` reads a note's or a draft's strokes, keeping at most
 * `maxStrokes` strokes and `maxPoints` points in all; a point that is not
 * a pair of numbers is dropped, and so is a stroke left with none. With
 * `timed`, it reads each stroke's delays too, clamped to [0, `maxDeltaMs`].
 */
export function readStrokes(raw: unknown, timed: boolean): Array<Stroke> {
  if (!isList(raw)) return [];
  const strokes: Array<Stroke> = [];
  let budget = maxPoints;
  const count = Math.min(raw.length, maxStrokes);
  for (let i = 0; i < count && budget > 0; i++) {
    const item = raw[i];
    if (!isRecord(item)) continue;
    const flat = decodeList(item.points, budget * 2);
    const delays = timed ? decodeList(item.dts, flat.length / 2 + 1) : [];
    const points: Array<number> = [];
    const dts: Array<number> = [];
    for (let p = 0; p + 1 < flat.length; p += 2) {
      const x = unit(flat[p]);
      const y = unit(flat[p + 1]);
      if (x === undefined || y === undefined) continue;
      points.push(x, y);
      const dt = delays[p / 2];
      dts.push(
        Number.isFinite(dt)
          ? Math.round(Math.min(maxDeltaMs, Math.max(0, dt)))
          : 0,
      );
    }
    if (points.length === 0) continue;
    budget -= points.length / 2;
    strokes.push({
      color: penColor(item.color, penColors[0].color),
      size: penSize(item.size),
      points,
      dts,
    });
  }
  return strokes;
}

/**
 * `capStrokes` returns `strokes` cut to the note limits: at most
 * `maxStrokes` strokes and `maxPoints` points, positions clamped, colors
 * and sizes from the pens. It writes what the reader would read anyway.
 */
export function capStrokes(strokes: ReadonlyArray<Stroke>): Array<Stroke> {
  const out: Array<Stroke> = [];
  let budget = maxPoints;
  for (const stroke of strokes.slice(0, maxStrokes)) {
    if (budget <= 0) break;
    const points: Array<number> = [];
    const dts: Array<number> = [];
    for (let p = 0; p + 1 < stroke.points.length && budget > 0; p += 2) {
      const x = unit(stroke.points[p]);
      const y = unit(stroke.points[p + 1]);
      if (x === undefined || y === undefined) continue;
      points.push(x, y);
      const dt = stroke.dts[p / 2];
      dts.push(
        Number.isFinite(dt)
          ? Math.round(Math.min(maxDeltaMs, Math.max(0, dt)))
          : 0,
      );
      budget--;
    }
    if (points.length === 0) continue;
    out.push({
      color: penColor(stroke.color, penColors[0].color),
      size: penSize(stroke.size),
      points,
      dts,
    });
  }
  return out;
}

/**
 * `keyOf` is the root key of a note.
 */
function keyOf(noteId: string): `n_${string}` {
  return `${notePrefix}${noteId}`;
}

/**
 * `entryOf` returns the stored note for `noteId`, or undefined when the id
 * is not a valid key or the entry is not an object.
 */
function entryOf(root: AnnotationsRoot, noteId: string): NoteData | undefined {
  if (typeof noteId !== 'string' || !idPattern.test(noteId)) return undefined;
  const entry = (root as Record<string, unknown>)[keyOf(noteId)];
  return isRecord(entry) ? (entry as NoteData) : undefined;
}

/**
 * `addNote` stores a note under its own root key, with an empty replies
 * map made up front so two first replies at once both survive. It reports
 * whether the note was written: an invalid or used id, or a note with
 * neither text nor a stroke, writes nothing.
 */
export function addNote(root: AnnotationsRoot, input: NoteInput): boolean {
  if (!idPattern.test(input.id) || !idPattern.test(input.author)) return false;
  const key = keyOf(input.id);
  if ((root as Record<string, unknown>)[key] !== undefined) return false;
  const strokes = capStrokes(input.strokes);
  const text = cleanBody(input.text) ?? '';
  const x = unit(input.x);
  const y = unit(input.y);
  if ((!text && strokes.length === 0) || x === undefined || y === undefined) {
    return false;
  }
  const createdAt = Number.isFinite(input.createdAt)
    ? Math.floor(input.createdAt)
    : Date.now();
  const width = Number.isFinite(input.w) ? Math.round(input.w) : 0;
  const anchor = readAnchor(input.anchor);
  root[key] = {
    author: input.author,
    name: cleanName(input.name),
    color: penColor(input.color, colorFor(input.name)),
    text,
    createdAt: BigInt(createdAt),
    x,
    y,
    w: Math.min(scale, Math.max(0, width)),
    // Written with the note, never as a later edit: a note never moves.
    ...(anchor ? { anchor } : {}),
    strokes: strokes.map(encodeStroke),
    replies: {},
    resolved: false,
  };
  return true;
}

/**
 * `addReply` adds a reply under its own id in the note's replies map. It
 * reports whether the reply was written.
 */
export function addReply(
  root: AnnotationsRoot,
  noteId: string,
  reply: {
    id: string;
    author: string;
    name: string;
    text: string;
    createdAt: number;
  },
): boolean {
  const note = entryOf(root, noteId);
  if (!note || !idPattern.test(reply.id) || !idPattern.test(reply.author)) {
    return false;
  }
  const text = cleanBody(reply.text);
  if (!text) return false;
  // A note written by another client without its map gets one now; only
  // a malformed note can race here.
  if (!isRecord(note.replies)) note.replies = {};
  if (note.replies[reply.id] !== undefined) return false;
  note.replies[reply.id] = {
    author: reply.author,
    name: cleanName(reply.name),
    text,
    createdAt: BigInt(
      Number.isFinite(reply.createdAt)
        ? Math.floor(reply.createdAt)
        : Date.now(),
    ),
  };
  return true;
}

/**
 * `setResolved` resolves or reopens a note. Anyone can, as in the example.
 * Resolving records `by`, when it is a valid visitor, and the time `at`;
 * reopening deletes both, so a later resolve never shows an earlier
 * resolver.
 */
export function setResolved(
  root: AnnotationsRoot,
  noteId: string,
  resolved: boolean,
  by?: Resolver,
  at: number = Date.now(),
): boolean {
  const note = entryOf(root, noteId);
  if (!note) return false;
  note.resolved = resolved;
  if (!resolved) {
    if (note.resolvedBy !== undefined) delete note.resolvedBy;
    if (note.resolvedAt !== undefined) delete note.resolvedAt;
    return true;
  }
  if (by && typeof by.id === 'string' && idPattern.test(by.id)) {
    note.resolvedBy = {
      id: by.id,
      name: typeof by.name === 'string' ? cleanName(by.name) : '',
    };
  } else if (note.resolvedBy !== undefined) {
    delete note.resolvedBy;
  }
  note.resolvedAt = BigInt(Number.isFinite(at) ? Math.floor(at) : Date.now());
  return true;
}

/**
 * `removeNote` deletes the note if `authorId` wrote it, and reports whether
 * it did.
 */
export function removeNote(
  root: AnnotationsRoot,
  noteId: string,
  authorId: string,
): boolean {
  const note = entryOf(root, noteId);
  if (!note || note.author !== authorId) return false;
  delete (root as Record<string, unknown>)[keyOf(noteId)];
  return true;
}

/**
 * `readNotes` turns the root into views, oldest first, numbered from 1. It
 * never throws: an entry that is not a well-formed note is skipped, text and
 * names get the write-time caps, and only the newest `maxNotes` notes come
 * back. Strokes are decoded through `cache`, keyed by note id, since a
 * posted sketch never changes.
 */
export function readNotes(
  root: unknown,
  viewerId?: string,
  cache?: StrokeCache,
): Array<NoteView> {
  let keys: Array<string>;
  try {
    keys = isRecord(root) ? Object.keys(root) : [];
  } catch {
    return [];
  }
  // Order first, from each note's time alone, so only the newest notes are
  // read in full.
  const order: Array<{
    id: string;
    at: number;
    entry: Record<string, any>;
  }> = [];
  for (const key of keys) {
    try {
      if (!key.startsWith(notePrefix)) continue;
      const id = key.slice(notePrefix.length);
      if (!idPattern.test(id)) continue;
      const entry = (root as Record<string, unknown>)[key];
      if (!isRecord(entry)) continue;
      order.push({ id, at: toMillis(entry.createdAt), entry });
    } catch {
      // A proxy that throws on read is as good as malformed.
    }
  }
  const time = (t: number) => (Number.isNaN(t) ? -Infinity : t);
  order.sort((a, b) => time(a.at) - time(b.at) || (a.id < b.id ? -1 : 1));
  // Validate every entry before the window is cut, so entries that would
  // not render cannot take the newest slots, and number the valid ones:
  // numbers count every valid note, so the newest keep theirs when older
  // ones fall out of the window.
  const valid: Array<(typeof order)[number] & { number: number }> = [];
  for (const item of order) {
    try {
      if (toView(item.id, item.at, item.entry, viewerId, true)) {
        valid.push({ ...item, number: valid.length + 1 });
      }
    } catch {
      // Skipped, as above.
    }
  }
  const views: Array<NoteView> = [];
  for (const { id, at, entry, number } of valid.slice(-maxNotes)) {
    try {
      // A note whose strokes all fail to read and has no text drops out
      // here, leaving its number unused rather than renumbering the rest.
      const view = toView(id, at, entry, viewerId, false, cache);
      if (view) views.push({ ...view, number });
    } catch {
      // Skipped, as above.
    }
  }
  cache?.keep(new Set(views.map((v) => v.id)));
  return views;
}

/**
 * `toView` validates one stored note. With `light`, it only checks that
 * the note would render, without reading its strokes and replies.
 */
function toView(
  id: string,
  createdAt: number,
  note: Record<string, any>,
  viewerId: string | undefined,
  light: boolean,
  cache?: StrokeCache,
): Omit<NoteView, 'number'> | undefined {
  if (typeof note.author !== 'string') return undefined;
  const x = unit(note.x);
  const y = unit(note.y);
  if (x === undefined || y === undefined) return undefined;
  const text =
    typeof note.text === 'string' ? (cleanBody(note.text) ?? '') : '';
  const hasStrokes = isList(note.strokes) && note.strokes.length > 0;
  if (!text && !hasStrokes) return undefined;
  const name = displayName(
    typeof note.name === 'string' ? cleanName(note.name) : '',
  );
  const anchor = readAnchor(note.anchor);
  const base = {
    id,
    authorId: note.author,
    name,
    color: penColor(note.color, colorFor(name)),
    text,
    createdAt,
    x,
    y,
    w:
      typeof note.w === 'number' && Number.isFinite(note.w) && note.w > 0
        ? Math.min(scale, Math.round(note.w))
        : 0,
    ...(anchor ? { anchor } : {}),
    resolved: note.resolved === true,
    ...(note.resolved === true ? readResolution(note) : {}),
    mine: !!viewerId && note.author === viewerId,
  };
  if (light) {
    return { ...base, strokes: [], replies: [], earlier: 0 };
  }
  const strokes = cache
    ? cache.read(id, note.strokes)
    : readStrokes(note.strokes, true);
  if (!text && strokes.length === 0) return undefined;
  const { replies, earlier } = readReplies(note.replies);
  return { ...base, strokes, replies, earlier };
}

/**
 * `readResolution` reads who resolved a note and when. A field that is
 * missing, malformed or throws on read is left out rather than hiding the
 * note; the name gets the write-time cleaning.
 */
function readResolution(
  note: Record<string, any>,
): Pick<NoteView, 'resolvedBy' | 'resolvedAt'> {
  const out: Pick<NoteView, 'resolvedBy' | 'resolvedAt'> = {};
  try {
    const by = note.resolvedBy;
    if (isRecord(by) && typeof by.name === 'string') {
      const name = displayName(cleanName(by.name));
      const id = by.id;
      out.resolvedBy =
        typeof id === 'string' && idPattern.test(id) ? { id, name } : { name };
    }
  } catch {
    // Left out.
  }
  try {
    const at = toMillis(note.resolvedAt);
    if (!Number.isNaN(at)) out.resolvedAt = at;
  } catch {
    // Left out.
  }
  return out;
}

/**
 * `readReplies` reads a note's replies, oldest first, keeping the newest
 * `maxReplies`.
 */
function readReplies(raw: unknown): {
  replies: Array<ReplyView>;
  earlier: number;
} {
  if (!isRecord(raw)) return { replies: [], earlier: 0 };
  const all: Array<ReplyView> = [];
  for (const id of Object.keys(raw)) {
    try {
      if (!idPattern.test(id)) continue;
      const reply = raw[id];
      if (!isRecord(reply) || typeof reply.author !== 'string') continue;
      if (typeof reply.text !== 'string') continue;
      const text = cleanBody(reply.text);
      if (!text) continue;
      all.push({
        id,
        authorId: reply.author,
        name: displayName(
          typeof reply.name === 'string' ? cleanName(reply.name) : '',
        ),
        text,
        createdAt: toMillis(reply.createdAt),
      });
    } catch {
      // Skipped.
    }
  }
  const time = (t: number) => (Number.isNaN(t) ? -Infinity : t);
  all.sort(
    (a, b) => time(a.createdAt) - time(b.createdAt) || (a.id < b.id ? -1 : 1),
  );
  const earlier = Math.max(0, all.length - maxReplies);
  return { replies: all.slice(earlier), earlier };
}

/**
 * `StrokeCache` keeps decoded strokes per note. A note's strokes are read
 * again only when their stored strings change, which honest clients never
 * do after posting.
 */
export class StrokeCache {
  private entries = new Map<string, { raw: string; strokes: Array<Stroke> }>();

  /**
   * `read` returns the decoded strokes of note `id`.
   */
  public read(id: string, raw: unknown): Array<Stroke> {
    const sig = signature(raw);
    const hit = this.entries.get(id);
    if (hit && hit.raw === sig) return hit.strokes;
    const strokes = readStrokes(raw, true);
    this.entries.set(id, { raw: sig, strokes });
    return strokes;
  }

  /**
   * `keep` drops every entry but `ids`.
   */
  public keep(ids: Set<string>): void {
    for (const id of this.entries.keys()) {
      if (!ids.has(id)) this.entries.delete(id);
    }
  }
}

/**
 * `signature` is a cheap fingerprint of stored strokes: their count and
 * the length and ends of each string, which tells an edit apart from the
 * same strokes read again.
 */
function signature(raw: unknown): string {
  if (!isList(raw)) return '';
  const parts: Array<string> = [String(raw.length)];
  const count = Math.min(raw.length, maxStrokes);
  for (let i = 0; i < count; i++) {
    const item = raw[i];
    if (!isRecord(item)) {
      parts.push('-');
      continue;
    }
    const p = typeof item.points === 'string' ? item.points : '';
    const d = typeof item.dts === 'string' ? item.dts : '';
    // Only short scalars go in: a huge string or an object whose toString
    // returns its whole JSON would cost every render.
    const c = typeof item.color === 'string' ? item.color.slice(0, 16) : '';
    const z = typeof item.size === 'number' ? item.size : '';
    parts.push(
      `${c}/${z}/${p.length}:${p.slice(0, 16)}:${p.slice(-16)}/${d.length}:${d.slice(-16)}`,
    );
  }
  return parts.join('|');
}

/**
 * `Draft` is a sketch a visitor is drawing and has not posted: its anchor
 * and its strokes, without delays. It travels whole in presence.
 */
export type Draft = {
  x: number;
  y: number;
  strokes: Array<Stroke>;
};

/**
 * `EncodedDraft` is a draft as presence carries it.
 */
export type EncodedDraft = {
  x: number;
  y: number;
  strokes: Array<{ color: string; size: number; points: string }>;
};

/**
 * `SentDraft` is the presence `draft` field: a draft, or null for none.
 */
/* eslint-disable @typescript-eslint/no-restricted-types --
 * Presence travels as JSON, where null is the value for "no draft";
 * undefined would drop the key and leave the old sketch. */
export type SentDraft = EncodedDraft | null;
/* eslint-enable @typescript-eslint/no-restricted-types */

/**
 * `encodeDraft` packs a draft for presence.
 */
export function encodeDraft(draft: Draft): EncodedDraft {
  return {
    x: draft.x,
    y: draft.y,
    strokes: draft.strokes.map((s) => ({
      color: s.color,
      size: s.size,
      points: s.points.join(','),
    })),
  };
}

/**
 * `Visitor` is another visitor's presence, read defensively.
 */
export type Visitor = { name: string; color: string; draft?: Draft };

/**
 * `readVisitor` reads a peer's raw presence, or undefined when it is not
 * an object. A draft keeps the note limits; a draft with no strokes is a
 * pin and is read when its anchor is.
 */
export function readVisitor(raw: unknown): Visitor | undefined {
  if (!isRecord(raw)) return undefined;
  const name = displayName(
    typeof raw.name === 'string' ? cleanName(raw.name) : '',
  );
  const visitor: Visitor = { name, color: penColor(raw.color, colorFor(name)) };
  const draft = raw.draft;
  if (isRecord(draft)) {
    const x = unit(draft.x);
    const y = unit(draft.y);
    if (x !== undefined && y !== undefined) {
      visitor.draft = { x, y, strokes: readStrokes(draft.strokes, false) };
    }
  }
  return visitor;
}

/**
 * `Bounds` is a box in `scale` units.
 */
export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

/**
 * `boundsOf` returns the box around the points of `strokes`, or undefined
 * when there are none.
 */
export function boundsOf(strokes: ReadonlyArray<Stroke>): Bounds | undefined {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { points } of strokes) {
    for (let i = 0; i + 1 < points.length; i += 2) {
      minX = Math.min(minX, points[i]);
      maxX = Math.max(maxX, points[i]);
      minY = Math.min(minY, points[i + 1]);
      maxY = Math.max(maxY, points[i + 1]);
    }
  }
  return minX === Infinity ? undefined : { minX, minY, maxX, maxY };
}

/**
 * `anchorOf` is where a sketch's marker pins: the top-right corner of its
 * box, as in the example.
 */
export function anchorOf(
  strokes: ReadonlyArray<Stroke>,
): { x: number; y: number } | undefined {
  const box = boundsOf(strokes);
  return box ? { x: box.maxX, y: box.minY } : undefined;
}

/**
 * `drift` is how far the area's width now differs from the width a note
 * was drawn at, as a fraction of the latter: 0.25 for a quarter. It is 0
 * when either width is unknown.
 */
export function drift(drawnAt: number, now: number): number {
  if (!(drawnAt > 0) || !(now > 0)) return 0;
  return Math.abs(now - drawnAt) / drawnAt;
}

// A note drawn at a width this far off from the viewer's is marked.
export const driftLimit = 0.1;
