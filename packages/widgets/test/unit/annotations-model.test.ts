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
import {
  addNote,
  addReply,
  anchorOf,
  type AnnotationsRoot,
  drift,
  encodeDraft,
  maxNotes,
  maxPoints,
  maxReplies,
  maxSelector,
  maxStrokes,
  type NoteInput,
  readNotes,
  readStrokes,
  readVisitor,
  removeNote,
  scale,
  setResolved,
  type Stroke,
  StrokeCache,
  toUnit,
  fromUnit,
} from '../../src/annotations/model';
import { palette } from '../../src/presence/names';

const coral = palette[0].color;
const sky = palette[4].color;

const stroke = (points: Array<number>, color = coral, size = 4): Stroke => ({
  color,
  size,
  points,
  dts: points.filter((_, i) => i % 2 === 0).map((_, i) => (i ? 16 : 0)),
});

const input = (over: Partial<NoteInput> = {}): NoteInput => ({
  id: 'note-1',
  author: 'me-1',
  name: 'Ada',
  color: sky,
  text: 'Move this button left',
  createdAt: 1_700_000_000_000,
  x: 50000,
  y: 25000,
  w: 960,
  strokes: [stroke([1000, 1000, 2000, 2000, 3000, 1500])],
  ...over,
});

/**
 * `post` stores notes in a fresh root and returns it.
 */
function post(...notes: Array<Partial<NoteInput>>): AnnotationsRoot {
  const root = {} as AnnotationsRoot;
  for (const note of notes) expect(addNote(root, input(note))).toBe(true);
  return root;
}

