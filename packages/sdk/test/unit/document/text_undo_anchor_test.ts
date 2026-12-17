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

// Where a Text undo or redo puts back a piece this replica has purged, ported
// from Go's pkg/document/text_undo_recreate_test.go and
// text_undo_redo_anchor_test.go, plus the JS-only replays of a queued,
// persisted or re-issued undo.

import { describe, it, assert } from 'vitest';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { Change } from '@yorkie-js/sdk/src/document/change/change';
import { Document, ReissueToken } from '@yorkie-js/sdk/src/document/document';
import {
  RGATreeSplitNodeID,
  RGATreeSplitPos,
} from '@yorkie-js/sdk/src/document/crdt/rga_tree_split';
import { CRDTText } from '@yorkie-js/sdk/src/document/crdt/text';
import { EditOperation } from '@yorkie-js/sdk/src/document/operation/edit_operation';
import { OpSource } from '@yorkie-js/sdk/src/document/operation/operation';
import { Text } from '@yorkie-js/sdk/src/yorkie';
import {
  AdvClient,
  AdvServer,
  newAdvClients,
} from '@yorkie-js/sdk/test/helper/adv_sync';
import { maxVectorOf } from '@yorkie-js/sdk/test/helper/helper';

type Root = { t: Text };

const textOf = (c: AdvClient<Root>) => c.doc.getRoot().t.toString();

const edit = (c: AdvClient<Root>, from: number, to: number, s: string) =>
  c.doc.update((root) => root.t.edit(from, to, s));

const queueOf = (doc: Document<Root>) =>
  (doc as unknown as { localChanges: Array<Change<any>> }).localChanges;

/**
 * `restoreOf` is the edit an undo or redo queued last.
 */
const restoreOf = (doc: Document<Root>) =>
  queueOf(doc).at(-1)!.getOperations()[0] as EditOperation;

/**
 * `wireOf` is what the queued changes of `doc` look like on the wire.
 */
const wireOf = (doc: Document<Root>) =>
  queueOf(doc).map((change) => change.toStruct().operations);

/**
 * `overWire` returns the queued changes of `doc` as a peer decodes them.
 */
const overWire = (doc: Document<Root>) =>
  converter.fromChangePack(converter.toChangePack(doc.createChangePack()));

/**
 * `start` returns `n` replicas that hold `text` and no history.
 */
function start(n: number, text: string): [AdvServer, Array<AdvClient<Root>>] {
  const server = new AdvServer();
  const clients = newAdvClients<Root>(n);
  clients[0].doc.update((root) => {
    root.t = new Text();
    root.t.edit(0, 0, text);
  });
  syncAll(server, clients);
  clients[0].doc.clearHistory();
  return [server, clients];
}

/**
 * `syncAll` brings every replica up to date. Nothing is collected unless a
 * test calls `garbageCollect`, so it decides which replica purged what.
 */
function syncAll(server: AdvServer, clients: Array<AdvClient<Root>>): void {
  for (const c of [...clients, ...clients]) {
    server.sync(c, false);
  }
}

const everyActor = (clients: Array<AdvClient<Root>>) =>
  maxVectorOf(clients.map((c) => c.id));

