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

/**
 * `PresenceIdentity` is how a visitor shows up to others on the page: a
 * random friendly name and a palette color. It is made up once per browser
 * and is never the comments name, so nothing ties the two together.
 */
export type PresenceIdentity = { name: string; color: string };

// Plain words that read well in front of any animal below.
export const adjectives: ReadonlyArray<string> = [
  'Amber',
  'Azure',
  'Brave',
  'Breezy',
  'Bright',
  'Calm',
  'Cheery',
  'Clever',
  'Coral',
  'Cozy',
  'Gentle',
  'Golden',
  'Happy',
  'Jolly',
  'Kind',
  'Lively',
  'Lucky',
  'Mellow',
  'Merry',
  'Misty',
  'Nimble',
  'Plucky',
  'Polite',
  'Rosy',
  'Sage',
  'Steady',
  'Sunny',
  'Swift',
  'Tidy',
  'Velvet',
  'Witty',
  'Zesty',
];

export const animals: ReadonlyArray<string> = [
  'Badger',
  'Beaver',
  'Crane',
  'Dolphin',
  'Falcon',
  'Finch',
  'Fox',
  'Gecko',
  'Heron',
  'Ibis',
  'Koala',
  'Lark',
  'Lemur',
  'Lynx',
  'Marten',
  'Moose',
  'Narwhal',
  'Newt',
  'Otter',
  'Owl',
  'Panda',
  'Puffin',
  'Quail',
  'Rabbit',
  'Robin',
  'Seal',
  'Sparrow',
  'Stork',
  'Swan',
  'Tapir',
  'Turtle',
  'Wren',
];

// The text drawn on a palette color: the initial in an avatar dot and the
// cursor's name tag.
const boardInk = '#16181b';

/**
 * `palette` holds the visitor colors. Every fill sits at a relative
 * luminance of about 0.237, the band where Board Ink text clears 4.5:1
 * (4.85-4.89:1; white would only reach about 3.7:1) and the fill itself
 * clears 3:1 against Board Ink (4.85:1), the lifted dark-host board
 * (3.61:1) and a Flap White board (3.19-3.21:1). Amber is left out: it is
 * the live signal.
 */
export const palette: ReadonlyArray<{ color: string; text: string }> = [
  { color: '#e05a51', text: boardInk }, // coral
  { color: '#e05c23', text: boardInk }, // orange
  { color: '#5e9438', text: boardInk }, // leaf
  { color: '#259586', text: boardInk }, // teal
  { color: '#228ec3', text: boardInk }, // sky
  { color: '#9372e1', text: boardInk }, // violet
  { color: '#ba63cb', text: boardInk }, // orchid
  { color: '#d65997', text: boardInk }, // pink
];

/**
 * `pick` returns an item of `list` for a random number in [0, 1).
 */
function pick<T>(list: ReadonlyArray<T>, random: () => number): T {
  const i = Math.floor(random() * list.length);
  return list[Math.min(list.length - 1, Math.max(0, i))];
}

/**
 * `createIdentity` makes up a name ("Amber Otter") and a palette color.
 * The caller keeps it in storage; this module never touches it.
 */
export function createIdentity(
  random: () => number = Math.random,
): PresenceIdentity {
  const name = `${pick(adjectives, random)} ${pick(animals, random)}`;
  return { name, color: pick(palette, random).color };
}

/**
 * `isPaletteColor` reports whether `color` is one of `palette`'s fills.
 * Colors arrive in presence that anyone with the API key can write, so
 * only these are ever painted.
 */
export function isPaletteColor(color: string): boolean {
  return palette.some((p) => p.color === color);
}

/**
 * `colorFor` picks a palette color from a name, the same one every time,
 * for a peer whose presence carries no usable color.
 */
export function colorFor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return palette[Math.abs(hash) % palette.length].color;
}

/**
 * `textOn` returns the text color to draw on a palette `color`.
 */
export function textOn(color: string): string {
  return palette.find((p) => p.color === color)?.text ?? boardInk;
}

/**
 * `initialOf` is the letter an avatar dot shows: the name's first letter or
 * digit, upper-cased, or "?" when the name has none.
 */
export function initialOf(name: string): string {
  const match = name.match(/[\p{L}\p{N}]/u);
  return match ? match[0].toLocaleUpperCase() : '?';
}
