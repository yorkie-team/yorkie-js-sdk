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

import { describe, it, expect, vi } from 'vitest';
import { Document } from '@yorkie-js/sdk/src/document/document';
import { FlatTree, Tree } from '@yorkie-js/sdk/src/yorkie';
import type { FlatTreeRule } from '@yorkie-js/sdk/src/document/crdt/flat_rules';
import { syncFlat } from '@yorkie-js/sdk/test/helper/flat_tree_helper';
import { maxVectorOf } from '@yorkie-js/sdk/test/helper/helper';
import type { TreeChange } from '@yorkie-js/sdk/src/document/crdt/tree';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { CRDTFlatTree } from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import { logger } from '@yorkie-js/sdk/src/util/logger';
import { FlatView } from '@yorkie-js/sdk/src/document/crdt/flat_view';

const A1 = '000000000000000000000001';
const A2 = '000000000000000000000002';

type Doc = { t: FlatTree };

const rules: Array<FlatTreeRule> = [
  { nodeType: 'doc', content: 'block*', marks: '', group: '' },
  { nodeType: 'p', content: 'text*', marks: '', group: 'block' },
  { nodeType: 'list', content: 'li+', marks: '', group: 'block' },
  { nodeType: 'li', content: 'p+', marks: '', group: '' },
];

function newPair(root: any, opts?: { rules?: Array<FlatTreeRule> }) {
  const d1 = new Document<Doc>('flat');
  const d2 = new Document<Doc>('flat');
  d1.setActor(A1);
  d2.setActor(A2);
  d1.update((r) => {
    r.t = new FlatTree(root, opts);
  });
  syncFlat(d1, d2);
  return [d1, d2] as const;
}