describe('annotations model', () => {
  it('stores a note under its own key with its sketch as strings', () => {
    const root = post({});
    expect(Object.keys(root)).toEqual(['n_note-1']);
    const stored = root['n_note-1'];
    expect(stored.createdAt).toBe(BigInt(1_700_000_000_000));
    expect(stored.strokes).toEqual([
      {
        color: coral,
        size: 4,
        points: '1000,1000,2000,2000,3000,1500',
        dts: '0,16,16',
      },
    ]);
    expect(stored.replies).toEqual({});
    expect(stored.resolved).toBe(false);
    expect(stored.w).toBe(960);
  });

  it('reads notes back oldest first, numbered, with replay delays', () => {
    const root = post(
      { id: 'b', createdAt: 2000 },
      { id: 'a', createdAt: 1000, author: 'other', text: 'first' },
    );
    const notes = readNotes(root, 'me-1');
    expect(notes.map((n) => [n.id, n.number, n.mine])).toEqual([
      ['a', 1, false],
      ['b', 2, true],
    ]);
    expect(notes[1]).toMatchObject({
      name: 'Ada',
      color: sky,
      text: 'Move this button left',
      x: 50000,
      y: 25000,
      w: 960,
      createdAt: 2000,
      resolved: false,
      replies: [],
      earlier: 0,
    });
    expect(notes[1].strokes[0].dts).toEqual([0, 16, 16]);
  });

  it('refuses an empty note, a taken id and a bad id', () => {
    const root = post({});
    expect(addNote(root, input())).toBe(false);
    expect(addNote(root, input({ id: 'a.b' }))).toBe(false);
    expect(addNote(root, input({ id: 'c', text: '  ', strokes: [] }))).toBe(
      false,
    );
    // A text-only pin is a note.
    expect(addNote(root, input({ id: 'd', strokes: [] }))).toBe(true);
    expect(readNotes(root).map((n) => n.id)).toEqual(['d', 'note-1'].sort());
  });

  it('caps text, strokes and points when writing', () => {
    const many = Array.from({ length: maxStrokes + 5 }, () =>
      stroke(Array.from({ length: 400 }, (_, i) => i * 10)),
    );
    const root = post({ text: 'x'.repeat(5000), strokes: many });
    const stored = root['n_note-1'];
    expect([...stored.text]).toHaveLength(2000);
    expect(stored.strokes.length).toBeLessThanOrEqual(maxStrokes);
    const points = stored.strokes.reduce(
      (sum, s) => sum + s.points.split(',').length / 2,
      0,
    );
    expect(points).toBe(maxPoints);
  });

  it('adds replies, resolves, and deletes only the author’s own note', () => {
    const root = post({});
    expect(
      addReply(root, 'note-1', {
        id: 'r1',
        author: 'you-1',
        name: 'Bo',
        text: 'Agreed',
        createdAt: 5,
      }),
    ).toBe(true);
    expect(
      addReply(root, 'note-1', {
        id: 'r1',
        author: 'you-1',
        name: 'Bo',
        text: 'again',
        createdAt: 6,
      }),
    ).toBe(false);
    expect(
      addReply(root, 'missing', {
        id: 'r2',
        author: 'you-1',
        name: 'Bo',
        text: 'x',
        createdAt: 6,
      }),
    ).toBe(false);
    expect(setResolved(root, 'note-1', true)).toBe(true);
    const [note] = readNotes(root);
    expect(note.resolved).toBe(true);
    expect(note.replies).toEqual([
      { id: 'r1', authorId: 'you-1', name: 'Bo', text: 'Agreed', createdAt: 5 },
    ]);

    expect(removeNote(root, 'note-1', 'you-1')).toBe(false);
    expect(removeNote(root, 'note-1', 'me-1')).toBe(true);
    expect(readNotes(root)).toEqual([]);
  });

  it('records who resolved a note and when, and forgets both on reopen', () => {
    const root = post({});
    const at = 1_700_000_100_000;
    expect(
      setResolved(
        root,
        'note-1',
        true,
        { id: 'you-1', name: ' Bo\u202e ' },
        at,
      ),
    ).toBe(true);
    const stored = root['n_note-1'];
    expect(stored.resolvedBy).toEqual({ id: 'you-1', name: 'Bo' });
    expect(stored.resolvedAt).toBe(BigInt(at));
    let [note] = readNotes(root);
    expect(note.resolvedBy).toEqual({ id: 'you-1', name: 'Bo' });
    expect(note.resolvedAt).toBe(at);

    expect(setResolved(root, 'note-1', false)).toBe(true);
    expect('resolvedBy' in stored).toBe(false);
    expect('resolvedAt' in stored).toBe(false);
    [note] = readNotes(root);
    expect(note.resolved).toBe(false);
    expect('resolvedBy' in note).toBe(false);
    expect('resolvedAt' in note).toBe(false);

    // A resolver that is not a visitor is left out, and does not leave an
    // earlier one standing; the time is still kept.
    setResolved(root, 'note-1', true, { id: 'you-1', name: 'Bo' }, at);
    setResolved(root, 'note-1', true, { id: 'a.b', name: 'Eve' }, at + 1);
    [note] = readNotes(root);
    expect('resolvedBy' in note).toBe(false);
    expect(note.resolvedAt).toBe(at + 1);

    // An unnamed resolver reads like an unnamed author.
    setResolved(root, 'note-1', true, { id: 'you-1', name: '' }, at);
    expect(readNotes(root)[0].resolvedBy).toEqual({
      id: 'you-1',
      name: 'Anonymous',
    });
    expect(setResolved(root, 'missing', true, { id: 'you-1', name: 'B' })).toBe(
      false,
    );
  });

  it('reads hostile resolvers and times without hiding the note', () => {
    const note = (over: Record<string, unknown>) => ({
      n_a: {
        author: 'a',
        name: 'Ada',
        text: 'hello',
        createdAt: 5,
        x: 1,
        y: 1,
        strokes: [],
        resolved: true,
        ...over,
      },
    });
    const throwing = {
      get name(): string {
        throw new Error('boom');
      },
    };
    const cases: Array<[unknown, unknown]> = [
      ['Ana', 'yesterday'],
      [['Ana'], 1e20],
      [{ name: 7 }, -Infinity],
      [{ id: 'x' }, { valueOf: () => 5 }],
      [null, BigInt('99999999999999999999')],
      [throwing, NaN],
    ];
    for (const [resolvedBy, resolvedAt] of cases) {
      const [view] = readNotes(note({ resolvedBy, resolvedAt }));
      expect(view).toMatchObject({ text: 'hello', resolved: true });
      expect('resolvedBy' in view).toBe(false);
      expect('resolvedAt' in view).toBe(false);
    }

    const [long] = readNotes(
      note({ resolvedBy: { name: '\u202e' + 'N'.repeat(500) }, resolvedAt: 9 }),
    );
    expect(long.resolvedBy!.name).toBe('N'.repeat(40));
    // An id that is not one is dropped; the name stays.
    const [forged] = readNotes(
      note({ resolvedBy: { id: 'a.b', name: 'Eve' }, resolvedAt: 9 }),
    );
    expect(forged.resolvedBy).toEqual({ name: 'Eve' });
    expect(long.resolvedAt).toBe(9);

    // A stale resolver on an open note is not read.
    const [open] = readNotes(
      note({ resolved: false, resolvedBy: { name: 'Ana' }, resolvedAt: 9 }),
    );
    expect('resolvedBy' in open).toBe(false);
    expect('resolvedAt' in open).toBe(false);
  });

  it('cleans reply names like note names', () => {
    const root = post({});
    addReply(root, 'note-1', {
      id: 'r1',
      author: 'you-1',
      name: '\u202eBo\u200b',
      text: 'one',
      createdAt: 5,
    });
    const replies = root['n_note-1'].replies as Record<string, unknown>;
    replies.r2 = { author: 'b', name: 7, text: 'two', createdAt: 6 };
    replies.r3 = {
      author: 'c',
      name: 'Z'.repeat(500),
      text: 'three',
      createdAt: 7,
    };
    const names = readNotes(root)[0].replies.map((r) => r.name);
    expect(names).toEqual(['Bo', 'Anonymous', 'Z'.repeat(40)]);
  });

  it('renders only the newest notes and replies, keeping their numbers', () => {
    const root = {} as AnnotationsRoot;
    for (let i = 0; i < maxNotes + 3; i++) {
      addNote(root, input({ id: `n${i}`, createdAt: 1000 + i, strokes: [] }));
    }
    const notes = readNotes(root);
    expect(notes).toHaveLength(maxNotes);
    expect(notes[0]).toMatchObject({ id: 'n3', number: 4 });
    expect(notes.at(-1)).toMatchObject({ id: `n${maxNotes + 2}`, number: 203 });

    for (let i = 0; i < maxReplies + 2; i++) {
      addReply(root, 'n3', {
        id: `r${i}`,
        author: 'a',
        name: 'A',
        text: `reply ${i}`,
        createdAt: i,
      });
    }
    const [first] = readNotes(root);
    expect(first.replies).toHaveLength(maxReplies);
    expect(first.earlier).toBe(2);
    expect(first.replies[0].text).toBe('reply 2');
  });

  it('keeps invalid entries from taking the newest slots', () => {
    const root = post({ id: 'real', createdAt: 1000 }) as Record<
      string,
      unknown
    >;
    // Newer than the real note, but with nothing to render.
    for (let i = 0; i < maxNotes; i++) {
      root[`n_junk${i}`] = { author: 'x', createdAt: 8e15, x: 1, y: 1 };
    }
    const notes = readNotes(root);
    expect(notes.map((n) => [n.id, n.number])).toEqual([['real', 1]]);
  });

  it('reads a hostile root without throwing or painting foreign colors', () => {
    const throwing = new Proxy(
      {},
      {
        get: () => {
          throw new Error('boom');
        },
        ownKeys: () => ['n_x'],
        getOwnPropertyDescriptor: () => ({
          configurable: true,
          enumerable: true,
        }),
      },
    );
    const root = {
      n_ok: {
        author: 'a',
        name: '‮' + 'N'.repeat(500),
        color: 'url(javascript:alert(1))',
        text: 'hello',
        createdAt: 'yesterday',
        x: -5,
        y: Infinity,
        w: 'wide',
        strokes: [
          { color: 'red', size: 999, points: '1,2,NaN,4,5', dts: 'x' },
          'not a stroke',
          { points: 42 },
        ],
        replies: { 'r.1': {}, r2: { author: 'b', text: 7 }, r3: 'x' },
        resolved: 'yes',
      },
      n_bad: 'string',
      'n_a.b': { author: 'a', text: 'dotted', x: 1, y: 1, strokes: [] },
      n_empty: { author: 'a', text: '', x: 1, y: 1, strokes: [] },
      n_throws: throwing,
      other: { author: 'a', text: 'not a note', x: 1, y: 1 },
    };
    // `y: Infinity` is not a position.
    expect(readNotes(root)).toEqual([]);

    root.n_ok.y = 5;
    const [note] = readNotes(root);
    expect(note.name.length).toBeLessThanOrEqual(40);
    expect(note.name).not.toContain('‮');
    expect(palette.some((p) => p.color === note.color)).toBe(true);
    expect(note).toMatchObject({
      x: 0,
      y: 5,
      w: 0,
      resolved: false,
      replies: [],
    });
    expect(Number.isNaN(note.createdAt)).toBe(true);
    // NaN drops its pair; the odd point is left over and dropped.
    expect(note.strokes).toEqual([
      { color: coral, size: 4, points: [1, 2], dts: [0] },
    ]);
    expect(readNotes(null)).toEqual([]);
    expect(readNotes([1, 2])).toEqual([]);
  });

  it('reads at most the stroke and point limits from a stored note', () => {
    const huge = Array.from({ length: 100 }, () => ({
      color: coral,
      size: 2,
      points: Array.from({ length: 2000 }, () => 500).join(','),
      dts: '',
    }));
    const root = {
      n_big: { author: 'a', text: '', x: 1, y: 1, strokes: huge },
    };
    const [note] = readNotes(root);
    const points = note.strokes.reduce((n, s) => n + s.points.length / 2, 0);
    expect(points).toBe(maxPoints);
    expect(note.strokes.length).toBeLessThanOrEqual(maxStrokes);
    // Missing delays replay as 0.
    expect(note.strokes[0].dts.every((d) => d === 0)).toBe(true);
  });

  it('reads Yorkie array proxies, which are not Arrays', () => {
    const items = [{ color: coral, size: 2, points: '1,2,3,4', dts: '0,5' }];
    const proxy = new Proxy(
      {},
      {
        get: (_, key) => {
          if (key === 'length') return items.length;
          if (key === Symbol.iterator) return () => items[Symbol.iterator]();
          return items[Number(key)];
        },
      },
    );
    expect(readStrokes(proxy, true)).toEqual([
      { color: coral, size: 2, points: [1, 2, 3, 4], dts: [0, 5] },
    ]);
  });

  it('decodes strokes once per note through the cache', () => {
    const root = post({});
    const cache = new StrokeCache();
    const first = readNotes(root, undefined, cache)[0].strokes;
    expect(readNotes(root, undefined, cache)[0].strokes).toBe(first);
    root['n_note-1'].strokes[0].points = '9,9';
    expect(readNotes(root, undefined, cache)[0].strokes).not.toBe(first);
  });

  it('reads a peer’s draft with the note limits, and pins without strokes', () => {
    const encoded = encodeDraft({
      x: 10,
      y: 20,
      strokes: [stroke([1, 2, 3, 4], sky, 8)],
    });
    expect(encoded).toEqual({
      x: 10,
      y: 20,
      strokes: [{ color: sky, size: 8, points: '1,2,3,4' }],
    });
    expect(readVisitor({ name: 'Bo', color: sky, draft: encoded })).toEqual({
      name: 'Bo',
      color: sky,
      draft: {
        x: 10,
        y: 20,
        strokes: [{ color: sky, size: 8, points: [1, 2, 3, 4], dts: [0, 0] }],
      },
    });
    expect(readVisitor({ name: 'Bo', draft: { x: 1, y: 2 } })?.draft).toEqual({
      x: 1,
      y: 2,
      strokes: [],
    });
    expect(
      readVisitor({ name: 'Bo', draft: { x: 'a' } })?.draft,
    ).toBeUndefined();
    expect(readVisitor('nope')).toBeUndefined();
    expect(readVisitor({ color: '#000' })?.name).toBe('Anonymous');
  });

  it('anchors a sketch at its top-right and measures width drift', () => {
    expect(
      anchorOf([stroke([100, 500, 300, 200]), stroke([250, 900])]),
    ).toEqual({ x: 300, y: 200 });
    expect(anchorOf([])).toBeUndefined();
    expect(drift(1000, 1050)).toBeCloseTo(0.05);
    expect(drift(1000, 700)).toBeCloseTo(0.3);
    expect(drift(0, 700)).toBe(0);
  });

  it('converts pixels to units and back', () => {
    expect(toUnit(480, 960)).toBe(scale / 2);
    expect(toUnit(-5, 960)).toBe(0);
    expect(toUnit(2000, 960)).toBe(scale);
    expect(toUnit(5, 0)).toBe(0);
    expect(fromUnit(scale / 4, 800)).toBe(200);
  });
});

