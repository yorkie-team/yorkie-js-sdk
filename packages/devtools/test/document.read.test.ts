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
import yorkie from '@yorkie-js/sdk';
import { highlightRanges } from '../src/devtools/components/document/model';
import { readDetail } from '../src/devtools/components/document/read';

const read = (doc: InstanceType<typeof yorkie.Document>, path: string) =>
  readDetail(doc, doc.toJSForTest(), path);

const treeOf = (text: string) =>
  new yorkie.Tree({
    type: 'doc',
    children: [{ type: 'p', children: [{ type: 'text', value: text }] }],
  });

describe('readDetail', () => {
  it('resolves falsy primitives and array items', () => {
    const doc = new yorkie.Document<any>('d');
    doc.update((r) => {
      r.n = 0;
      r.b = false;
      r.s = '';
      r.z = null;
      r.arr = [0, false];
      r.o = { x: 0 };
    });
    const cases: Array<[string, string]> = [
      ['$.n', '0'],
      ['$.b', 'false'],
      ['$.s', '""'],
      ['$.z', 'null'],
      ['$.arr.0', '0'],
      ['$.arr.1', 'false'],
      ['$.o.x', '0'],
    ];
    for (const [path, json] of cases) {
      const got = read(doc, path);
      expect(got, path).toBeDefined();
      expect(got!.element.type, path).toBe('YORKIE_PRIMITIVE');
      expect(got!.json, path).toBe(json);
    }
    expect(read(doc, '$.arr')!.json).toBe('[\n  0,\n  false\n]');
  });

  it('returns undefined for a path that is gone', () => {
    const doc = new yorkie.Document<any>('d');
    doc.update((r) => {
      r.n = 0;
      r.arr = [1];
    });
    expect(read(doc, '$.missing')).toBeUndefined();
    expect(read(doc, '$.n.deeper')).toBeUndefined();
    expect(read(doc, '$.arr.1')).toBeUndefined();
    expect(read(doc, 'n')).toBeUndefined();
  });

  it('takes the type from the document when the path changes type', () => {
    const doc = new yorkie.Document<any>('d');
    doc.update((r) => {
      r.t = treeOf('ab');
    });
    const asTree = read(doc, '$.t')!;
    expect(asTree.element.type).toBe('YORKIE_TREE');
    expect(asTree.graph?.().type).toBe('doc');

    doc.update((r) => {
      r.t = { x: 1 };
    });
    const asObject = read(doc, '$.t')!;
    expect(asObject.element.type).toBe('YORKIE_OBJECT');
    expect(asObject.graph).toBeUndefined();

    doc.update((r) => {
      r.t = 'plain';
    });
    expect(read(doc, '$.t')!.element.type).toBe('YORKIE_PRIMITIVE');

    doc.update((r) => {
      r.t = treeOf('cd');
    });
    const back = read(doc, '$.t')!;
    expect(back.element.type).toBe('YORKIE_TREE');
    expect(back.graph).toBeDefined();
  });

  it('changes the Tree key when only the graph changes', () => {
    const doc = new yorkie.Document<any>('d');
    doc.update((r) => {
      r.t = treeOf('ab');
    });
    const before = read(doc, '$.t')!;
    // NOTE(hackerwins): Replacing `ab` with `ab` keeps the JSON and leaves a
    // removed node that only the graph shows.
    doc.update((r) => {
      r.t.edit(1, 3, { type: 'text', value: 'ab' });
    });
    const after = read(doc, '$.t')!;
    expect(after.json).toBe(before.json);
    expect(after.key).not.toBe(before.key);
  });
});

describe('highlightRanges', () => {
  it('indexes the original text when lowercasing changes length', () => {
    // NOTE(hackerwins): `İ` (U+0130) lowercases to two code units.
    expect(highlightRanges('İstanbul', 'stan')).toEqual([[1, 5]]);
    expect(highlightRanges('aİb', 'b')).toEqual([[2, 3]]);
  });

  it('matches case-insensitively without overlap', () => {
    expect(highlightRanges('ABC abc', 'abc')).toEqual([
      [0, 3],
      [4, 7],
    ]);
    expect(highlightRanges('aaaa', 'aa')).toEqual([
      [0, 2],
      [2, 4],
    ]);
  });

  it('treats the query as text, not a pattern', () => {
    expect(highlightRanges('axb a.b', 'a.b')).toEqual([[4, 7]]);
    expect(highlightRanges('(x)[y]', '(x)[')).toEqual([[0, 4]]);
    expect(highlightRanges('abc', '  ')).toEqual([]);
    expect(highlightRanges('', 'a')).toEqual([]);
  });
});