describe('Text undo placement of a recreated piece', () => {
  // Runs Go's undo fuzz found, with collection on: a replica that purged a
  // piece recreated it somewhere other than where replicas holding its
  // tombstone revived it. Each step is a client and what it does: `i3A`
  // inserts "A" at 3, `d3-5` deletes [3, 5), `u` undoes, `r` redoes and `s`
  // syncs. `text` is what Go ends with. The last one is from the JS fuzz.
  for (const { name, steps, text } of [
    {
      name: 'unseen node after the left sibling, Go seed 133',
      steps:
        '2i7P 2d0-1 3d9-10 2d2-3 1d3-4 1d6-7 3s 2r 2s 1s 1i4C 2i8W 1u ' +
        '2s 3u 1d5-7 1r 2d1-3 3u 3d7-10 3u 1d4-5 2i0X 1d0-1 2r 1u 3i8W ' +
        '2u 3u 2d0-3 2s 1d2-3 1u 2u 2d4-5 2i2L 2s 1d1-4 1r 1d0-1',
      text: 'LWj',
    },
    {
      name: 'unseen node after the left sibling, Go seed 425',
      steps:
        '1i0D 1u 1u 1u 1i1S 2d8-10 1u 1r 3s 1d3-4 3d5-8 2u 1i6B 2r 2s ' +
        '2i7T 1d2-4 2u 1s 3u 2u 2i3L 1s 3s 1d3-6 3i7R 1i1Z 1u 2r 2d4-7 ' +
        '2i0J 3s 1d3-4 2d7-8 1u 1i4I 2d7-8 2u 1d1-3 3i8J',
      text: 'JaLhIRJj',
    },
    {
      name: "span cut at the issuer's chain gaps, Go seed 412",
      steps:
        '3d7-8 1s 1d4-5 2s 3s 2s 2d7-8 2s 3u 1i2E 3u 3d5-7 1s 3i3D 2s ' +
        '2r 3i6C 3d1-4 3r 3i7F 3u 2u 3s 3s 3u 1s 2i8Y 2i5X 2u 3d3-5 ' +
        '3d2-3 1r 1i3P 1s 3d1-2 1i7E 1u 3d1-3 1d0-1 2s',
      text: 'PhiYj',
    },
    {
      name: 'issuer anchor, Go seed 436',
      steps:
        '1s 2i2G 1i0V 1d5-7 2i7O 2u 1d6-8 2s 1d3-6 1u 2d8-10 1s 2s ' +
        '2d3-6 1u 3s 1s 2s 3i5E 2r 3s 3d4-6 3s 2s 3i1W 1s 3d4-5 2u ' +
        '1d0-2 1s 2i0J 1i2D 2u 3u 1s 2i4V 1r 1d1-3 3d4-5 2u',
      text: 'WbGcd',
    },
    {
      name: 'issuer anchor, Go seed 577',
      steps:
        '1r 3d5-7 2r 2i7L 2s 1i10F 3u 2d1-4 2d1-4 1d9-10 3u 1u 3i3R 3u ' +
        '1u 3i8S 3d0-3 1d3-4 1d6-7 1r 1r 3d5-8 1u 3d3-5 3s 3r 1s 2s ' +
        '2d0-1 3s 3u 2i0O 2i0K 3i2Y 3u 3u 1u 1s 3d0-3',
      text: 'KOij',
    },
    {
      name: 'issuer anchor, Go seed 609',
      steps:
        '2u 2u 3s 3i10Y 2i2B 3d0-3 1u 3s 3u 2u 1d5-7 3d7-9 2s 1d2-5 3u ' +
        '2s 3s 3s 1i2W 1s 2s 1r 2r 2r 2d4-7 3i0J 2u 3s 3d6-8 3u 1r 1s ' +
        '1u 2u 1u 1s 2s 1s 2d9-10 1u',
      text: 'Jabcdefghij',
    },
    {
      name: 'issuer anchor, Go seed 763',
      steps:
        '3i7Q 3d5-8 3s 3s 2d3-6 2d6-7 2u 2u 2i4A 3s 3r 1i3L 2d6-7 2u 3s ' +
        '1r 2d3-6 1r 2i3N 3r 2u 2i4Q 3s 2r 2s 3i0S 1s 3s 2s 3r 3s 3u 3u ' +
        '3i1E 3d8-10 3d3-5 2d7-9 2i2Z 1u 2d7-8',
      text: 'aEZbfQg',
    },
    {
      name: 'issuer anchor, Go seed 942',
      steps:
        '1i10K 2d4-6 3i10Z 3d2-5 2r 3i6L 1u 3s 2s 3i9Z 3d6-9 2i3X 1s 2u ' +
        '2u 2u 2d2-5 3s 1u 1i4L 2d5-6 1i8N 3i5O 3i6C 3u 3u 2u 2u 3s 2s ' +
        '1s 2i1O 3s 2u 2d1-4 3u 1u 2u 2s 2d1-3',
      text: 'aghLiLjZZ',
    },
    {
      name: 'a later span beside another insertion the undo revives',
      steps: '2i2D 2d4-5 2s 3s 3d1-4 3s 1s 3u 2s',
      text: 'abDcefghij',
    },
  ]) {
    it(`converges: ${name}`, () => {
      const server = new AdvServer();
      const clients = newAdvClients<Root>(3);
      clients[0].doc.update((root) => {
        root.t = new Text();
        root.t.edit(0, 0, 'abcdefghij');
      });
      for (const c of [...clients, clients[0]]) {
        server.sync(c, true);
      }
      clients[0].doc.clearHistory();

      for (const step of steps.split(' ')) {
        const c = clients[Number(step[0]) - 1];
        const arg = step.slice(2);
        switch (step[1]) {
          case 'i': {
            const at = Number(arg.slice(0, -1));
            edit(c, at, at, arg.slice(-1));
            break;
          }
          case 'd': {
            const [from, to] = arg.split('-').map(Number);
            edit(c, from, to, '');
            break;
          }
          case 'u':
            c.doc.history.undo();
            break;
          case 'r':
            c.doc.history.redo();
            break;
          default:
            server.sync(c, true);
        }
      }
      for (let round = 0; round < 3; round++) {
        for (const c of clients) {
          server.sync(c, true);
        }
      }
      assert.deepEqual(clients.map(textOf), [text, text, text]);
    });
  }

  // The anchor the issuer writes on an outgoing restore is node-relative,
  // while stacked entries are reconciled against remote edits as offsets from
  // the head. A redo that inherited it was shifted by the remote deletion and
  // recreated the purged insertion in the middle of a node.
  for (const gc of [false, true]) {
    it(`keeps the history position of a redo after a restore (gc ${gc ? 'on' : 'off'})`, () => {
      const [server, clients] = start(2, 'hellobc');
      const [c1, c2] = clients;

      // c1 replaces "b" with "X", then undoes it: "X" is removed again and
      // "b" revived.
      edit(c1, 5, 6, 'X');
      syncAll(server, clients);
      c1.doc.history.undo();
      syncAll(server, clients);
      assert.deepEqual(clients.map(textOf), ['hellobc', 'hellobc']);

      // c1 purges the tombstone of "X"; c2 still holds it.
      if (gc) {
        assert.isAbove(c1.doc.garbageCollect(everyActor(clients)), 0);
      }

      // A remote deletion in front of the redo's position.
      edit(c2, 0, 2, '');
      syncAll(server, clients);
      c1.doc.history.redo();
      syncAll(server, clients);
      assert.deepEqual(clients.map(textOf), ['lloXc', 'lloXc']);
      assert.equal(c1.doc.toSortedJSON(), c2.doc.toSortedJSON());
    });
  }
});

