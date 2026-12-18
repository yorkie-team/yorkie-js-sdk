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
import { maxTime, type ReactionEmoji } from './thread';

/**
 * `blank` is the face of an unused tile: the tile stays, with no figure, like
 * an unused position on an arrivals board.
 */
export const blank = '';

/**
 * `digits` splits a count into flap tiles, at least `min` of them. The
 * positions the count does not reach are blank, never a zero, so 2 reads
 * as a lone 2 and not as "zero two". The last tile always shows a figure,
 * so 0 is a blank and a 0.
 */
export function digits(count: number, min = 2): Array<string> {
  const figures = String(Math.max(0, Math.floor(count))).split('');
  const unused = Math.max(0, min - figures.length);
  return [...Array<string>(unused).fill(blank), ...figures];
}

// Compact units for view counts, largest first. Counts under a million are
// shown in full.
const units: Array<[number, string]> = [
  [1e12, 'T'],
  [1e9, 'B'],
  [1e6, 'M'],
];

/**
 * `viewFaces` splits a view count into flap tiles. Counts up to 999,999 show
 * every digit, with a blank tile in front of a single one. From a million
 * on, the count is compact: `1.2M`, `12M`, `120M`, `1.2B`, with one decimal
 * only under 10 and a `.0` dropped (`1M`). The cut truncates rather than
 * rounds, so 1,999,999 reads `1.9M` and the face never overstates the
 * count. A negative count shows as zero, like `digits`; NaN or an infinite
 * count is unknown and shows dashes, the same as a count that could not be
 * read.
 */
export function viewFaces(count: number): Array<string> {
  if (!Number.isFinite(count)) return ['–', '–'];
  const n = Math.max(0, Math.floor(count));
  for (const [unit, suffix] of units) {
    if (n < unit) continue;
    const tenths = Math.floor(n / (unit / 10));
    const face =
      tenths < 100 && tenths % 10 !== 0
        ? `${Math.floor(tenths / 10)}.${tenths % 10}`
        : String(Math.floor(n / unit));
    return (face + suffix).split('');
  }
  return digits(n);
}

/**
 * `viewsLabel` is the screen-reader text for a view count: the full number
 * with en-US grouping, as in "1 view." or "1,234,567 views.". A negative
 * count reads as zero and an unknown one as "Views unavailable.".
 */
export function viewsLabel(count: number): string {
  if (!Number.isFinite(count)) return 'Views unavailable.';
  const n = Math.max(0, Math.floor(count));
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'view' : 'views'}.`;
}

const months = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
];

/**
 * `TimeFace` is what a row's time tiles show. In `tiles`, `:`, `’` and ` `
 * are separators drawn between tiles rather than tiles of their own.
 */
export type TimeFace = { tiles: Array<string>; iso: string; label: string };

/**
 * `timeFace` formats a comment time like an arrivals board: `14:02` for
 * today, `DEC 09` for earlier this year, and `DEC 09 ’25` for an older
 * year. A time in the future (a fast author clock) reads as now. An unknown
 * or out-of-range time gets an empty face rather than throwing.
 */
export function timeFace(ms: number, now: number = Date.now()): TimeFace {
  if (!Number.isFinite(ms) || Math.abs(ms) > maxTime) {
    return { tiles: [], iso: '', label: '' };
  }
  const at = new Date(Math.min(ms, now));
  const today = new Date(now);
  const pad = (n: number) => String(n).padStart(2, '0');
  let face: string;
  if (at.toDateString() === today.toDateString()) {
    face = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  } else {
    face = `${months[at.getMonth()]} ${pad(at.getDate())}`;
    if (at.getFullYear() !== today.getFullYear()) {
      face += ` ’${pad(Math.abs(at.getFullYear()) % 100)}`;
    }
  }
  return {
    tiles: face.split(''),
    iso: at.toISOString(),
    label: at.toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }),
  };
}

const reactionNames: Record<ReactionEmoji, string> = {
  '👍': 'Thumbs up',
  '🎉': 'Celebrate',
  '❤️': 'Heart',
  '👀': 'Eyes',
};

/**
 * `reactionLabel` is the accessible name of a reaction chip.
 */
export function reactionLabel(
  emoji: ReactionEmoji,
  count: number,
  mine: boolean,
): string {
  const people = count === 1 ? '1 reaction' : `${count} reactions`;
  return `${reactionNames[emoji]}, ${people}${mine ? ', including yours' : ''}`;
}

/**
 * `announcement` is the live-region text for comments that arrived from
 * other readers since the last announcement.
 */
export function announcement(names: Array<string>): string {
  if (names.length === 0) return '';
  if (names.length === 1) return `New comment from ${names[0]}`;
  return `${names.length} new comments`;
}

/**
 * `displayName` is the name a row shows for its author.
 */
export function displayName(name: string): string {
  return name || 'Anonymous';
}
