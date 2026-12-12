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
import { nameMax } from '../../src/identity';
import { maxPoints } from '../../src/presence/ink';
import {
  hereLabel,
  maxShown,
  type PresenceState,
  readPeer,
  summarize,
} from '../../src/presence/model';
import { colorFor, palette } from '../../src/presence/names';

const coral = palette[0].color;

describe('readPeer', () => {
  it('reads a well-formed presence', () => {
    const raw = {
      name: 'Amber Otter',
      color: coral,
      cursor: { x: 120, y: 9000 },
      ink: { points: [1, 2, 3, 4] },
    };
    expect(readPeer(raw)).toEqual(raw);
  });

  it('rejects what is not an object', () => {
    for (const raw of [undefined, null, 1, 'x', true, [], [1, 2]]) {
      expect(readPeer(raw)).toBeUndefined();
    }
  });

  it('fills in a presence with no fields', () => {
    expect(readPeer({})).toEqual({
      name: 'Anonymous',
      color: colorFor('Anonymous'),
      cursor: null,
      ink: null,
    });
  });

  it('cleans and caps names', () => {
    const long = readPeer({ name: 'x'.repeat(10_000) })!;
    expect([...long.name].length).toBe(nameMax);
    expect(readPeer({ name: 'A‮B\u0000C​' })!.name).toBe('ABC');
    expect(readPeer({ name: '  \n\t ' })!.name).toBe('Anonymous');
    expect(readPeer({ name: 42 })!.name).toBe('Anonymous');
    expect(readPeer({ name: 'é́́́́́' })!.name).toBe('é́́́');
  });

  it('paints only palette colors', () => {
    for (const color of ['red', 'url(javascript:x)', '#fff', 7, null]) {
      const peer = readPeer({ name: 'Kind Fox', color })!;
      expect(peer.color).toBe(colorFor('Kind Fox'));
    }
  });

  it('clamps and rounds cursor coordinates', () => {
    expect(readPeer({ cursor: { x: -50, y: 1e9 } })!.cursor).toEqual({
      x: 0,
      y: 10000,
    });
    expect(readPeer({ cursor: { x: 10.4, y: 10.6 } })!.cursor).toEqual({
      x: 10,
      y: 11,
    });
  });

  it('drops malformed cursors', () => {
    for (const cursor of [
      { x: NaN, y: 1 },
      { x: Infinity, y: 1 },
      { x: '5', y: 5 },
      { x: 5 },
      [5, 5],
      'here',
      0,
    ]) {
      expect(readPeer({ cursor })!.cursor).toBeNull();
    }
  });

  it('drops malformed ink', () => {
    for (const ink of [
      { points: 'x' },
      { points: [1, 2, 3] },
      { points: [] },
      { points: [NaN, 1] },
      [1, 2],
      'ink',
    ]) {
      expect(readPeer({ ink })!.ink).toBeNull();
    }
  });

  it('keeps the valid pairs of ink, clamped', () => {
    expect(
      readPeer({ ink: { points: [1, 2, 'a', 4, -9, 20000, null, {}] } })!.ink,
    ).toEqual({ points: [1, 2, 0, 10000] });
  });

  it('keeps only the newest points of a huge stroke', () => {
    const points = Array.from({ length: 2_000_000 }, (_, i) => i % 10000);
    const ink = readPeer({ ink: { points } })!.ink!;
    expect(ink.points.length).toBe(maxPoints * 2);
    expect(ink.points.slice(-2)).toEqual(points.slice(-2));
  });
});

/**
 * `peer` is a presence entry named `name`.
 */
function peer(
  clientID: string,
  name: string,
): {
  clientID: string;
  presence: PresenceState;
} {
  return {
    clientID,
    presence: { name, color: coral, cursor: null, ink: null },
  };
}

describe('summarize', () => {
  it('puts the visitor first', () => {
    const s = summarize(
      [peer('a', 'Amber Otter'), peer('me', 'Kind Fox'), peer('b', 'Sage Owl')],
      'me',
    );
    expect(s.shown.map((d) => d.clientID)).toEqual(['me', 'a', 'b']);
    expect(s.shown.map((d) => d.self)).toEqual([true, false, false]);
    expect(s.shown[0].initial).toBe('K');
    expect(s.count).toBe(3);
    expect(s.rest).toBe(0);
    expect(s.label).toBe('You and 2 others are here.');
  });

  it('shows at most five dots and counts the rest', () => {
    const peers = Array.from({ length: 9 }, (_, i) => peer(`p${i}`, `P ${i}`));
    const s = summarize([...peers, peer('me', 'Me')], 'me');
    expect(s.shown.length).toBe(maxShown);
    expect(s.shown[0].self).toBe(true);
    expect(s.rest).toBe(5);
    expect(s.count).toBe(10);
    expect(s.label).toBe('You and 9 others are here.');
  });

  it('counts the visitor alone, or before their presence arrives', () => {
    expect(summarize([peer('me', 'Me')], 'me')).toMatchObject({
      count: 1,
      rest: 0,
      label: 'You are the only one here.',
    });
    expect(summarize([], 'me')).toMatchObject({
      count: 1,
      shown: [],
      rest: 0,
      label: 'You are the only one here.',
    });
    expect(summarize([peer('a', 'A')], 'me')).toMatchObject({
      count: 2,
      label: 'You and 1 other are here.',
    });
  });

  it('words the sentence for any count', () => {
    expect(hereLabel(0)).toBe('You are the only one here.');
    expect(hereLabel(1)).toBe('You and 1 other are here.');
    expect(hereLabel(12)).toBe('You and 12 others are here.');
  });
});
