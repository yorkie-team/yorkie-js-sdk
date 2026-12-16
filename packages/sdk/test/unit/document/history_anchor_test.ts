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

// These tests pin how an undo or a redo finds its anchor once the slot it
// captured is one a peer may have collected, and what the change it produces
// looks like wherever it is replayed. They are the counterparts of Go's
// pkg/document/history_{anchor,redo_order,dead_run,forward_internal}_test.go
// and crdt/history_slot_covered_internal_test.go, plus the replays only this
// SDK has: the offline queue, the pre-attach re-issue, the persisted envelope
// and the devtools recording.

import { describe, it, expect } from 'vitest';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { CRDTArray } from '@yorkie-js/sdk/src/document/crdt/array';
import {
  HistoryContext,
  SlotForwarding,
} from '@yorkie-js/sdk/src/document/crdt/history_anchor';
import { Primitive } from '@yorkie-js/sdk/src/document/crdt/primitive';
import { RGATreeList } from '@yorkie-js/sdk/src/document/crdt/rga_tree_list';
import { Document, ReissueToken } from '@yorkie-js/sdk/src/document/document';
import { History } from '@yorkie-js/sdk/src/document/history';
import { JSONArray } from '@yorkie-js/sdk/src/document/json/array';
import { MoveOperation } from '@yorkie-js/sdk/src/document/operation/move_operation';
import {
  InitialTimeTicket,
  TimeTicket,
} from '@yorkie-js/sdk/src/document/time/ticket';
import { VersionVector } from '@yorkie-js/sdk/src/document/time/version_vector';
import { AdvServer, newAdvClients } from '@yorkie-js/sdk/test/helper/adv_sync';
import {
  Doc,
  Client,
  actorOf,
  edit,
  update,
  idAt,
  json,
  sync,
  deliver,
  crdtArr,
  expectSameState,
  queued,
  opsOf,
  slots,
} from '@yorkie-js/sdk/test/helper/array_state';

const abc = () => ['a', 'b', 'c'];

function newDoc(values: Array<unknown>, actor?: string): Document<Doc> {
  const doc = new Document<Doc>('adv-doc');
  if (actor) {
    doc.setActor(actor);
  }
  edit(doc, (r) => (r.arr = values as unknown as JSONArray<any>));
  return doc;
}

// trio returns three clients that all hold the given array.
function trio(values: Array<unknown>): [AdvServer, Client, Client, Client] {
  const srv = new AdvServer();
  const cs = newAdvClients<Doc>(3);
  edit(cs[0].doc, (r) => (r.arr = values as unknown as JSONArray<any>));
  sync(srv, true, ...cs, ...cs);
  return [srv, cs[0], cs[1], cs[2]];
}

function structs(doc: Document<Doc>): string {
  return JSON.stringify(doc.getPendingChangeStructs());
}

function forwardOf(doc: Document<Doc>): SlotForwarding {
  return (
    doc as unknown as { internalHistory: History<any> }
  ).internalHistory.getForward();
}

