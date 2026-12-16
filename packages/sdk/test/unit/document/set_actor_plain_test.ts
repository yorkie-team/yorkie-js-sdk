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

// A client that was given its own key attaches with a plain `setActor`: the
// queued changes get the client's actor, but the elements they created keep
// the initial one. These tests pin that everything else the document recorded
// about its arrays follows, so it names what its peers see: the slots queued
// moves made, and what queued operations removed. An operation that ran
// under a real actor keeps its ticket.

import { describe, it, expect, vi } from 'vitest';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { DocStatus, Document } from '@yorkie-js/sdk/src/document/document';
import { CRDTArray } from '@yorkie-js/sdk/src/document/crdt/array';
import { JSONArray } from '@yorkie-js/sdk/src/document/json/array';
import { InitialActorID } from '@yorkie-js/sdk/src/document/time/actor_id';
import { AdvServer, newAdvClients } from '@yorkie-js/sdk/test/helper/adv_sync';
import {
  Client,
  Doc,
  actorOf,
  crdtArr,
  deliver,
  edit,
  expectSameState,
  idAt,
  json,
  opsOf,
  queued,
  slots,
  sync,
  update,
} from '@yorkie-js/sdk/test/helper/array_state';

const moveLastToFront = (arr: JSONArray<any>) =>
  arr.moveFront!(idAt(arr, arr.length - 1));

function newDoc(values: Array<unknown>): Document<Doc> {
  const doc = new Document<Doc>('adv-doc');
  edit(doc, (r) => (r.arr = values as unknown as JSONArray<any>));
  doc.clearHistory();
  return doc;
}

// peerOf returns a document that received what doc would push.
function peerOf(doc: Document<Doc>): Document<Doc> {
  const peer = new Document<Doc>('adv-doc');
  peer.setActor(actorOf(2));
  deliver(peer, queued(doc));
  return peer;
}

