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

import { describe, it, expect } from 'vitest';
import {
  boundedStringify,
  changeRelation,
  childCountLabel,
  collapsedState,
  collectMatches,
  limitLines,
  previewValue,
  shouldStartCollapsed,
  toPlainJSON,
  versionKey,
} from '../src/devtools/components/document/model';
import { stringifyValue } from '../src/devtools/stringify';

const prim = (key: string, value: unknown) =>
  ({ type: 'YORKIE_PRIMITIVE', key, value, createdAt: '1:00:0' }) as any;
const obj = (key: string | undefined, members: Array<any>) =>
  ({
    type: 'YORKIE_OBJECT',
    key,
    createdAt: '1:00:0',
    value: Object.fromEntries(members.map((m) => [m.key, m])),
  }) as any;
const arr = (key: string, items: Array<any>) =>
  ({
    type: 'YORKIE_ARRAY',
    key,
    createdAt: '1:00:0',
    value: Object.fromEntries(
      items.map((m, i) => [String(i), { ...m, key: String(i) }]),
    ),
  }) as any;

describe('changeRelation', () => {
  const touched = ['$.settings.max', '$.todos.0'];

  it('marks a touched path and everything under it as changed', () => {
    expect(changeRelation('$.settings.max', touched)).toBe('changed');
    expect(changeRelation('$.todos.0', touched)).toBe('changed');
    expect(changeRelation('$.todos.0.title', touched)).toBe('changed');
  });

  it('marks strict ancestors as containing the change', () => {
    expect(changeRelation('$', touched)).toBe('contains');
    expect(changeRelation('$.settings', touched)).toBe('contains');
    expect(changeRelation('$.todos', touched)).toBe('contains');
  });

  it('marks a container a remove left as removed, not its members', () => {
    // NOTE(hackerwins): `delete root.todos[0]` names `$.todos`; the items it
    // still holds are untouched.
    const containers = ['$.todos'];
    expect(changeRelation('$.todos', [], containers)).toBe('removed');
    expect(changeRelation('$.todos.0', [], containers)).toBeUndefined();
    expect(changeRelation('$.todos.0.title', [], containers)).toBeUndefined();
    expect(changeRelation('$', [], containers)).toBe('contains');
    expect(changeRelation('$.todo', [], containers)).toBeUndefined();
  });

  it('marks the root itself when a top-level key is removed', () => {
    expect(changeRelation('$', [], ['$'])).toBe('removed');
    expect(changeRelation('$.title', [], ['$'])).toBeUndefined();
  });

  it('prefers changed over removed when both apply', () => {
    expect(changeRelation('$.todos', ['$.todos'], ['$.todos'])).toBe('changed');
    expect(changeRelation('$.todos', ['$.todos.1'], ['$.todos'])).toBe(
      'removed',
    );
    expect(changeRelation('$.todos.1', ['$.todos.1'], ['$.todos'])).toBe(
      'changed',
    );
  });

  it('compares whole segments', () => {
    expect(changeRelation('$.settings.maximum', touched)).toBeUndefined();
    expect(changeRelation('$.todos.01', touched)).toBeUndefined();
    expect(changeRelation('$.set', touched)).toBeUndefined();
  });

  it('prefers changed over contains and returns null with no paths', () => {
    expect(changeRelation('$.a', ['$.a.b', '$.a'])).toBe('changed');
    expect(changeRelation('$.a', [])).toBeUndefined();
  });
});

describe('collapse rule', () => {
  const big = obj(
    'users',
    Array.from({ length: 51 }, (_, i) => prim(`u${i}`, i)),
  );
  const edge = obj(
    'edge',
    Array.from({ length: 50 }, (_, i) => prim(`e${i}`, i)),
  );
  const root = obj(undefined, [big, edge]);

  it('closes containers with more than 50 members, never the root', () => {
    expect(shouldStartCollapsed(big, '$.users')).toBe(true);
    expect(shouldStartCollapsed(edge, '$.edge')).toBe(false);
    expect(shouldStartCollapsed(big, '$')).toBe(false);
    expect(shouldStartCollapsed(prim('x', 'a'.repeat(99)), '$.x')).toBe(false);
  });

  it('builds the initial open state from the document', () => {
    expect(collapsedState(root)).toEqual({ '$.users': false });
    expect(collapsedState(null)).toEqual({});
  });

  it('labels the member count by container type', () => {
    expect(childCountLabel(big)).toBe('{51}');
    expect(childCountLabel(arr('xs', [prim('', 1), prim('', 2)]))).toBe('[2]');
  });
});

describe('preview truncation', () => {
  it('keeps short values identical to stringifyValue', () => {
    const v = { a: [1, 'b', null, true], c: { d: 2 } };
    expect(boundedStringify(v, 200)).toEqual({
      text: stringifyValue(v),
      truncated: false,
    });
    expect(previewValue(prim('n', 12n))).toBe('"12n"');
  });

  it('cuts long strings and containers near the limit', () => {
    const long = 'x'.repeat(222_000);
    const p = previewValue(prim('s', long));
    expect(p.length).toBeLessThanOrEqual(202);
    expect(p.endsWith('…')).toBe(true);
    const items = Array.from({ length: 10_000 }, (_, i) => ({ i }));
    expect(boundedStringify(items, 50).text.length).toBe(50);
    expect(boundedStringify(items, 50).truncated).toBe(true);
  });

  it('reads a Text as its content', () => {
    const text = {
      type: 'YORKIE_TEXT',
      value: [{ val: 'Hello ' }, { val: 'world', attrs: { b: true } }],
    } as any;
    expect(previewValue(text)).toBe('"Hello world"');
    const big = {
      type: 'YORKIE_TEXT',
      value: Array.from({ length: 2000 }, () => ({ val: 'y'.repeat(100) })),
    } as any;
    expect(previewValue(big).length).toBeLessThanOrEqual(202);
  });
});

describe('versionKey', () => {
  it('is stable for the same content and changes past the preview', () => {
    const a = 'z'.repeat(5000);
    const b = 'z'.repeat(4999) + 'q';
    expect(versionKey(stringifyValue(a))).toBe(versionKey(stringifyValue(a)));
    expect(versionKey(stringifyValue(a))).not.toBe(
      versionKey(stringifyValue(b)),
    );
    expect(previewValue(prim('a', a))).toBe(previewValue(prim('b', b)));
    expect(versionKey(undefined)).toBe('undefined');
  });
});

describe('limitLines', () => {
  it('keeps the first lines and reports the total', () => {
    expect(limitLines('a\nb\nc\nd', 2)).toEqual({
      text: 'a\nb',
      total: 4,
      shown: 2,
    });
    expect(limitLines('a\nb', 2)).toEqual({ text: 'a\nb', total: 2, shown: 2 });
    expect(limitLines('a', 5)).toEqual({ text: 'a', total: 1, shown: 1 });
  });
});

describe('search and plain JSON', () => {
  const root = obj(undefined, [
    obj('settings', [obj('collaborators', [prim('max', 8)])]),
    arr('tags', [prim('', 'maxi'), prim('', 'other')]),
  ]);

  it('collects key and value matches in tree order with paths', () => {
    const ids = collectMatches(root, 'MAX').map((m) => m.id);
    expect(ids).toEqual(['$.settings.collaborators.max', '$.tags.0']);
    expect(collectMatches(root, '  ')).toEqual([]);
  });

  it('drops the element wrappers', () => {
    expect(toPlainJSON(root)).toEqual({
      settings: { collaborators: { max: 8 } },
      tags: ['maxi', 'other'],
    });
  });
});