describe('FlatTree', () => {
  it('builds the view of its root and edits it like a Tree', () => {
    const doc = new Document<Doc>('flat');
    doc.update((r) => {
      r.t = new FlatTree({
        type: 'doc',
        children: [{ type: 'p', children: [{ type: 'text', value: 'ab' }] }],
      });
    });
    expect(doc.getRoot().t.toXML()).toBe('<doc><p>ab</p></doc>');
    expect(doc.getRoot().t.getSize()).toBe(4);

    doc.update((r) => r.t.edit(2, 2, { type: 'text', value: 'X' }));
    expect(doc.getRoot().t.toXML()).toBe('<doc><p>aXb</p></doc>');

    doc.update((r) => r.t.edit(2, 2, undefined, 1));
    expect(doc.getRoot().t.toXML()).toBe('<doc><p>a</p><p>Xb</p></doc>');

    doc.update((r) => r.t.edit(2, 4));
    expect(doc.getRoot().t.toXML()).toBe('<doc><p>aXb</p></doc>');

    doc.update((r) => r.t.style(0, 1, { bold: 'true' }));
    expect(doc.getRoot().t.toXML()).toBe('<doc><p bold="true">aXb</p></doc>');

    doc.update((r) => r.t.removeStyle(0, 1, ['bold']));
    expect(doc.getRoot().t.toXML()).toBe('<doc><p>aXb</p></doc>');

    expect(doc.getRoot().t.getRootTreeNode()).toEqual({
      type: 'doc',
      children: [{ type: 'p', children: [{ type: 'text', value: 'aXb' }] }],
    });
    expect(doc.getRoot().t.indexToPath(2)).toEqual([0, 1]);
    expect(doc.getRoot().t.pathToIndex([0, 1])).toBe(2);
  });

  it('converges two replicas through the converter', () => {
    const [d1, d2] = newPair({
      type: 'doc',
      children: [{ type: 'p', children: [{ type: 'text', value: 'ab' }] }],
    });
    expect(d2.getRoot().t.toXML()).toBe('<doc><p>ab</p></doc>');
    d1.update((r) => r.t.edit(1, 1, { type: 'text', value: '1' }));
    d2.update((r) => r.t.edit(3, 3, { type: 'text', value: '2' }));
    syncFlat(d1, d2);
    expect(d1.getRoot().t.toXML()).toBe('<doc><p>1ab2</p></doc>');
    expect(d2.getRoot().t.toXML()).toBe(d1.getRoot().t.toXML());
    expect(d2.toSortedJSON()).toBe(d1.toSortedJSON());
  });

  it('undoes and redoes edits and styles', () => {
    const doc = new Document<Doc>('flat');
    doc.update((r) => {
      r.t = new FlatTree({
        type: 'doc',
        children: [{ type: 'p', children: [{ type: 'text', value: 'ab' }] }],
      });
    });
    doc.update((r) => r.t.edit(2, 2, { type: 'text', value: 'X' }));
    doc.update((r) => r.t.style(0, 1, { a: '1' }));
    doc.update((r) => r.t.edit(1, 4));
    expect(doc.getRoot().t.toXML()).toBe('<doc><p a="1"></p></doc>');
    doc.history.undo();
    expect(doc.getRoot().t.toXML()).toBe('<doc><p a="1">aXb</p></doc>');
    doc.history.undo();
    expect(doc.getRoot().t.toXML()).toBe('<doc><p>aXb</p></doc>');
    doc.history.undo();
    expect(doc.getRoot().t.toXML()).toBe('<doc><p>ab</p></doc>');
    doc.history.redo();
    doc.history.redo();
    doc.history.redo();
    expect(doc.getRoot().t.toXML()).toBe('<doc><p a="1"></p></doc>');
  });

  it('wraps text typed at the root with the rules and makes it real', () => {
    const doc = new Document<Doc>('flat');
    doc.update((r) => {
      r.t = new FlatTree({ type: 'doc', children: [] }, { rules });
    });
    doc.update((r) => r.t.edit(0, 0, { type: 'text', value: 'hi' }));
    expect(doc.getRoot().t.toXML()).toBe('<doc><p>hi</p></doc>');
    // a split of the virtual paragraph makes it real first
    doc.update((r) => r.t.edit(2, 2, undefined, 1));
    expect(doc.getRoot().t.toXML()).toBe('<doc><p>h</p><p>i</p></doc>');
  });

  it('reports tree events', () => {
    const doc = new Document<Doc>('flat');
    doc.update((r) => {
      r.t = new FlatTree({
        type: 'doc',
        children: [{ type: 'p', children: [{ type: 'text', value: 'ab' }] }],
      });
    });
    const events: Array<TreeChange> = [];
    doc.subscribe('$.t', (e) => {
      if (e.type === 'local-change') {
        for (const op of e.value.operations) {
          events.push(op as any);
        }
      }
    });
    doc.update((r) => r.t.edit(2, 2, { type: 'text', value: 'X' }));
    doc.update((r) => r.t.style(0, 1, { b: '1' }));
    expect(events.map((e: any) => e.type)).toEqual(['tree-edit', 'tree-style']);
    expect((events[0] as any).from).toBe(2);
    expect((events[0] as any).value).toEqual([{ type: 'text', value: 'X' }]);
  });

  it('gives each event the paths of the tree the events before it left', () => {
    // undoing a merge of paragraphs with different attributes is a split
    // and a style of the right half: the style's positions are in the tree
    // the split left, not in the one before the undo
    const doc = new Document<Doc>('flat');
    doc.update((r) => {
      r.t = new FlatTree({
        type: 'root',
        children: [
          {
            type: 'p',
            attributes: { a: '1' },
            children: [{ type: 'text', value: 'ab' }],
          },
          {
            type: 'p',
            attributes: { a: '2' },
            children: [{ type: 'text', value: 'cd' }],
          },
        ],
      });
    });
    doc.clearHistory();
    doc.update((r) => r.t.edit(3, 5, undefined, 0));
    expect(doc.getRoot().t.toXML()).toBe('<root><p a="1">abcd</p></root>');

    const events: Array<any> = [];
    doc.subscribe('$.t', (e) => {
      if (e.type === 'local-change') {
        events.push(...e.value.operations);
      }
    });
    doc.history.undo();
    const t = doc.getRoot().t;
    expect(t.toXML()).toBe('<root><p a="1">ab</p><p a="2">cd</p></root>');
    expect(
      events.map((e) => [e.type, e.from, e.to, e.fromPath, e.toPath]),
    ).toEqual([
      ['tree-edit', 3, 3, [0, 2], [0, 2]],
      ['tree-style', 4, 5, t.indexToPath(4), t.indexToPath(5)],
    ]);
    expect(t.indexToPath(4)).toEqual([1]);
    expect(t.indexToPath(5)).toEqual([1, 0]);
  });

  it('applies a change whose events cannot be located', () => {
    // the events are computed after the change ran: failing to locate them
    // must not stop the change, or a replica applies half a pack
    const d1 = new Document<Doc>('flat');
    const d2 = new Document<Doc>('flat');
    d1.update((r) => {
      r.t = new FlatTree({
        type: 'root',
        children: [{ type: 'p', children: [{ type: 'text', value: 'ab' }] }],
      });
    });
    syncFlat(d1, d2);
    const events: Array<any> = [];
    d2.subscribe('$.t', (e) => {
      if (e.type === 'remote-change') {
        events.push(...e.value.operations);
      }
    });
    d1.update((r) => r.t.edit(1, 3, { type: 'text', value: 'X' }));
    d1.update((r) => r.t.edit(0, 0, { type: 'p', children: [] }));
    const spy = vi
      .spyOn(FlatView.prototype, 'indexToPath')
      .mockImplementation(() => {
        throw new Error('no path');
      });
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    let warned = 0;
    try {
      syncFlat(d1, d2);
    } finally {
      warned = warn.mock.calls.length;
      spy.mockRestore();
      warn.mockRestore();
    }
    expect(d2.getRoot().t.toXML()).toBe(d1.getRoot().t.toXML());
    // Each goes out as one replacement of the whole content, which a binding
    // applies right; empty paths would read as the start of the document.
    expect(warned).toBeGreaterThan(0);
    const p = (text: string) => ({
      type: 'p',
      children: text ? [{ type: 'text', value: text }] : [],
    });
    expect(events.length).toBe(2);
    expect(events[0]).toMatchObject({
      type: 'tree-edit',
      from: 0,
      to: 4,
      fromPath: [0],
      toPath: [1],
      value: [p('X')],
    });
    expect(events[1]).toMatchObject({
      type: 'tree-edit',
      from: 0,
      to: 3,
      fromPath: [0],
      toPath: [1],
      value: [p(''), p('X')],
    });
  });

  it('lives beside a Tree in one document', () => {
    const doc = new Document<{ t: Tree; f: FlatTree }>('both');
    doc.update((r) => {
      r.t = new Tree({
        type: 'doc',
        children: [{ type: 'p', children: [{ type: 'text', value: 'ab' }] }],
      });
      r.f = new FlatTree({
        type: 'doc',
        children: [{ type: 'p', children: [{ type: 'text', value: 'ab' }] }],
      });
    });
    doc.update((r) => {
      r.t.edit(1, 1, { type: 'text', value: 'X' });
      r.f.edit(1, 1, { type: 'text', value: 'X' });
    });
    expect(doc.getRoot().t.toXML()).toBe(doc.getRoot().f.toXML());
    expect(doc.getRoot().f).toBeInstanceOf(FlatTree);
    expect(doc.getRoot().t).toBeInstanceOf(Tree);
  });

  // Go: TestFlatTreeSync
  it('styles the part a concurrent split took off and reads back a snapshot', () => {
    const [d1, d2] = newPair({
      type: 'root',
      children: [{ type: 'p', children: [{ type: 'text', value: 'abc' }] }],
    });
    d1.update((r) => {
      r.t.edit(2, 2, { type: 'text', value: 'x' });
      r.t.edit(4, 4, undefined, 1);
    });
    d2.update((r) => r.t.style(0, 1, { k: 'v' }));
    syncFlat(d1, d2);
    expect(d1.getRoot().t.toXML()).toBe(
      '<root><p k="v">axb</p><p k="v">c</p></root>',
    );
    expect(d2.getRoot().t.toXML()).toBe(d1.getRoot().t.toXML());

    const obj = converter.bytesToObject(
      converter.objectToBytes(d1.getRootObject()),
    );
    const got = obj.get('t') as unknown as CRDTFlatTree;
    expect(got).toBeInstanceOf(CRDTFlatTree);
    expect(got.toXML()).toBe(d1.getRoot().t.toXML());
  });

  // Go: TestFlatTreeGridWithoutTableType
  it('keeps a grid without a table type rectangular', () => {
    const waffle: Array<FlatTreeRule> = [
      { nodeType: 'doc', content: 'block+', marks: '', group: '' },
      { nodeType: 'block', content: '(inline | row)*', marks: '', group: '' },
      { nodeType: 'inline', content: 'text*', marks: '', group: '' },
      {
        nodeType: 'row',
        content: 'cell+',
        marks: '',
        group: '',
        tableRole: 'row',
      },
      {
        nodeType: 'cell',
        content: 'block+',
        marks: '',
        group: '',
        tableRole: 'cell',
      },
    ];
    const cell = (v: string) => ({
      type: 'cell',
      children: [
        {
          type: 'block',
          children: [
            { type: 'inline', children: [{ type: 'text', value: v }] },
          ],
        },
      ],
    });
    const row = (...cells: Array<any>) => ({ type: 'row', children: cells });
    const [d1, d2] = newPair(
      {
        type: 'doc',
        children: [
          {
            type: 'block',
            attributes: { type: 'table' },
            children: [row(cell('a'), cell('b')), row(cell('c'))],
          },
        ],
      },
      { rules: waffle },
    );
    const xa = '<cell><block><inline>a</inline></block></cell>';
    const xb = '<cell><block><inline>b</inline></block></cell>';
    const xc = '<cell><block><inline>c</inline></block></cell>';
    const empty = '<cell><block></block></cell>';
    const padded = `<doc><block type="table"><row>${xa}${xb}</row><row>${xc}${empty}</row></block></doc>`;
    expect(d1.getRoot().t.toXML()).toBe(padded);
    expect(d2.getRoot().t.toXML()).toBe(padded);

    d1.update((r) => {
      const blank = { type: 'cell', children: [{ type: 'block' }] } as any;
      r.t.editByPath([0, 0, 0], [0, 0, 0], blank);
      r.t.editByPath([0, 1, 0], [0, 1, 0], blank);
    });
    d2.update((r) => r.t.editByPath([0, 2], [0, 2], row(cell('d'), cell('e'))));
    syncFlat(d1, d2);
    expect(d2.getRoot().t.toXML()).toBe(d1.getRoot().t.toXML());
    expect(d1.getRoot().t.toXML()).toBe(
      '<doc><block type="table">' +
        `<row>${empty}${xa}${xb}</row>` +
        `<row>${empty}${xc}${empty}</row>` +
        `<row>${empty}<cell><block><inline>d</inline></block></cell><cell><block><inline>e</inline></block></cell></row>` +
        '</block></doc>',
    );
  });

  it('shows Devtools the nodes a Tree would show', () => {
    const doc = new Document<{ t: Tree; f: FlatTree }>('devtools');
    const root: any = {
      type: 'doc',
      children: [
        {
          type: 'p',
          attributes: { b: 'x' },
          children: [{ type: 'text', value: 'ab' }],
        },
        { type: 'p', children: [{ type: 'text', value: 'cd' }] },
      ],
    };
    doc.update((r) => {
      r.t = new Tree(root);
      r.f = new FlatTree(root);
    });
    const strip = (n: any): any => ({
      type: n.type,
      size: n.size,
      value: n.value,
      index: n.index,
      path: n.path,
      depth: n.depth,
      isRemoved: n.isRemoved,
      attributes: n.attributes,
      children: n.children.map(strip),
    });
    const info = doc.getRoot().f.toJSInfoForTest();
    expect(strip(info)).toEqual(strip(doc.getRoot().t.toJSInfoForTest()));
    const ids = new Set<string>();
    const collect = (n: any) => {
      ids.add(n.id);
      n.children.forEach(collect);
    };
    collect(info);
    expect(ids.size).toBe(5);
    expect(doc.toJSForTest().value).toMatchObject({
      f: { type: 'YORKIE_TREE' },
    });
  });

  it('places an inserted node after its equal neighbours, as yorkie does', () => {
    const [d1, d2] = newPair({
      type: 'doc',
      children: [{ type: 'p', children: [{ type: 'text', value: 'abcd' }] }],
    });
    const events: Array<any> = [];
    d2.subscribe('$.t', (e) => {
      if (e.type === 'remote-change') events.push(...e.value.operations);
    });
    // splits at the end of the text, each putting an empty paragraph
    // before the empty ones: the whole comparison strips the equal ends by
    // value and reports each after them
    for (let i = 0; i < 3; i++) {
      d1.update((r) => r.t.edit(5, 5, undefined, 1));
      syncFlat(d1, d2);
    }
    expect(d2.getRoot().t.toXML()).toBe(
      '<doc><p>abcd</p><p></p><p></p><p></p></doc>',
    );
    expect(events.map((e) => [e.type, e.from, e.to])).toEqual([
      ['tree-edit', 6, 6],
      ['tree-edit', 8, 8],
      ['tree-edit', 10, 10],
    ]);
  });

  it('books the same size on the clone as on the root', () => {
    const [d1, d2] = newPair({
      type: 'root',
      children: [
        { type: 'p', children: [{ type: 'text', value: 'abc' }] },
        { type: 'p', children: [{ type: 'text', value: 'def' }] },
      ],
    });
    const same = (d: Document<Doc>, step: string) => {
      (d as any).ensureClone();
      expect((d as any).clone.root.getDocSize(), step).toEqual(d.getDocSize());
    };
    same(d1, 'create');
    d1.update((r) => r.t.edit(2, 2, { type: 'text', value: 'x' }));
    same(d1, 'edit');
    d1.update((r) => r.t.style(0, 1, { k: 'v' }));
    same(d1, 'style');
    d1.update((r) => r.t.edit(5, 5, undefined, 1));
    same(d1, 'split');
    d1.update((r) => r.t.removeStyle(0, 1, ['k']));
    same(d1, 'remove style');
    d1.update((r) => r.t.style(0, 1, { k: 'w' }));
    same(d1, 'style again');

    // d2 styles and edits concurrently; d1 takes them on its clone as well
    d2.update((r) => r.t.style(5, 6, { q: '1' }));
    d2.update((r) => r.t.edit(6, 7));
    syncFlat(d1, d2);
    same(d1, 'remote');

    d1.history.undo();
    same(d1, 'undo style');
    d1.history.undo();
    same(d1, 'undo remove style');
    d1.history.redo();
    same(d1, 'redo');
    d1.update((r) => r.t.style(0, 1, { z: '1' }));
    d1.history.undo();
    same(d1, 'style then undo');

    syncFlat(d1, d2);
    expect(d1.garbageCollect(maxVectorOf([A1, A2]))).toBeGreaterThan(0);
    same(d1, 'gc');
    d1.update((r) => r.t.style(0, 1, { k: 'after gc' }));
    same(d1, 'style after gc');
    same(d2, 'the other replica');
  });

  it('shows attribute values as Tree shows them', () => {
    // strings, a number, a boolean, an object and strings that look like
    // JSON: each output and event must be Tree's
    const attrs: any = {
      s: 'str',
      n: 1,
      b: true,
      o: { a: 1 },
      j: '1',
      js: '{"a":1}',
      q: '"q"',
      t: 'true',
    };
    const run = (make: (root: any) => any) => {
      const d1 = new Document<any>('attrs');
      const d2 = new Document<any>('attrs');
      d1.setActor(A1);
      d2.setActor(A2);
      const local: Array<any> = [];
      const remote: Array<any> = [];
      const pick = (o: any) => ({
        type: o.type,
        from: o.from,
        to: o.to,
        value: o.value,
      });
      d1.subscribe('$.t', (e: any) => {
        if (e.type === 'local-change')
          local.push(...e.value.operations.map(pick));
      });
      d2.subscribe('$.t', (e: any) => {
        if (e.type === 'remote-change')
          remote.push(...e.value.operations.map(pick));
      });
      d1.update((r) => {
        r.t = make({
          type: 'doc',
          children: [
            {
              type: 'p',
              attributes: attrs,
              children: [{ type: 'text', value: 'ab' }],
            },
          ],
        });
      });
      syncFlat(d1, d2);
      d1.update((r) =>
        r.t.edit(4, 4, {
          type: 'p',
          attributes: attrs,
          children: [{ type: 'text', value: 'c' }],
        }),
      );
      d1.update((r) =>
        r.t.style(0, 1, { s2: 'x', n2: 2, o2: { b: [1] }, j2: '2' }),
      );
      d1.update((r) => r.t.removeStyle(0, 1, ['n2']));
      syncFlat(d1, d2);
      const t = d2.getRoot().t;
      return {
        json: JSON.parse(t.toJSON()),
        xml: t.toXML(),
        node: t.getRootTreeNode(),
        local,
        remote,
      };
    };
    const tree = run((root) => new Tree(root));
    const flat = run((root) => new FlatTree(root));
    expect(flat.xml).toBe(tree.xml);
    expect(flat.json).toEqual(tree.json);
    expect(flat.node).toEqual(tree.node);
    expect(flat.local).toEqual(tree.local);
    expect(flat.remote).toEqual(tree.remote);
    expect(flat.json.children[0].attributes).toMatchObject({
      n: 1,
      b: true,
      o: { a: 1 },
      j: '1',
      q: '"q"',
    });
  });

  it('refuses rules that make no view schema', () => {
    expect(
      () =>
        new FlatTree(undefined, {
          rules: [{ nodeType: 'p', content: '(text', marks: '', group: '' }],
        }),
    ).toThrow(/invalid flat tree rules/);
  });
});