describe('history anchors', () => {
  // The anchor of the undo is a move slot, which is not an element identity,
  // so `insertAfter` has no fallback for it once the slot is purged.
  it('an undo lands where an anchor a collection purged stood', () => {
    const doc = newDoc(['x', 'a', 'b']);
    // Leave a and b on move slots.
    update(doc, (arr) => arr.moveAfterByIndex!(2, 1));
    update(doc, (arr) => arr.moveAfterByIndex!(2, 1));
    expect(json(doc)).toBe('["x","a","b"]');
    doc.clearHistory();

    // The undo of this removal anchors on the slot of a, which the move then
    // leaves dead and the collection purges.
    const slot = crdtArr(doc).getAllRGANodes().at(-2)!.getPositionCreatedAt();
    update(doc, (arr) => arr.delete!(2));
    update(doc, (arr) => arr.moveFront!(idAt(arr, 1)));
    expect(json(doc)).toBe('["a","x"]');
    expect(doc.garbageCollect(doc.getVersionVector())).toBeGreaterThan(1);
    // Only the purged slot a stacked anchor names leaves a record.
    expect([...forwardOf(doc).keys()]).toEqual([slot.toIDString()]);

    doc.history.undo();
    expect(json(doc)).toBe('["x","a"]');
    doc.history.undo();
    expect(json(doc)).toBe('["x","a","b"]');
    doc.history.redo();
    expect(json(doc)).toBe('["x","a"]');
  });

  // Each reverse anchors on the element removed just before it, and every one
  // of those was purged.
  it('front removals are undone in order after a local collection', () => {
    const doc = newDoc(['x1', 'p', 'x2', 'q', 's']);
    for (let i = 0; i < 4; i++) {
      update(doc, (arr) => arr.delete!(0));
    }
    expect(json(doc)).toBe('["s"]');
    expect(doc.garbageCollect(doc.getVersionVector())).toBeGreaterThan(0);
    for (let i = 0; i < 4; i++) {
      doc.history.undo();
    }
    expect(json(doc)).toBe('["x1","p","x2","q","s"]');
  });

  // Building a change pack makes a removal one a peer may collect, so the
  // replay has to stop naming the slot. It must still restore the states the
  // replay that names it restores. A peer moved the anchor: had this document
  // done it, undoing that move would have given the stacked undos its new slot.
  it('an undo that stops naming a dead anchor keeps the order', () => {
    const run = (sent: boolean) => {
      const doc = newDoc(abc(), actorOf(1));
      doc.clearHistory();
      let dead: TimeTicket;
      update(doc, (arr) => {
        dead = idAt(arr, 0);
        arr.moveLast!(idAt(arr, 1));
      });
      update(doc, (arr) => arr.moveLast!(idAt(arr, 1)));

      const peer = new Document<Doc>('adv-doc');
      peer.setActor(actorOf(2));
      deliver(peer, queued(doc));
      update(peer, (arr) => arr.moveLast!(idAt(arr, 0)));
      deliver(doc, queued(peer));

      const before = sent ? queued(doc).length : 0;
      const states = [json(doc)];
      for (const step of ['undo', 'undo', 'redo', 'redo']) {
        doc.history[step as 'undo' | 'redo']();
        states.push(json(doc));
      }
      const anchors = opsOf(queued(doc).slice(before))
        .filter((op) => op instanceof MoveOperation)
        .map((op) => (op as MoveOperation).getPrevCreatedAt().toIDString());
      return { states, anchors, dead: dead!.toIDString() };
    };

    const unsent = run(false);
    const sent = run(true);
    expect(sent.states).toEqual(unsent.states);
    expect(sent.states.slice(0, 3)).toEqual([
      '["b","c","a"]',
      '["c","b","a"]',
      '["b","c","a"]',
    ]);
    expect(unsent.anchors).toContain(unsent.dead);
    expect(sent.anchors).not.toContain(sent.dead);
  });

  // a inserts v5 and then v0 after D, undoes both, and b removes D. Once a has
  // reported that removal, it redoes both. Anchoring each redo on the nearest
  // live slot without remembering the first placement puts v0 behind v5.
  it('redos after a peer removed their anchor keep the order', () => {
    for (const gc of [false, true]) {
      const [srv, a, b, c] = trio(['a', 'D']);
      update(a, (arr) => arr.insertIntegerAfter!(1, 5));
      update(a, (arr) => arr.insertIntegerAfter!(1, 0));
      expect(json(a)).toBe('["a","D",0,5]');
      a.doc.history.undo();
      a.doc.history.undo();
      expect(json(a)).toBe('["a","D"]');
      update(b, (arr) => arr.delete!(1));
      sync(srv, gc, b, a, c, b, a, c, b, a, c);

      a.doc.history.redo();
      a.doc.history.redo();
      sync(srv, gc, a, b, c, a, b, c, a, b, c);
      for (const x of [a, b, c]) {
        expect(json(x), `gc=${gc}`).toBe('["a",0,5]');
      }
    }
  });

  // deadRun builds [P, K, e2, A, e1, Q] on a replica that then removes e1 and
  // e2 while a peer removes K and A. Its undos anchor e1 on A and e2 on K.
  function deadRun(e1First: boolean): [Document<Doc>, Record<string, string>] {
    const peer = newDoc(['P', 'K', 'e2', 'A', 'e1', 'Q'], actorOf(2));
    const doc = new Document<Doc>('adv-doc');
    doc.setActor(actorOf(1));
    deliver(doc, queued(peer));

    const ids: Record<string, string> = {};
    update(doc, (arr) => {
      for (const [i, name] of ['P', 'K', 'e2', 'A', 'e1', 'Q'].entries()) {
        ids[name] = idAt(arr, i).toIDString();
      }
      arr.delete!(e1First ? 4 : 2);
    });
    update(doc, (arr) => arr.delete!(e1First ? 2 : 3));
    update(peer, (arr) => arr.delete!(1));
    update(peer, (arr) => arr.delete!(2));
    deliver(doc, queued(peer).slice(1));
    expect(json(doc)).toBe('["P","Q"]');
    return [doc, ids];
  }

  // Once sent, every slot of K..e1 is one a peer may collect, so both anchors
  // resolve to P. The one anchored on K must still land in front of the other.
  it('undos anchored on one dead run keep the order', () => {
    for (const e1First of [false, true]) {
      for (const sent of [false, true]) {
        const [doc] = deadRun(e1First);
        if (sent) {
          doc.createChangePack();
        }
        doc.history.undo();
        doc.history.undo();
        expect(json(doc), `sent=${sent} e1First=${e1First}`).toBe(
          '["P","e2","e1","Q"]',
        );
      }
    }
  });

  // Nothing is collected here: a replay drops the records its own anchors no
  // longer need, and clearing the stacks drops the rest.
  it('forwarding records do not outlive the anchors that name them', () => {
    const [doc, ids] = deadRun(false);
    doc.createChangePack();
    const forward = forwardOf(doc);

    doc.history.undo();
    expect(json(doc)).toBe('["P","e1","Q"]');
    expect([...forward.keys()]).toEqual([ids.K]);
    doc.clearHistory();
    expect(forward.size).toBe(0);
  });

  // Replicas record different moves as the removal of a slot left dead by
  // moves: the one that beat it on arrival there. A replica that applied m4
  // before m5 may purge the slot once m5 is covered, while this one applied m4
  // last, as a loser, and recorded m6.
  it('a slot is covered once any newer move of its element is', () => {
    const ticket = (lamport: number, delimiter: number, actor: number) =>
      TimeTicket.of(BigInt(lamport), delimiter, actorOf(actor));
    const [tA, tB, tC] = [1, 2, 3].map((i) => ticket(1, i, 1));
    const [m4, m5, m6] = [ticket(4, 1, 2), ticket(5, 1, 3), ticket(6, 1, 4)];

    const list = RGATreeList.create();
    for (const createdAt of [tA, tB, tC]) {
      list.insert(Primitive.of(createdAt.toIDString(), createdAt));
    }
    list.moveAfter(tC, tA, m5);
    list.moveAfter(InitialTimeTicket, tA, m6);
    list.moveAfter(tB, tA, m4); // loses to m6 on arrival

    const slot = [...list].find((n) => n.getPositionCreatedAt().equals(m4))!;
    expect(slot.getElement()).toBeUndefined();
    expect(slot.getRemovedAt()!.equals(m6)).toBe(true);

    const ctx = new HistoryContext(new Map(), (at) => at.equals(m5));
    expect(ctx.covered(slot.getRemovedAt()!)).toBe(false);
    expect(ctx.slotCovered(slot)).toBe(true);
    const resolved = list.resolveHistoryAnchor(m4, ctx, false)!;
    expect(resolved.toIDString()).toBe(tB.toIDString());
  });

  // The element can be collected before the slots it left. A copy of the list
  // must judge those slots as the original does, and so must a copy of the copy.
  it('a copy judges the slots of a collected element as the original', () => {
    const ticket = (lamport: number, delimiter: number, actor: number) =>
      TimeTicket.of(BigInt(lamport), delimiter, actorOf(actor));
    const [tA, tB] = [1, 2].map((i) => ticket(1, i, 1));
    const [m4, m5, m6] = [ticket(4, 1, 2), ticket(5, 1, 3), ticket(6, 1, 4)];

    const original = CRDTArray.create(InitialTimeTicket);
    const list = original.getElements();
    for (const createdAt of [tA, tB]) {
      list.insert(Primitive.of(createdAt.toIDString(), createdAt));
    }
    for (const move of [m5, m6, m4]) {
      list.moveAfter(tB, tA, move);
    }
    list.purge(list.delete(tA, ticket(2, 1, 5)));

    const copied = original.deepcopy();
    for (const covered of [m5, m6]) {
      const resolve = (arr: CRDTArray) =>
        arr
          .resolveHistoryAnchor(
            m4,
            new HistoryContext(new Map(), (at) => at.equals(covered)),
            false,
          )!
          .toIDString();
      const want = resolve(original);
      expect(want).not.toBe(m4.toIDString());
      expect(resolve(copied)).toBe(want);
      expect(resolve(copied.deepcopy())).toBe(want);
    }
  });

  // Which slots a peer may have collected depends on the element each dead
  // slot belongs to, which a snapshot does not carry. A replica loaded from
  // one, and a deep copy, must resolve every slot as the original does under
  // every vector it may have sent.
  it('a snapshot and a deep copy resolve anchors as the original', () => {
    for (const gc of [false, true]) {
      const [srv, a, b, c] = trio(abc());
      update(a, (arr) => arr.moveAfterByIndex!(2, 0));
      update(a, (arr) => arr.moveAfterByIndex!(0, 2));
      sync(srv, gc, a, b, c, a, b, c);
      const minVV = srv.minVV();

      // Three concurrent moves of one element. c runs the newest first, so it
      // records that one as the removal of both others.
      update(a, (arr) => arr.moveAfterByIndex!(2, 1));
      update(b, (arr) => arr.moveAfterByIndex!(0, 1));
      update(c, (arr) => arr.moveAfterByIndex!(2, 1));
      sync(srv, gc, a, b, c);

      const original = crdtArr(c.doc);
      const loaded = converter
        .bytesToObject(converter.objectToBytes(c.doc.getRootObject()))
        .get('arr') as unknown as CRDTArray;
      const copied = original.deepcopy();

      const full = c.doc.getVersionVector();
      let vectors: Array<VersionVector> = [full.deepcopy()];
      for (const { id } of [a, b, c]) {
        vectors = vectors.flatMap((vector) => {
          const next: Array<VersionVector> = [];
          for (let l = minVV.get(id) ?? 0n; l <= full.get(id)!; l++) {
            const v = vector.deepcopy();
            v.set(id, l);
            next.push(v);
          }
          return next;
        });
      }

      let rewrites = 0;
      for (const slot of original.getAllRGANodes()) {
        const prev = slot.getPositionCreatedAt();
        for (const vector of vectors) {
          const resolve = (arr: CRDTArray) =>
            arr
              .resolveHistoryAnchor(
                prev,
                new HistoryContext(new Map(), (at) => vector.afterOrEqual(at)),
                false,
              )!
              .toIDString();
          const want = resolve(original);
          rewrites += want === prev.toIDString() ? 0 : 1;
          expect(resolve(loaded), `snapshot ${prev.toIDString()}`).toBe(want);
          expect(resolve(copied), `copy ${prev.toIDString()}`).toBe(want);
        }
      }
      expect(rewrites).toBeGreaterThan(0);
    }
  });

  // Undoing the removal of an inner array restores a copy whose members share
  // the identities of the original's. Another replica's undo of an insert into
  // the original must not be sent: it names the removed original, which a peer
  // may have collected.
  it('an undo skips a member of a removed array', () => {
    const [srv, a, b, c] = trio([['x'], 'k']);
    update(a, (arr) => arr[0].push('z'));
    sync(srv, true, a, b, c);
    update(b, (arr) => arr.delete!(0));
    sync(srv, true, b);
    b.doc.history.undo();
    update(b, (arr) => arr.moveAfterByIndex!(1, 0));
    // a and c pull all of it. a reports them without having collected yet; c
    // has.
    sync(srv, true, b, a, c, b, a, c);
    expect(c.doc.getGarbageLen()).toBe(0);
    expect(a.doc.getGarbageLen()).toBeGreaterThan(0);

    a.doc.history.undo();
    expect(opsOf(queued(a.doc))).toHaveLength(0);
    sync(srv, true, a, b, c, a, b, c);
    for (const x of [a, b, c]) {
      expect(json(x)).toBe('["k",["x","z"]]');
    }
  });

  // Only what ran is sent. One undo can hold an operation that is skipped, as
  // above, next to one that runs.
  it('an undo sends only the operations that ran', () => {
    const [srv, a, b, c] = trio([['x'], 'k']);
    update(a, (arr) => {
      arr[0].push('z');
      arr.push('m');
    });
    sync(srv, true, a, b, c);
    update(b, (arr) => arr.delete!(0));
    sync(srv, true, b, a, c, b, a, c);
    expect(c.doc.getGarbageLen()).toBe(0);
    expect(a.doc.getGarbageLen()).toBeGreaterThan(0);

    a.doc.history.undo();
    expect(opsOf(queued(a.doc))).toHaveLength(1);
    sync(srv, true, a, b, c, a, b, c);
    for (const x of [a, b, c]) {
      expect(json(x)).toBe('["k"]');
    }
  });

  // The undo of a set is declined once a peer removed the value, and its
  // reverse waits on the redo stack under a ticket no element got. The next
  // undo must not issue that ticket again: the last redo would then replace
  // the element that got it.
  it('a declined undo reserves the ticket its reverse names', () => {
    const [srv, a, b, c] = trio(['A', 'B']);
    update(a, (arr) => (arr[0] = 'a'));
    update(a, (arr) => (arr[1] = 'b'));
    sync(srv, false, a, b);
    update(b, (arr) => arr.delete!(1));
    sync(srv, false, b, a, a);
    expect(json(a)).toBe('["a"]');

    // Only the lamport moves. No change is queued, not even an empty one, and
    // `clientSeq` has no gap.
    const before = a.doc.getChangeID();
    a.doc.history.undo();
    const after = a.doc.getChangeID();
    expect(a.doc.getPendingChangeStructs()).toHaveLength(0);
    expect(after.getLamport()).toBe(before.getLamport() + 1n);
    expect(after.getClientSeq()).toBe(before.getClientSeq());

    a.doc.history.undo();
    expect(json(a)).toBe('["A"]');
    expect(queued(a.doc)[0].getID().getClientSeq()).toBe(
      before.getClientSeq() + 1,
    );
    a.doc.history.redo();
    a.doc.history.redo();
    expect(json(a)).toBe('["a"]');
    sync(srv, true, a, b, c, a, b, c);
    for (const x of [b, c]) {
      expect(json(x)).toBe('["a"]');
    }
  });

  // A stacked undo is anchored on the value an undo of a set is about to
  // replace. The peer removed that value, so the set does not run, and the
  // anchor has to stay on it instead of following a value nobody inserted.
  it('an undo that did not run leaves the stacked anchors alone', () => {
    for (const gc of [false, true]) {
      const [srv, a, b, c] = trio(['x', 'b', 'd', 'e']);
      update(a, (arr) => arr.delete!(2));
      update(a, (arr) => (arr[1] = 'c'));
      sync(srv, gc, a, b, c);
      update(b, (arr) => arr.delete!(1));
      sync(srv, gc, b, a, c, b, a, c, b, a, c);
      expect(json(a)).toBe('["x","e"]');
      // With the value collected the set is skipped, otherwise declined.
      expect(a.doc.getGarbageLen() === 0).toBe(gc);

      a.doc.history.undo();
      expect(json(a)).toBe('["x","e"]');
      a.doc.history.undo();
      sync(srv, true, a, b, c, a, b, c);
      for (const x of [a, b, c]) {
        expect(json(x), `gc=${gc}`).toBe('["x","d","e"]');
      }
    }
  });

  // The same for an undo that inserts: it is declined while a peer has the
  // array removed, and the peer then takes the removal back.
  it('a declined insert leaves the stacked anchors alone', () => {
    const [srv, a, b, c] = trio(['x', 'c', 'd', 'e']);
    update(a, (arr) => arr.delete!(2));
    update(a, (arr) => arr.delete!(1));
    sync(srv, false, a, b, c);
    edit(b.doc, (r: any) => delete r.arr);
    sync(srv, false, b, a, a);
    a.doc.history.undo();
    expect(a.doc.getPendingChangeStructs()).toHaveLength(0);

    b.doc.history.undo();
    sync(srv, false, b, a);
    expect(json(a)).toBe('["x","e"]');
    a.doc.history.undo();
    sync(srv, false, a, b, c, a, b, c);
    for (const x of [a, b, c]) {
      expect(json(x)).toBe('["x","d","e"]');
    }
  });

  // A set an undo replays may replace an element a peer removed concurrently,
  // and its redo restores that element. The wire does not carry the removal,
  // so the copy must not bring it back on this replica alone.
  it('a redo restores a removed value alive', () => {
    const [srv, a, b, c] = trio(abc());
    update(a, (arr) => (arr[1] = 'x'));
    sync(srv, false, a, b, c);
    update(b, (arr) => arr.delete!(1));
    sync(srv, false, b, a);
    expect(json(a)).toBe('["a","c"]');

    a.doc.history.undo();
    a.doc.history.redo();
    sync(srv, false, a, b, c, a, b, c);
    expect(json(c)).toBe('["a","x","c"]');
    expectSameState(a.doc, c.doc);
    expectSameState(b.doc, c.doc);
  });
});