describe('Text undo anchors on the wire', () => {
  // Released SDKs resolve from and to of every remote edit against their own
  // chain and reject the change when one names a node they purged. The piece
  // right before "c" is the dead "b". Its removal was reported, so a peer may
  // no longer hold it, and the issuer names "a".
  it('names a node that is live for the issuer', () => {
    const [server, clients] = start(2, 'a');
    const [c1, c2] = clients;
    edit(c1, 1, 1, 'b');
    edit(c1, 2, 2, 'c');
    edit(c1, 1, 2, '');
    edit(c1, 1, 2, '');
    syncAll(server, clients);
    assert.isAbove(c2.doc.garbageCollect(everyActor(clients)), 0);

    c1.doc.history.undo();
    const op = restoreOf(c1.doc);
    const peerText = c2.doc.getRootObject().get('t') as unknown as CRDTText;
    assert.isTrue(op.getFromPos().equals(op.getToPos()));
    assert.doesNotThrow(() => peerText.normalizePos(op.getFromPos()));
    syncAll(server, clients);
    assert.deepEqual(clients.map(textOf), ['ac', 'ac']);
  });

  // An issuer may also send the dead node right before the piece as from, and
  // the live one as to. A replica that purged the former reads the latter.
  it('reads to when the node from names is purged', () => {
    const [server, clients] = start(2, 'a');
    const [c1, c2] = clients;
    edit(c1, 1, 1, 'b');
    edit(c1, 2, 2, 'c');
    edit(c1, 1, 2, '');
    edit(c1, 1, 2, '');
    edit(c1, 0, 0, 'zz');
    syncAll(server, clients);

    const nodes = [
      ...(
        c1.doc.getRootObject().get('t') as unknown as CRDTText
      ).getRGATreeSplit(),
    ];
    const dead = nodes.find((n) => n.getValue().toString() === 'b')!;
    c1.doc.history.undo(); // "zz"
    c1.doc.history.undo(); // "c"
    const op = restoreOf(c1.doc);
    const sent = EditOperation.create(
      op.getParentCreatedAt(),
      RGATreeSplitPos.of(dead.getID(), 1),
      op.getToPos(),
      '',
      new Map(),
      op.getExecutedAt(),
      undefined,
      op.getRestoreSpans(),
      op.getRestoreMode(),
      op.getRetombstoneSpans(),
    );
    const changes = [...queueOf(c1.doc)];
    changes[1] = Change.create({
      id: changes[1].getID(),
      operations: [sent],
    });

    edit(c2, 3, 3, '!');
    assert.isAbove(c2.doc.garbageCollect(everyActor(clients)), 0);
    c2.doc.applyChanges(changes, OpSource.Remote);
    c1.doc.applyChanges(overWire(c2.doc).getChanges(), OpSource.Remote);
    assert.deepEqual(clients.map(textOf), ['a!c', 'a!c']);
  });
});

