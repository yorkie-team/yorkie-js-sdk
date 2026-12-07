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

// A port of yorkie's pkg/document/flat_split_attrs_test.go.

import { describe, it, expect } from 'vitest';
import { Document } from '@yorkie-js/sdk/src/document/document';
import { FlatTree } from '@yorkie-js/sdk/src/yorkie';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { ChangePack } from '@yorkie-js/sdk/src/document/change/change_pack';
import {
  Checkpoint,
  InitialCheckpoint,
} from '@yorkie-js/sdk/src/document/change/checkpoint';
import { InitialVersionVector } from '@yorkie-js/sdk/src/document/time/version_vector';

type Doc = { f: FlatTree };

const actorA = '000000000000000000000001';
const actorB = '000000000000000000000002';

/**
 * `broadcast` sends the local changes of `from` to every other document
 * through the wire encoding, then acknowledges them on `from`.
 */
function broadcast(from: Document<Doc>, ...tos: Array<Document<Doc>>) {
  const pack = from.createChangePack();
  const pb = converter.toChangePack(pack);
  for (const to of tos) {
    to.applyChangePack(
      ChangePack.create(
        pack.getDocumentKey(),
        Checkpoint.of(0n, 0),
        false,
        converter.fromChangePack(pb).getChanges(),
        InitialVersionVector,
      ),
    );
  }
  from.applyChangePack(
    ChangePack.create(
      pack.getDocumentKey(),
      pack.getCheckpoint(),
      false,
      [],
      InitialVersionVector,
    ),
  );
}

const flatXML = (d: Document<Doc>) => d.getRoot().f.toXML();
const count = (s: string, sub: string) => s.split(sub).length - 1;

/**
 * `newSplitPair` returns two synced documents holding
 * <p id="a" align="left" k="v">abcd</p> at key "f", with no history.
 */
function newSplitPair(): [Document<Doc>, Document<Doc>] {
  const d1 = new Document<Doc>('split-attrs');
  const d2 = new Document<Doc>('split-attrs');
  d1.setActor(actorA);
  d2.setActor(actorB);
  d1.update((r) => {
    r.f = new FlatTree({
      type: 'root',
      children: [
        {
          type: 'p',
          attributes: { id: 'a', align: 'left', k: 'v' },
          children: [{ type: 'text', value: 'abcd' }],
        },
      ],
    });
  });
  broadcast(d1, d2);
  d1.clearHistory();
  return [d1, d2];
}