describe('annotations model: anchors', () => {
  const anchor = { sel: '#intro > p:nth-of-type(2)', fx: 25000, fy: 50000 };

  it('stores an anchor with the note and reads it back', () => {
    const root = post({ anchor });
    // Next to the note's own position, which stays as the fallback.
    expect(root['n_note-1']).toMatchObject({ x: 50000, y: 25000, anchor });
    const [view] = readNotes(root, 'me-1');
    expect(view.anchor).toEqual(anchor);
    expect(view).toMatchObject({ x: 50000, y: 25000 });
  });

  it('writes no anchor key for a note without one', () => {
    const root = post({});
    expect('anchor' in root['n_note-1']).toBe(false);
    expect('anchor' in readNotes(root)[0]).toBe(false);
  });

  it('writes an anchor the reader would read, and drops the rest', () => {
    const long = { sel: 'x'.repeat(maxSelector + 1), fx: 1, fy: 1 };
    const out = { sel: '#a', fx: scale + 1, fy: 1 };
    const root = post(
      { id: 'a', anchor: { sel: '#a', fx: 10.4, fy: 20.6 } },
      { id: 'b', anchor: long },
      { id: 'c', anchor: out },
      { id: 'd', anchor: { sel: '#a', fx: NaN, fy: 0 } },
    );
    expect(root['n_a'].anchor).toEqual({ sel: '#a', fx: 10, fy: 21 });
    // The notes post all the same, with no anchor.
    for (const id of ['b', 'c', 'd']) {
      expect(root[`n_${id}`]).toBeDefined();
      expect('anchor' in root[`n_${id}`]).toBe(false);
    }
  });

  it('reads a hostile stored anchor as none, keeping the note', () => {
    const root = post({ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' });
    const stored = root as unknown as Record<string, Record<string, unknown>>;
    stored['n_a'].anchor = 'section > p';
    stored['n_b'].anchor = {
      sel: ':has(*) '.repeat(100),
      fx: 5,
      fy: 5,
    };
    stored['n_c'].anchor = { sel: '#a', fx: -4, fy: Infinity };
    stored['n_d'].anchor = {
      get sel(): string {
        throw new Error('boom');
      },
      fx: 1,
      fy: 1,
    };
    const views = readNotes(root);
    expect(views).toHaveLength(4);
    // The model keeps only what is within the cap; whether a short
    // selector is safe to run is checked where it is looked up (anchor.ts).
    expect(views.map((v) => v.anchor)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});