describe('replays of an undo that resolved its anchor', () => {
  // undone returns a document that has sent a set and three moves and then
  // undone them all. The undone moves stop naming a dead slot, and the undone
  // set is on a moved element, so it is sent as Add and Remove.
  function undone(doc = new Document<Doc>('adv-doc')): Document<Doc> {
    edit(doc, (r) => (r.arr = abc() as unknown as JSONArray<any>));
    doc.clearHistory();
    update(doc, (arr) => (arr[0] = 7));
    update(doc, (arr) => arr.moveLast!(idAt(arr, 1)));
    update(doc, (arr) => arr.moveLast!(idAt(arr, 1)));
    update(doc, (arr) => arr.moveLast!(idAt(arr, 0)));
    doc.createChangePack();
    for (let i = 0; i < 4; i++) {
      doc.history.undo();
    }
    return doc;
  }

  // A snapshot replaces the root and replays the queue on it. The replay runs
  // under OpSource.UndoRedo too, but must repeat what was issued.
  it('the offline queue repeats it on a snapshot', () => {
    const [srv, a, b, c] = trio(['P', 'K', 'e2', 'A', 'e1', 'Q']);
    update(a, (arr) => arr.delete!(2));
    update(a, (arr) => arr.delete!(3));
    sync(srv, false, a, b, c);
    update(b, (arr) => arr.delete!(1));
    update(b, (arr) => arr.delete!(1));
    sync(srv, false, b, c, a, b, c, a);
    expect(json(a)).toBe('["P","Q"]');

    // a goes offline with both undos queued, and b keeps editing.
    a.doc.history.undo();
    a.doc.history.undo();
    expect(json(a)).toBe('["P","e2","e1","Q"]');
    const before = structs(a.doc);
    update(b, (arr) => arr.push('R'));
    sync(srv, false, b, c);

    // The server answers with a snapshot of its log, which has collected the
    // slots the undos used to name.
    const server = new Document<Doc>('adv-doc');
    deliver(server, srv.log);
    server.garbageCollect(srv.minVV());
    expect(server.getGarbageLen()).toBe(0);
    a.doc.applySnapshot(
      BigInt(srv.log.length),
      server.getVersionVector(),
      converter.snapshotToBytes(server.getRootObject(), new Map()),
    );
    a.cursor = srv.log.length;
    expect(json(a)).toBe('["P","e2","e1","Q","R"]');
    expect(structs(a.doc)).toBe(before);

    sync(srv, true, a, b, c, a, b, c);
    expect(json(b)).toBe(json(a));
    expect(json(c)).toBe(json(a));
  });

  // The set an undo replays removes its target even when a peer has removed the
  // array around it. Replayed as Add and Remove, it has to do so again.
  it('a snapshot repeats a set below an array a peer removed', () => {
    const [srv, a, b] = trio([['x', 'y'], 'k']);
    update(a, (arr) => (arr[0][0] = 'z'));
    sync(srv, false, a, b);
    update(b, (arr) => arr[0].moveLast(idAt(arr[0], 0)));
    update(b, (arr) => arr.delete!(0));
    sync(srv, false, b, a);
    a.doc.history.undo();
    expect(opsOf(queued(a.doc)).map((op) => op.constructor.name)).toEqual([
      'AddOperation',
      'RemoveOperation',
    ]);

    const inner = (doc: Document<Doc>) =>
      slots(
        crdtArr(doc)
          .getAllRGANodes()
          .map((node) => node.getElement())
          .find((elem) => elem instanceof CRDTArray) as CRDTArray,
      );
    const [before, size] = [inner(a.doc), a.doc.getDocSize()];
    const server = new Document<Doc>('adv-doc');
    deliver(server, srv.log);
    a.doc.applySnapshot(
      BigInt(srv.log.length),
      server.getVersionVector(),
      converter.snapshotToBytes(server.getRootObject(), new Map()),
    );
    a.cursor = srv.log.length;
    expect(inner(a.doc)).toEqual(before);
    expect(a.doc.getDocSize()).toEqual(size);
    sync(srv, false, a, b);
    expect(inner(b.doc)).toEqual(before);
  });

  // The undo of an insert removes the value. A peer removed it too, and the
  // snapshot carries that removal: the queued one is later and wins everywhere.
  it('a snapshot repeats a removal a peer made as well', () => {
    const [srv, a, b] = trio(['x']);
    update(a, (arr) => arr.push('v'));
    sync(srv, false, a, b);
    a.doc.clearHistory();
    update(a, (arr) => arr.push('w'));
    sync(srv, false, a, b);
    for (let i = 0; i < 3; i++) {
      update(a, (arr) => arr.push(i));
    }
    for (let i = 0; i < 4; i++) {
      a.doc.history.undo();
    }
    update(b, (arr) => arr.delete!(2));
    sync(srv, false, b);

    const server = new Document<Doc>('adv-doc');
    deliver(server, srv.log);
    a.doc.applySnapshot(
      BigInt(srv.log.length),
      server.getVersionVector(),
      converter.snapshotToBytes(server.getRootObject(), new Map()),
    );
    a.cursor = srv.log.length;
    sync(srv, false, a, b);
    expect(slots(crdtArr(a.doc))).toEqual(slots(crdtArr(b.doc)));
  });

  it('a pre-attach re-issue rebuilds the same array', () => {
    const doc = undone();
    expect(json(doc)).toBe('["a","b","c"]');
    const ops = opsOf(queued(doc)).map((op) => op.constructor.name);
    expect(doc.setActor(actorOf(1), { reissue: ReissueToken })).toBe(true);
    expect(json(doc)).toBe('["a","b","c"]');
    expect(opsOf(queued(doc)).map((op) => op.constructor.name)).toEqual(ops);

    const peer = new Document<Doc>('adv-doc');
    peer.setActor(actorOf(2));
    deliver(peer, queued(doc));
    expectSameState(peer, doc);
  });

  it('a persisted document resumes with what it queued', () => {
    const doc = new Document<Doc>('adv-doc');
    doc.setActor(actorOf(1));
    undone(doc);
    expect(json(doc)).toBe('["a","b","c"]');
    const restored = Document.fromBytes<Doc>('adv-doc', doc.toBytes());
    expect(structs(restored)).toBe(structs(doc));
    expectSameState(restored, doc);

    // The log alone replays to the same array.
    const replayed = new Document<Doc>('adv-doc');
    replayed.restoreAppendedChanges(doc.getPendingChangeStructs(), 0);
    expectSameState(replayed, doc);

    // Both keep editing as the original does.
    for (const x of [doc, restored, replayed]) {
      update(x, (arr) => arr.moveFront!(idAt(arr, 2)));
    }
    expectSameState(restored, doc);
    expectSameState(replayed, doc);
    const peer = new Document<Doc>('adv-doc');
    peer.setActor(actorOf(2));
    deliver(peer, queued(restored));
    expectSameState(peer, restored);
  });

  it('devtools records what was sent', () => {
    const doc = new Document<Doc>('adv-doc', { enableDevtools: true });
    doc.setActor(actorOf(1));
    const events: Array<any> = [];
    doc.subscribe('all', (batch) => {
      events.push(...batch.filter((event: any) => event.rawChange));
    });
    undone(doc);
    expect(JSON.stringify(events.map((event) => event.rawChange))).toBe(
      structs(doc),
    );

    // A panel replays the recording. It collects here, so an undo that names
    // a dead slot could not run on it.
    const panel = new Document<Doc>('adv-doc');
    for (const event of events) {
      panel.applyDocEventsForReplay([event]);
      panel.garbageCollect(panel.getVersionVector());
    }
    expect(json(panel)).toBe(json(doc));
  });
});
