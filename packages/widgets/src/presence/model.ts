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
import { cleanName } from '../identity';
import { inkScale, maxPoints } from './ink';
import { colorFor, initialOf, isPaletteColor } from './names';

/**
 * `PresenceState` is a visitor's presence in the widget's document.
 * Coordinates are ink units, 0..10000 of the area's width and height.
 */
/* eslint-disable @typescript-eslint/no-restricted-types --
 * Presence travels as JSON, where null is the value for "no cursor" and
 * "no ink"; undefined would drop the key and leave the old value. */
export type PresenceState = {
  name: string;
  color: string;
  cursor: { x: number; y: number } | null;
  ink: { points: Array<number> } | null;
};
/* eslint-enable @typescript-eslint/no-restricted-types */

/**
 * `readPeer` reads a peer's raw presence into a `PresenceState`, or
 * undefined when it is not an object. Anyone with the API key can write
 * any presence, so every field is checked: names are cleaned like comment
 * names, colors must come from the palette, coordinates are clamped and
 * rounded, and ink keeps its newest `maxPoints` points.
 */
export function readPeer(raw: unknown): PresenceState | undefined {
  if (!isRecord(raw)) return undefined;
  const name = displayName(
    typeof raw.name === 'string' ? cleanName(raw.name) : '',
  );
  const color =
    typeof raw.color === 'string' && isPaletteColor(raw.color)
      ? raw.color
      : colorFor(name);
  return { name, color, cursor: readCursor(raw.cursor), ink: readInk(raw.ink) };
}

/**
 * `isRecord` reports whether `value` is a plain object, not an array.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * `coordinate` reads an ink coordinate, clamped and rounded, or undefined
 * when `value` is not a finite number.
 */
function coordinate(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.round(Math.min(inkScale, Math.max(0, value)));
}

/**
 * `readCursor` reads a cursor, or null when it is missing or malformed.
 */
function readCursor(raw: unknown): PresenceState['cursor'] {
  if (!isRecord(raw)) return null;
  const x = coordinate(raw.x);
  const y = coordinate(raw.y);
  return x === undefined || y === undefined ? null : { x, y };
}

/**
 * `readInk` reads a stroke's valid points, or null when none are left.
 */
function readInk(raw: unknown): PresenceState['ink'] {
  if (!isRecord(raw) || !Array.isArray(raw.points)) return null;
  const all = raw.points;
  // An odd length has lost its pairing; there is no telling which half.
  if (all.length % 2 !== 0) return null;
  // Only the newest points are read, so a huge array costs nothing more.
  const points: Array<number> = [];
  for (
    let i = Math.max(0, all.length - maxPoints * 2);
    i < all.length;
    i += 2
  ) {
    const x = coordinate(all[i]);
    const y = coordinate(all[i + 1]);
    if (x !== undefined && y !== undefined) points.push(x, y);
  }
  return points.length ? { points } : null;
}

// The stack shows at most this many avatar dots, the visitor's own first.
export const maxShown = 5;

export type PeerEntry = { clientID: string; presence: PresenceState };

export type StackDot = {
  clientID: string;
  name: string;
  color: string;
  initial: string;
  self: boolean;
};

export type StackSummary = {
  // Everyone here, the visitor included: at least 1.
  count: number;
  shown: Array<StackDot>;
  // Visitors beyond `shown`, drawn as "+K".
  rest: number;
  // The screen-reader sentence.
  label: string;
};

/**
 * `summarize` lays out the stack: the visitor first, then the others in
 * the order given, at most `maxShown` dots and a count of the rest. The
 * visitor counts even before their own presence shows up in `peers`.
 */
export function summarize(
  peers: ReadonlyArray<PeerEntry>,
  selfId: string,
): StackSummary {
  const self = peers.find((p) => p.clientID === selfId);
  const others = peers.filter((p) => p.clientID !== selfId);
  const ordered = self ? [self, ...others] : others;
  const count = others.length + 1;
  const shown = ordered.slice(0, maxShown).map((p) => ({
    clientID: p.clientID,
    name: p.presence.name,
    color: p.presence.color,
    initial: initialOf(p.presence.name),
    self: p === self,
  }));
  return {
    count,
    shown,
    rest: Math.max(0, ordered.length - shown.length),
    label: hereLabel(others.length),
  };
}

/**
 * `hereLabel` is the screen-reader sentence for `others` visitors besides
 * this one.
 */
export function hereLabel(others: number): string {
  if (others <= 0) return 'You are the only one here.';
  return `You and ${others} ${others === 1 ? 'other' : 'others'} are here.`;
}
