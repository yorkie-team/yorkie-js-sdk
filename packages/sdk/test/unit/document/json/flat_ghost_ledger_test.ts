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

// A port of yorkie's pkg/document/flat_ghost_ledger_test.go.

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
import { MaxLamport } from '@yorkie-js/sdk/src/document/time/ticket';
import { CRDTFlatTree } from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import { maxVectorOf } from '@yorkie-js/sdk/test/helper/helper';

type Doc = { f: FlatTree };

const actorA = '000000000000000000000001';
const actorB = '000000000000000000000002';
const actorC = '000000000000000000000003';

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
const snapshot = (d: Document<Doc>) =>
  converter.snapshotToBytes(d.getRootObject(), new Map());
const ghosts = (d: Document<Doc>) => {
  const tree = d.getRootObject().get('f') as unknown as CRDTFlatTree;
  let n = 0;
  for (const node of tree.getRGA()) {
    if (node.getValue().ghost) {
      n++;
    }
  }
  return n;
};
const paras = (s: string): any => ({
  type: 'root',
  children: [{ type: 'p', children: [{ type: 'text', value: s }] }],
});

describe('FlatTree ghost join ledger', () => {
  // The joined ghost keeps the later ticket, so a replica that purged both
  // pieces and one that loaded a snapshot taken between record a different
  // ticket for the first piece, and an undo of the first deletion cancels a
  // different ticket on each. Both tickets were known everywhere before
  // either purge, so no change can tell them apart, and once the cancels
  // are known everywhere the ledgers are pruned and the snapshots are equal.
  it('joins ghosts of one actor at different tickets without divergence', () => {
    const d1 = new Document<Doc>('ghost-ledger');
    const d2 = new Document<Doc>('ghost-ledger');
    d1.setActor(actorA);
    d2.setActor(actorB);
    d1.update((r) => {
      r.f = new FlatTree(paras('abcd'));
    });
    broadcast(d1, d2);
    d1.clearHistory();

    d1.update((r) => r.f.edit(2, 3, undefined, 0), 'remove b');
    broadcast(d1, d2);
    const afterB = d1.getVersionVector().deepcopy();
    afterB.set(actorB, MaxLamport);
    d1.update((r) => r.f.edit(2, 3, undefined, 0), 'remove c');
    broadcast(d1, d2);
    expect(flatXML(d1)).toBe('<root><p>ad</p></root>');

    const everything = maxVectorOf([actorA, actorB, actorC]);
    expect(d1.garbageCollect(everything)).toBe(2);
    expect(d2.garbageCollect(afterB)).toBe(1);
    expect(ghosts(d1), 'the two ghosts are one').toBe(1);
    expect(ghosts(d2)).toBe(1);

    const d3 = new Document<Doc>('ghost-ledger');
    d3.setActor(actorC);
    d3.applyChangePack(
      ChangePack.create(
        'ghost-ledger',
        InitialCheckpoint,
        false,
        [],
        d2.getVersionVector().deepcopy(),
        snapshot(d2),
      ),
    );
    expect(d2.garbageCollect(afterB)).toBe(0);
    expect(d2.garbageCollect(everything), 'd2 purges c later').toBe(1);
    expect(ghosts(d2), 'and joins it').toBe(1);
    expect(ghosts(d3)).toBe(1);

    d1.history.undo();
    broadcast(d1, d2, d3);
    d1.history.undo();
    broadcast(d1, d2, d3);
    for (const d of [d1, d2, d3]) {
      expect(flatXML(d)).toBe('<root><p>abcd</p></root>');
    }
    expect(d2.getDocSize()).toEqual(d1.getDocSize());
    expect(d3.getDocSize()).toEqual(d1.getDocSize());
    expect(snapshot(d2)).toEqual(snapshot(d1));
    expect(snapshot(d3), 'the ledgers name different tickets').not.toEqual(
      snapshot(d1),
    );

    d2.update((r) => r.f.edit(3, 3, { type: 'text', value: 'X' }, 0));
    d3.update((r) => r.f.edit(2, 4, undefined, 0));
    d1.history.redo();
    broadcast(d2, d1, d3);
    broadcast(d3, d1, d2);
    broadcast(d1, d2, d3);
    for (const d of [d2, d3]) {
      expect(flatXML(d)).toBe(flatXML(d1));
      expect(d.getDocSize()).toEqual(d1.getDocSize());
    }

    const n1 = d1.garbageCollect(everything);
    expect(d2.garbageCollect(everything)).toBe(n1);
    expect(d3.garbageCollect(everything)).toBe(n1);
    for (const d of [d2, d3]) {
      expect(d.getDocSize()).toEqual(d1.getDocSize());
      expect(snapshot(d)).toEqual(snapshot(d1));
    }

    d3.update((r) => r.f.edit(1, 1, { type: 'text', value: 'Y' }, 0));
    d1.history.undo();
    broadcast(d3, d1, d2);
    broadcast(d1, d2, d3);
    for (const d of [d2, d3]) {
      expect(flatXML(d)).toBe(flatXML(d1));
    }
    // the same as Go's
    expect(flatXML(d1)).toBe('<root><p>YaXd</p></root>');
  });
});
