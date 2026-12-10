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
 * `digits` splits a count into flap tiles, padded to at least `min` digits.
 */
export function digits(count: number, min = 2): Array<string> {
  const n = Math.max(0, Math.floor(count));
  return String(n).padStart(min, '0').split('');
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