// A queued undo runs again after a reload, after a snapshot and when a
// pre-attach document gets its actor. `historyFrom` and `historyTo` are
// local-only, so the copies hold no stacked position, and the change may have
// been pushed already: a replay must land where the peers put the issued
// change, and must not rewrite it.
describe('Text undo replay', () => {
  /**
   * `queuedUndo` returns a client whose queued undo revives "X", a replica
   * that purged it and one that holds its tombstone. The stacked position of
   * the undo is stale: it still reads 1, and "ZZ" came back in front since,
   * which no stacked entry is reconciled against.
   */
  function queuedUndo() {
    const [server, clients] = start(3, 'ab');
    const [c1, holder, purged] = clients;
    edit(c1, 1, 1, 'X');
    syncAll(server, clients);
    edit(holder, 0, 0, 'ZZ');
    holder.doc.history.undo();
    syncAll(server, clients);
    edit(c1, 1, 2, '');
    syncAll(server, clients);
    holder.doc.history.redo();
    syncAll(server, clients);
    assert.deepEqual(clients.map(textOf), ['ZZab', 'ZZab', 'ZZab']);

    assert.isAbove(purged.doc.garbageCollect(everyActor(clients)), 0);
    return { c1, holder, purged };
  }

  const want = 'ZZaXb';

  it('places a queued undo like the peers after a snapshot', () => {
    const { c1, holder, purged } = queuedUndo();
    const snapshot = converter.snapshotToBytes(
      purged.doc.getRootObject(),
      new Map(),
    );
    const vector = purged.doc.getVersionVector();

    c1.doc.history.undo();
    assert.equal(textOf(c1), want);
    const wire = wireOf(c1.doc);
    for (const peer of [holder, purged]) {
      peer.doc.applyChanges(overWire(c1.doc).getChanges(), OpSource.Remote);
      assert.equal(textOf(peer), want);
    }

    c1.doc.applySnapshot(1n, vector, snapshot);
    assert.equal(textOf(c1), want);
    assert.deepEqual(wireOf(c1.doc), wire);
  });

  it('places a persisted undo like the peers after a reload', () => {
    const { c1, purged } = queuedUndo();
    c1.doc.history.undo();
    const structs = JSON.parse(
      JSON.stringify(
        c1.doc.getPendingChangesAfter(0).map(({ struct }) => struct),
      ),
    );

    // The stored snapshot is one the server collected.
    const restored = Document.fromBytes<Root>('adv-doc', purged.doc.toBytes());
    restored.restoreAppendedChanges(structs);
    assert.equal(restored.getRoot().t.toString(), want);
    assert.deepEqual(wireOf(restored), wireOf(c1.doc));
  });

  it('keeps the issued anchor through a pre-attach re-issue', () => {
    const doc = new Document<Root>('reissue');
    doc.update((root) => {
      root.t = new Text();
      root.t.edit(0, 0, 'ab');
    });
    doc.update((root) => root.t.edit(1, 1, 'X'));
    doc.update((root) => root.t.edit(1, 2, ''));
    doc.history.undo();
    const issued = restoreOf(doc);

    const actor = 'f'.repeat(24);
    assert.isTrue(doc.setActor(actor, { reissue: ReissueToken }));
    const reissued = restoreOf(doc);
    assert.equal(
      reissued.getFromPos().toTestString(),
      RGATreeSplitPos.of(
        RGATreeSplitNodeID.of(
          issued.getFromPos().getID().getCreatedAt().setActor(actor),
          issued.getFromPos().getID().getOffset(),
        ),
        1,
      ).toTestString(),
    );

    const peer = new Document<Root>('reissue');
    peer.applyChanges(overWire(doc).getChanges(), OpSource.Remote);
    assert.equal(doc.getRoot().t.toString(), 'aXb');
    assert.equal(peer.getRoot().t.toString(), 'aXb');
  });
});