describe('FlatTree split with attributes', () => {
  it('gives the new block the attributes, the rest as a split copies them', () => {
    const [d1, d2] = newSplitPair();
    // id changes, align stays, k is left out
    d1.update((r) => r.f.edit(3, 3, undefined, 1, { id: 'b', align: 'left' }));
    const want =
      '<root><p align="left" id="a" k="v">ab</p><p align="left" id="b">cd</p></root>';
    expect(flatXML(d1)).toBe(want);
    broadcast(d1, d2);
    expect(flatXML(d2)).toBe(want);
    expect(d2.getDocSize()).toEqual(d1.getDocSize());

    // and from a snapshot
    const d3 = new Document<Doc>('split-attrs');
    d3.applyChangePack(
      ChangePack.create(
        'split-attrs',
        InitialCheckpoint,
        false,
        [],
        d1.getVersionVector().deepcopy(),
        converter.snapshotToBytes(d1.getRootObject(), new Map()),
      ),
    );
    expect(flatXML(d3)).toBe(want);
  });

  it('gives only the outermost copy of a deeper split the attributes', () => {
    const doc = new Document<Doc>('split-attrs');
    doc.update((r) => {
      r.f = new FlatTree({
        type: 'root',
        children: [
          {
            type: 'q',
            attributes: { id: 'q' },
            children: [
              {
                type: 'p',
                attributes: { id: 'a' },
                children: [{ type: 'text', value: 'abcd' }],
              },
            ],
          },
        ],
      });
    });
    doc.update((r) => r.f.edit(4, 4, undefined, 2, { id: 'q2' }));
    expect(flatXML(doc)).toBe(
      '<root><q id="q"><p id="a">ab</p></q><q id="q2"><p id="a">cd</p></q></root>',
    );
  });

  it('keeps a key removed before the split removed', () => {
    const [d1, d2] = newSplitPair();
    d1.update((r) => {
      r.f.removeStyle(0, 1, ['k']);
      r.f.edit(3, 3, undefined, 1, { id: 'b', align: 'left' });
    });
    const want =
      '<root><p align="left" id="a">ab</p><p align="left" id="b">cd</p></root>';
    expect(flatXML(d1)).toBe(want);
    broadcast(d1, d2);
    expect(flatXML(d2)).toBe(want);
  });

  it('takes the attributes in a split by path and in an edit by path', () => {
    const [d1] = newSplitPair();
    d1.update((r) => r.f.splitByPath([0, 2], { id: 'b' }));
    expect(flatXML(d1)).toBe(
      '<root><p align="left" id="a" k="v">ab</p><p id="b">cd</p></root>',
    );
    d1.update((r) => r.f.editByPath([1, 1], [1, 1], undefined, 1, { n: 1 }));
    expect(flatXML(d1)).toBe(
      '<root><p align="left" id="a" k="v">ab</p><p id="b">c</p><p n="1">d</p></root>',
    );
  });

  it('needs a split and no content', () => {
    const [d1] = newSplitPair();
    expect(() =>
      d1.update((r) => r.f.edit(3, 3, undefined, 0, { id: 'b' })),
    ).toThrow('split attributes need a split level above zero');
    expect(() =>
      d1.update((r) =>
        r.f.edit(3, 3, { type: 'text', value: 'x' }, 1, { id: 'b' }),
      ),
    ).toThrow('split attributes cannot be given with content');
    expect(flatXML(d1)).toBe(
      '<root><p align="left" id="a" k="v">abcd</p></root>',
    );
  });

  it('keeps the ids of concurrent splits at one place', () => {
    const [d1, d2] = newSplitPair();
    d1.update((r) =>
      r.f.edit(3, 3, undefined, 1, { id: 'n1', align: 'left', k: 'v' }),
    );
    d2.update((r) =>
      r.f.edit(3, 3, undefined, 1, { id: 'n2', align: 'left', k: 'v' }),
    );
    broadcast(d1, d2);
    broadcast(d2, d1);
    const xml = flatXML(d1);
    expect(flatXML(d2)).toBe(xml);
    for (const id of ['id="a"', 'id="n1"', 'id="n2"']) {
      expect(count(xml, id), xml).toBe(1);
    }
  });

  it('pin: a split then a style of the new block reaches the other split', () => {
    // what an app had to do before: the range write of the style reaches
    // the copy a concurrent split made, and the ids are duplicated
    const [d1, d2] = newSplitPair();
    d1.update((r) => {
      r.f.edit(3, 3, undefined, 1);
      r.f.styleByPath([1], [2], { id: 'n1' });
    });
    d2.update((r) => {
      r.f.edit(3, 3, undefined, 1);
      r.f.styleByPath([1], [2], { id: 'n2' });
    });
    broadcast(d1, d2);
    broadcast(d2, d1);
    const xml = flatXML(d1);
    expect(flatXML(d2)).toBe(xml);
    expect(
      count(xml, 'id="n1"') !== 1 || count(xml, 'id="n2"') !== 1,
      xml,
    ).toBe(true);
  });

  it('lets a style of the original concurrent with the split reach both halves', () => {
    const [d1, d2] = newSplitPair();
    d1.update((r) => r.f.style(0, 1, { align: 'center' }));
    d2.update((r) =>
      r.f.edit(3, 3, undefined, 1, { id: 'b', align: 'left', k: 'v' }),
    );
    broadcast(d1, d2);
    broadcast(d2, d1);
    const want =
      '<root><p align="center" id="a" k="v">ab</p><p align="center" id="b" k="v">cd</p></root>';
    expect(flatXML(d1)).toBe(want);
    expect(flatXML(d2)).toBe(want);
  });

  it('undoes and redoes the split', () => {
    const [d1, d2] = newSplitPair();
    d1.update((r) => r.f.edit(3, 3, undefined, 1, { id: 'b' }));
    const split =
      '<root><p align="left" id="a" k="v">ab</p><p id="b">cd</p></root>';
    expect(flatXML(d1)).toBe(split);
    d1.history.undo();
    expect(flatXML(d1)).toBe(
      '<root><p align="left" id="a" k="v">abcd</p></root>',
    );
    d1.history.redo();
    expect(flatXML(d1)).toBe(split);
    broadcast(d1, d2);
    expect(flatXML(d2)).toBe(split);
    expect(d2.getDocSize()).toEqual(d1.getDocSize());
  });

  it('tells the split and the new block attributes in the remote event', () => {
    // the split, then the new block's attributes as styles of it (the way
    // a split and a style in one change are told)
    const [d1, d2] = newSplitPair();
    const events: Array<any> = [];
    d2.subscribe('$.f', (e) => {
      if (e.type === 'remote-change') {
        events.push(...e.value.operations);
      }
    });
    d1.update((r) => r.f.edit(3, 3, undefined, 1, { id: 'b' }));
    broadcast(d1, d2);
    expect(
      events.map((e) => [
        e.type,
        e.from,
        e.to,
        e.splitLevel,
        e.value?.attributes,
        e.value?.attributesToRemove,
      ]),
    ).toEqual([
      ['tree-edit', 3, 3, 1, undefined, undefined],
      ['tree-style', 4, 5, undefined, { id: 'b' }, undefined],
      ['tree-style', 4, 5, undefined, undefined, ['align', 'k']],
    ]);
  });
});
