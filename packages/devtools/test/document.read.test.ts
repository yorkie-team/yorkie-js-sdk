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
import {
  highlightRanges,
  matchesQuery,
  identityAt,
  locateElement,
} from '../src/devtools/components/document/model';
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

  it('changes the key when an element is replaced by an equal one', () => {
    const doc = new yorkie.Document<any>('d');
    doc.update((r) => {
      r.t = treeOf('ab');
      r.n = 1;
    });
    const tree = read(doc, '$.t')!;
    const num = read(doc, '$.n')!;
    doc.update((r) => {
      r.t = treeOf('ab');
      r.n = 1;
    });
    expect(read(doc, '$.t')!.json).toBe(tree.json);
    expect(read(doc, '$.t')!.key).not.toBe(tree.key);
    expect(read(doc, '$.n')!.key).not.toBe(num.key);
    // An unrelated edit keeps the cached key.
    const kept = read(doc, '$.t')!.key;
    doc.update((r) => {
      r.other = 2;
    });
    expect(read(doc, '$.t')!.key).toBe(kept);
  });
});

describe('locateElement', () => {
  const pathOf = (
    doc: InstanceType<typeof yorkie.Document>,
    identity: ReturnType<typeof identityAt>,
    path: string,
  ) => locateElement(doc.toJSForTest(), identity!, path)?.path;

  it('follows an array item when an earlier item is removed', () => {
    const doc = new yorkie.Document<any>('d');
    doc.update((r) => {
      r.todos = ['a', 'b', 'c', 'd', 'e'];
    });
    const third = identityAt(doc.toJSForTest(), '$.todos.3');
    doc.update((r) => {
      r.todos.delete!(0);
    });
    const got = locateElement(doc.toJSForTest(), third!, '$.todos.3');
    expect(got?.path).toBe('$.todos.2');
    expect(got?.element.value).toBe('d');
  });

  it('follows a nested member when its array item moves', () => {
    const doc = new yorkie.Document<any>('d');
    doc.update((r) => {
      r.todos = [{ title: 'a' }, { title: 'b' }];
    });
    const id = identityAt(doc.toJSForTest(), '$.todos.1.title');
    doc.update((r) => {
      r.todos.delete!(0);
    });
    expect(pathOf(doc, id, '$.todos.1.title')).toBe('$.todos.0.title');
  });

  it('reads a removed array item as gone, not its neighbour', () => {
    const doc = new yorkie.Document<any>('d');
    doc.update((r) => {
      r.todos = ['a', 'b', 'c'];
    });
    const id = identityAt(doc.toJSForTest(), '$.todos.1');
    doc.update((r) => {
      r.todos.delete!(1);
    });
    expect(pathOf(doc, id, '$.todos.1')).toBeUndefined();
    const last = identityAt(doc.toJSForTest(), '$.todos.1');
    doc.update((r) => {
      r.todos.delete!(1);
    });
    expect(pathOf(doc, last, '$.todos.1')).toBeUndefined();
  });

  it('follows the path when an object above the element is replaced', () => {
    const doc = new yorkie.Document<any>('d');
    doc.update((r) => {
      r.settings = { theme: 'dark', ui: { size: 1 } };
    });
    const theme = identityAt(doc.toJSForTest(), '$.settings.theme');
    const size = identityAt(doc.toJSForTest(), '$.settings.ui.size');
    doc.update((r) => {
      r.settings = { theme: 'light', ui: { size: 2 } };
    });
    const got = locateElement(doc.toJSForTest(), theme!, '$.settings.theme');
    expect(got?.path).toBe('$.settings.theme');
    expect(got?.element.value).toBe('light');
    expect(pathOf(doc, size, '$.settings.ui.size')).toBe('$.settings.ui.size');

    // A value of another type at the old path is not the same element.
    doc.update((r) => {
      r.settings = { theme: { name: 'light' } };
    });
    expect(pathOf(doc, theme, '$.settings.theme')).toBeUndefined();
  });

  it('does not follow a path through a removed array item', () => {
    const doc = new yorkie.Document<any>('d');
    doc.update((r) => {
      r.todos = [{ title: 'a' }, { title: 'b' }, { title: 'c' }];
    });
    const title = identityAt(doc.toJSForTest(), '$.todos.1.title');
    doc.update((r) => {
      r.todos.delete!(1);
    });
    // `$.todos.1.title` now resolves to the former third item's title.
    expect(pathOf(doc, title, '$.todos.1.title')).toBeUndefined();

    // Nor through an array that was itself replaced.
    const first = identityAt(doc.toJSForTest(), '$.todos.0.title');
    doc.update((r) => {
      r.todos = [{ title: 'x' }];
    });
    expect(pathOf(doc, first, '$.todos.0.title')).toBeUndefined();
  });

  it('follows the key when an object member is set again', () => {
    const doc = new yorkie.Document<any>('d');
    doc.update((r) => {
      r.o = { title: 'a' };
      r.t = treeOf('ab');
    });
    const title = identityAt(doc.toJSForTest(), '$.o.title');
    const tree = identityAt(doc.toJSForTest(), '$.t');
    doc.update((r) => {
      r.o.title = 'b';
      r.t = { x: 1 };
    });
    const got = locateElement(doc.toJSForTest(), title!, '$.o.title');
    expect(got?.path).toBe('$.o.title');
    expect(got?.element.value).toBe('b');
    expect(pathOf(doc, tree, '$.t')).toBe('$.t');
    doc.update((r) => {
      delete r.o.title;
    });
    expect(pathOf(doc, title, '$.o.title')).toBeUndefined();
  });

  it('keeps the root and unchanged paths', () => {
    const doc = new yorkie.Document<any>('d');
    doc.update((r) => {
      r.n = 0;
    });
    const root = identityAt(doc.toJSForTest(), '$');
    const n = identityAt(doc.toJSForTest(), '$.n');
    expect(n?.key).toBe('n');
    doc.update((r) => {
      r.m = 1;
    });
    expect(pathOf(doc, root, '$')).toBe('$');
    expect(pathOf(doc, n, '$.n')).toBe('$.n');
    expect(identityAt(doc.toJSForTest(), '$.missing')).toBeUndefined();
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

  it('agrees with matchesQuery on every row it keeps', () => {
    // NOTE(hackerwins): Lowercase substring search keeps `İstanbul` for `i`
    // with no highlight and drops `ſ` for `s` although it highlights.
    for (const [text, query] of [
      ['İstanbul', 'i'],
      ['ſ', 's'],
      ['ABC', 'b'],
      ['abc', 'x'],
    ] as const) {
      expect(matchesQuery(undefined, text, query)).toBe(
        highlightRanges(text, query).length > 0,
      );
    }
    expect(highlightRanges('ſa', 'S')).toEqual([[0, 1]]);
    expect(matchesQuery('key', '', 'KE')).toBe(true);
  });

  it('treats the query as text, not a pattern', () => {
    expect(highlightRanges('axb a.b', 'a.b')).toEqual([[4, 7]]);
    expect(highlightRanges('(x)[y]', '(x)[')).toEqual([[0, 4]]);
    expect(highlightRanges('abc', '  ')).toEqual([]);
    expect(highlightRanges('', 'a')).toEqual([]);
  });
});