describe('setActor without a re-issue', () => {
  const cases: Array<[string, (doc: Document<Doc>) => void, string]> = [
    ['move', (doc) => update(doc, moveLastToFront), '[3,1,2]'],
    [
      'move, then set',
      (doc) => {
        update(doc, moveLastToFront);
        update(doc, (arr) => (arr[0] = 9));
      },
      '[9,1,2]',
    ],
    [
      'move and set in one change',
      (doc) =>
        update(doc, (arr) => {
          moveLastToFront(arr);
          arr[0] = 9;
        }),
      '[1,2,9]',
    ],
    [
      'move, set, undo',
      (doc) => {
        update(doc, moveLastToFront);
        update(doc, (arr) => (arr[0] = 9));
        doc.history.undo();
      },
      '[3,1,2]',
    ],
    [
      'move, set, undo, undo, redo, redo',
      (doc) => {
        update(doc, moveLastToFront);
        update(doc, (arr) => (arr[0] = 9));
        doc.history.undo();
        doc.history.undo();
        doc.history.redo();
        doc.history.redo();
      },
      '[9,1,2]',
    ],
    [
      'move, then insertAfter the moved element',
      (doc) => {
        update(doc, moveLastToFront);
        update(doc, (arr) => arr.insertAfter!(idAt(arr, 0), 9));
      },
      '[3,9,1,2]',
    ],
    [
      'move behind a moved element, twice',
      (doc) => {
        update(doc, moveLastToFront);
        update(doc, (arr) => arr.moveAfterByIndex!(0, 2));
        update(doc, (arr) => arr.moveAfterByIndex!(1, 0));
      },
      '[2,3,1]',
    ],
    [
      'delete, then move over the removed element',
      (doc) => {
        update(doc, (arr) => arr.delete!(1));
        update(doc, moveLastToFront);
      },
      '[3,1]',
    ],
    // The undo sends a copy of the inner array with the slots it has, and the
    // last insert anchors on one of them.
    [
      'restore an array moves ran in, then insert into it',
      (doc) => {
        update(doc, (arr) => arr.push([4, 5]));
        update(doc, (arr) => moveLastToFront(arr[3]));
        update(doc, (arr) => arr.delete!(3));
        doc.history.undo();
        update(doc, (arr) => arr[3].insertAfter(idAt(arr[3], 0), 6));
      },
      '[1,2,3,[5,6,4]]',
    ],
  ];
  for (const [name, run, want] of cases) {
    it(`peers build the same array: ${name}`, () => {
      // twin runs the same edits and keeps its actor.
      const [doc, twin] = [newDoc([1, 2, 3]), newDoc([1, 2, 3])];
      const both = (step: (d: Document<Doc>) => void) => {
        step(doc);
        step(twin);
        expect(json(doc)).toBe(json(twin));
        expectSameState(peerOf(doc), doc);
      };
      run(doc);
      run(twin);
      expect(json(doc)).toBe(want);
      both((d) => d === doc && d.setActor(actorOf(1)));

      // So do they for what is edited and undone afterwards.
      both((d) => update(d, (arr) => arr.insertAfter!(idAt(arr, 0), 8)));
      both((d) => update(d, moveLastToFront));
      both((d) => update(d, (arr) => (arr[1] = 7)));
      while (twin.history.canUndo()) {
        both((d) => d.history.undo());
      }
      while (twin.history.canRedo()) {
        both((d) => d.history.redo());
      }
      expect(doc.history.canUndo()).toBe(true);
      expect(doc.history.canRedo()).toBe(false);
    });
  }

  it('keeps the identity of every element', () => {
    const doc = newDoc([1, 2, 3]);
    update(doc, moveLastToFront);
    const ids = () =>
      [0, 1, 2].map((i) => idAt((doc.getRoot() as Doc).arr, i).toIDString());
    const before = ids();
    doc.setActor(actorOf(1));
    expect(ids()).toEqual(before);
  });

  it('restamps the records a collection left for the undo stack', () => {
    const doc = newDoc(['y', 'x', 'a', 'b']);
    update(doc, (arr) => arr.moveLast!(idAt(arr, 0)));
    update(doc, (arr) => arr.moveAfterByIndex!(0, 1));
    update(doc, (arr) => arr.moveAfterByIndex!(1, 2));
    doc.clearHistory();
    // The undo of the removal anchors on the slot a move made for a, which is
    // purged. The record names what stands behind it: the slot of y, which a
    // move made as well.
    update(doc, (arr) => arr.delete!(2));
    update(doc, (arr) => arr.moveFront!(idAt(arr, 1)));
    expect(doc.garbageCollect(doc.getVersionVector())).toBeGreaterThan(0);
    expect(doc.getGarbageLen()).toBe(0);

    doc.setActor(actorOf(1));
    for (const want of ['["x","a","y"]', '["x","a","b","y"]']) {
      doc.history.undo();
      expect(json(doc)).toBe(want);
      expect(json(peerOf(doc))).toBe(want);
    }
  });

  it('an undo names the slots of the moves by their new tickets', () => {
    const doc = newDoc([1, 2, 3]);
    update(doc, moveLastToFront);
    // Restoring 1 and moving 2 back both anchor on a slot a move made.
    update(doc, (arr) => arr.delete!(1));
    update(doc, (arr) => arr.moveFront!(idAt(arr, 1)));
    update(doc, (arr) => arr.delete!(1));
    const named = (stack: Array<any>) =>
      stack.flat().filter((op) => op.getPrevCreatedAt?.());
    expect(named(doc.getUndoStackForTest()).length).toBeGreaterThan(0);
    doc.setActor(actorOf(1));
    for (const want of ['[2,3]', '[3,2]', '[3,1,2]', '[1,2,3]']) {
      doc.history.undo();
      expect(json(doc)).toBe(want);
      expectSameState(peerOf(doc), doc);
    }
  });

  // Both documents give their container one createdAt, so each keeps the one
  // its own tickets decide for. Restamping the Set would let the container that
  // lost the key answer for that createdAt, and take the edits of the other.
  for (const kind of ['object', 'array'] as const) {
    it(`two documents that created the same ${kind} see their own edits`, () => {
      const srv = new AdvServer();
      const cs = [1, 2].map((n) => {
        const doc = new Document<any>('adv-doc');
        doc.update((r) => (r.o = kind === 'object' ? { x: n } : [n]));
        doc.setActor(actorOf(n));
        return { doc, id: actorOf(n), cursor: 0 };
      });
      for (const c of [...cs, ...cs]) {
        srv.sync(c, true);
      }
      for (const { doc } of cs) {
        doc.update((r) => {
          if (kind === 'object') {
            r.o.late = 'late';
          } else {
            r.o.push('late');
          }
        });
        expect(doc.toJSON()).toContain('late');
      }
    });
  }

  it('leaves the members of an object under the ticket they were set with', () => {
    const doc = newDoc([1]);
    edit(doc, (r: any) => {
      r.a = 1;
      r.b = { c: 1 };
    });
    edit(doc, (r: any) => {
      r.a = 2;
      delete r.b;
    });
    const bytes = () =>
      converter.bytesToHex(converter.objectToBytes(doc.getRootObject()));
    const before = bytes();
    doc.setActor(actorOf(1));
    expect(bytes()).toBe(before);
    expect(
      opsOf(queued(doc)).every(
        (op) => op.getExecutedAt().getActorID() === actorOf(1),
      ),
    ).toBe(true);
  });

  it('a move before the attach and a set after it', () => {
    const srv = new AdvServer();
    const doc = newDoc([1, 2, 3]);
    update(doc, moveLastToFront);
    doc.setActor(actorOf(1));
    const a: Client = { doc, id: actorOf(1), cursor: 0 };
    const b: Client = { ...newAdvClients<Doc>(2)[1] };
    sync(srv, true, a, b, a, b);
    update(a, (arr) => (arr[0] = 9));
    sync(srv, true, a, b, a, b, a, b);
    expect(json(b)).toBe('[9,1,2]');
    expectSameState(b.doc, a.doc);
  });

  // Every replica has to collect a queued removal under one ticket. Were it
  // kept under the old actor here, this replica would collect it while a peer
  // that has not reported the new one still names it.
  it('a queued removal is collected when its peers can collect it', () => {
    const doc = newDoc(['a', 'b', 'c']);
    update(doc, (arr) => arr.delete!(1));
    doc.setActor(actorOf(1));
    const peer = peerOf(doc);
    expect(doc.getGarbageLen()).toBe(1);

    // The vector of the queue names the old actor only.
    const vector = doc.getVersionVector().deepcopy();
    for (const d of [doc, peer]) {
      expect(d.garbageCollect(vector)).toBe(0);
    }
    vector.set(actorOf(1), doc.getChangeID().getLamport());
    for (const d of [doc, peer]) {
      expect(d.garbageCollect(vector)).toBe(1);
    }
  });

  // b names the slot of the move by the ticket it received, so a has to know
  // the slot by the ticket it sent.
  it('a peer sets an element moved before the attach', () => {
    const srv = new AdvServer();
    const doc = newDoc([1, 2, 3]);
    update(doc, moveLastToFront);
    doc.setActor(actorOf(1));
    const a: Client = { doc, id: actorOf(1), cursor: 0 };
    const b: Client = newAdvClients<Doc>(2)[1];
    sync(srv, false, a, b);
    update(b, (arr) => (arr[0] = 9));
    sync(srv, false, b, a);
    expect(json(a)).toBe('[9,1,2]');
    expectSameState(a.doc, b.doc);
  });

  // Another client that had no actor either created an element whose ticket
  // equals the one of a move queued here. The slot of that element is not the
  // one the move made.
  describe('a received element carries the ticket of a queued move', () => {
    type Two = { arr: JSONArray<any>; other: JSONArray<any> };

    // collide returns a document with a queued move and a received element of
    // one ticket, in the array of the given name.
    function collide(name: keyof Two): [Document<Doc>, Document<any>] {
      const base = new Document<any>('adv-doc');
      base.update((r) => {
        r.arr = [1, 2, 3];
        r.other = [4];
      });
      const doc = new Document<Doc>('adv-doc');
      const foreign = new Document<any>('adv-doc');
      for (const d of [doc, foreign]) {
        deliver(d as Document<Doc>, queued(base as any));
        d.clearHistory();
      }
      // The second operation names the slot of the first, and the third kills
      // it.
      update(doc, moveLastToFront);
      update(doc, (arr) => arr.insertAfter!(idAt(arr, 0), 5));
      update(doc, (arr) => arr.moveAfterByIndex!(2, 0));
      const moved = opsOf(queued(doc))[0].getExecutedAt();
      foreign.update((r) => r[name].push('f'));
      foreign.setActor(actorOf(5));
      deliver(doc, queued(foreign));
      const list = (doc.getRoot() as unknown as Two)[name];
      const i = list.length - 1;
      expect(list.getElementByIndex!(i)!.getID!().equals(moved)).toBe(true);
      return [doc, foreign];
    }

    // check compares doc with a peer that received both queues.
    function check(doc: Document<Doc>, foreign: Document<any>): void {
      const peer = new Document<any>('adv-doc');
      const base = new Document<any>('adv-doc');
      base.update((r) => {
        r.arr = [1, 2, 3];
        r.other = [4];
      });
      deliver(peer, queued(base as any));
      deliver(peer, queued(foreign));
      deliver(peer, queued(doc));
      expect(peer.toSortedJSON()).toBe(doc.toSortedJSON());
      expect(peer.getGarbageLen()).toBe(doc.getGarbageLen());
      expect(peer.getDocSize()).toEqual(doc.getDocSize());
    }

    for (const name of ['other', 'arr'] as const) {
      it(`keeps the slot of the element in ${name}`, () => {
        const [doc, foreign] = collide(name);
        // Queued while the document still has no actor. It names the slot of
        // the received element, not the one of the move.
        if (name === 'other') {
          edit(doc, (r) => {
            const list = (r as unknown as Two).other;
            list.insertAfter!(idAt(list, 1), 'g');
          });
        }
        doc.setActor(actorOf(1));
        check(doc, foreign);

        expect(json(doc)).toBe(name === 'arr' ? '[5,1,3,2,"f"]' : '[5,1,3,2]');

        // Both slots are still found by what they are named with.
        edit(doc, (r) => {
          const list = (r as unknown as Two)[name];
          list.insertAfter!(idAt(list, list.length - 1), 'h');
          list.moveAfter!(idAt(list, list.length - 2), idAt(list, 0));
          list.moveFront!(idAt(list, list.length - 3));
        });
        update(doc, (arr) => arr.insertAfter!(idAt(arr, 1), 8));
        check(doc, foreign);
      });
    }
  });

  // The operations are sent under the actor of each client. Two values whose
  // tickets are equal down to the delimiter still share one identity, which
  // only a re-issue can part.
  it('two documents that set the same key converge', () => {
    const srv = new AdvServer();
    const cs = [1, 2].map((n) => {
      const doc = new Document<any>('adv-doc');
      for (let i = 0; i < n; i++) {
        doc.update((r) => (r.k = `${n}${i}`));
      }
      doc.setActor(actorOf(n));
      return { doc, id: actorOf(n), cursor: 0 };
    });
    for (const c of [...cs, ...cs]) {
      srv.sync(c, true);
    }
    expect(cs[0].doc.toJSON()).toBe('{"k":"21"}');
    expect(cs[1].doc.toJSON()).toBe('{"k":"21"}');
  });

  // reattach detaches c, has it edit offline, and attaches it as another
  // actor.
  function reattach(
    srv: AdvServer,
    c: Client,
    id: string,
    offline: (c: Client) => void,
  ): void {
    sync(srv, true, c);
    srv.detach(c);
    c.doc.applyStatus(DocStatus.Detached);
    offline(c);
    c.id = id;
    c.doc.setActor(id);
    c.doc.applyStatus(DocStatus.Attached);
    sync(srv, true, c);
  }

  it('a synced document attached again under another actor', () => {
    const srv = new AdvServer();
    const [a, b, c] = newAdvClients<Doc>(3);
    edit(a.doc, (r) => (r.arr = [1, 2, 3] as unknown as JSONArray<any>));
    sync(srv, true, a, b, c, a, b, c);
    update(c, moveLastToFront);
    reattach(srv, c, actorOf(7), () => {
      update(c, (arr) => arr.moveAfterByIndex!(2, 1));
      update(c, (arr) => (arr[2] = 9));
      update(c, (arr) => arr.insertAfter!(idAt(arr, 2), 8));
      c.doc.history.undo();
      c.doc.history.undo();
    });
    expect(json(c)).toBe('[3,2,1]');
    sync(srv, true, a, b, c, a, b, c, a, b, c);
    for (const x of [a, b]) {
      expectSameState(x.doc, c.doc);
    }
  });

  // edits queues operations that name the slots of each other.
  function edits(doc: Document<Doc>): void {
    update(doc, moveLastToFront);
    update(doc, (arr) => arr.insertAfter!(idAt(arr, 0), 8));
    update(doc, (arr) => arr.moveAfterByIndex!(1, 3));
    update(doc, (arr) => (arr[0] = 9));
    update(doc, (arr) => arr.insertAfter!(idAt(arr, 2), 7));
    doc.history.undo();
    doc.history.undo();
    doc.history.redo();
  }

  it('a queue made under one actor is sent under another', () => {
    for (const detached of [false, true]) {
      const srv = new AdvServer();
      const [a, b, c] = newAdvClients<Doc>(3);
      edit(a.doc, (r) => (r.arr = [1, 2, 3] as unknown as JSONArray<any>));
      sync(srv, true, a, b, c, a, b, c);
      edits(c.doc);
      const before = opsOf(queued(c.doc)).map((op) =>
        op.getExecutedAt().toIDString(),
      );
      // A detach takes the actor away first, which must not lose the tickets.
      if (detached) {
        c.doc.applyStatus(DocStatus.Detached);
      }
      srv.detach(c);
      c.id = actorOf(7);
      c.doc.setActor(c.id);
      const changes = queued(c.doc);
      expect(
        changes.every((ch) => ch.getID().getActorID() === actorOf(7)),
      ).toBe(true);
      expect(
        opsOf(changes).map((op) => op.getExecutedAt().toIDString()),
      ).toEqual(before);

      update(c, (arr) => arr.insertAfter!(idAt(arr, 0), 6));
      c.doc.history.undo();
      sync(srv, true, a, b, c, a, b, c);
      expect(json(c)).toBe('[9,8,2,1]');
      for (const x of [a, b]) {
        expectSameState(x.doc, c.doc);
      }
    }
  });

  // Both moves carry one lamport, so the actors decide which of them wins.
  it('an offline move wins or loses as it does on the peers', () => {
    const srv = new AdvServer();
    const [a, b, c] = newAdvClients<Doc>(3);
    edit(a.doc, (r) => (r.arr = [1, 2, 3] as unknown as JSONArray<any>));
    sync(srv, true, a, b, c, a, b, c);
    reattach(srv, c, actorOf(7), () => {
      update(c, (arr) => arr.moveFront!(idAt(arr, 1)));
      update(b, (arr) => arr.moveLast!(idAt(arr, 1)));
      expect(c.doc.getChangeID().getLamport()).toBe(
        b.doc.getChangeID().getLamport(),
      );
      sync(srv, true, b);
    });
    sync(srv, true, a, b, c, a, b, c);
    for (const x of [a, b, c]) {
      expect(json(x)).toBe('[2,1,3]');
    }
  });

  // A detach removes the client from the minimum synced vector, so peers may
  // collect a removal it has pulled but never reported. An undo after the
  // detach must not name what was removed.
  it('an undo after a detach names nothing a peer has collected', () => {
    const srv = new AdvServer();
    const [a, b, c] = newAdvClients<Doc>(3);
    edit(a.doc, (r) => (r.arr = ['x', 'k', 'y'] as unknown as JSONArray<any>));
    sync(srv, true, a, b, c, a, b, c);
    update(c, (arr) => arr.delete!(2));
    sync(srv, true, c, a, b, c, a, b);
    update(a, (arr) => arr.delete!(1));
    sync(srv, true, a, b);
    reattach(srv, c, actorOf(7), () => {
      sync(srv, true, a, b, a, b);
      expect(b.doc.getGarbageLen()).toBe(0);
      expect(c.doc.getGarbageLen()).toBeGreaterThan(0);
      c.doc.history.undo();
    });
    sync(srv, true, a, b, c, a, b, c);
    for (const x of [a, b, c]) {
      expect(json(x)).toBe('["x","y"]');
    }
  });

  // The root can find members of a removed container that a clone rebuilt from
  // it does not hold, and an operation of a peer on one would throw in the
  // clone, on every redelivery. So the clone has to stay, and to follow.
  it('restamps the clone instead of dropping it', () => {
    const doc = newDoc([1, 2, 3]);
    update(doc, moveLastToFront);
    update(doc, (arr) => arr.delete!(1));
    doc.getRoot();
    const clone = doc.getClone()!;
    const before = slots(crdtArr(doc));
    doc.setActor(actorOf(1));
    expect(doc.getClone()).toBe(clone);
    expect(slots(crdtArr(doc))).not.toEqual(before);
    const list = clone.root.getObject().get('arr') as CRDTArray;
    expect(slots(list)).toEqual(slots(crdtArr(doc)));

    // Both roots collect under the new tickets.
    const garbage = doc.getGarbageLen();
    expect(garbage).toBeGreaterThan(0);
    const vector = doc.getVersionVector().deepcopy();
    vector.set(actorOf(1), doc.getChangeID().getLamport());
    expect(doc.garbageCollect(vector)).toBe(garbage);
    expect(doc.getGarbageLen()).toBe(0);
    expect(clone.root.getGarbageLen()).toBe(0);
  });

  it('survives the envelope and the round trip to no actor', () => {
    const doc = newDoc([1, 2, 3]);
    update(doc, moveLastToFront);
    update(doc, (arr) => arr.insertAfter!(idAt(arr, 0), 9));
    const before = slots(crdtArr(doc));
    doc.setActor(actorOf(1));
    const restored = Document.fromBytes<Doc>('adv-doc', doc.toBytes());
    expectSameState(restored, doc);
    expectSameState(peerOf(restored), doc);

    // A detach takes the actor away, not the tickets.
    const named = slots(crdtArr(doc));
    expect(named).not.toEqual(before);
    doc.setActor(InitialActorID);
    expect(slots(crdtArr(doc))).toEqual(named);
    expectSameState(peerOf(doc), doc);
  });

  it('reads nothing but the queue when it names no initial actor', () => {
    const empty = peerOf(newDoc([1, 2, 3]));
    const same = newDoc([1, 2, 3]);
    update(same, moveLastToFront);
    same.setActor(actorOf(1));
    for (const [doc, actor] of [
      [empty, actorOf(3)],
      [same, actorOf(1)],
    ] as const) {
      doc.getRoot();
      const root = vi.spyOn(doc.getRootObject(), 'getDescendants');
      const clone = doc.getClone();
      expect(clone).toBeDefined();
      doc.setActor(actor);
      expect(root).not.toHaveBeenCalled();
      expect(doc.getClone()).toBe(clone);
    }
  });
});
