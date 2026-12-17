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

// These tests pin the order in which undos bring elements back when a peer
// removed the elements they are anchored on. The order must not depend on
// whether this replica reported those removals or collected them. They are the
// counterparts of Go's pkg/document/history_slot_order_test.go and
// disable_gc_undo_test.go.

import { describe, it, expect } from 'vitest';
import { JSONArray } from '@yorkie-js/sdk/src/document/json/array';
import {
  AdvServer,
  mulberry32,
  newAdvClients,
} from '@yorkie-js/sdk/test/helper/adv_sync';
import {
  Doc,
  Client,
  edit,
  update,
  idAt,
  json,
  sync,
} from '@yorkie-js/sdk/test/helper/array_state';

// trio returns three clients that all hold the given array.
function trio(values: Array<string>): [AdvServer, Client, Client, Client] {
  const srv = new AdvServer();
  const cs = newAdvClients<Doc>(3);
  edit(cs[0].doc, (r) => (r.arr = values as unknown as JSONArray<any>));
  sync(srv, true, ...cs, ...cs);
  return [srv, cs[0], cs[1], cs[2]];
}

function remove(c: Client, ...indexes: Array<number>): void {
  for (const i of indexes) {
    update(c, (arr) => arr.delete!(i));
  }
}

function undo(c: Client, times = 1): void {
  for (let i = 0; i < times; i++) {
    c.doc.history.undo();
  }
}

// expectDelivered sends what a produced and checks that all three converge.
function expectDelivered(srv: AdvServer, ...cs: Array<Client>): void {
  sync(srv, true, ...cs, ...cs);
  for (const c of cs) {
    expect(json(c)).toBe(json(cs[0]));
  }
}

describe('order of undos on removed anchors', () => {
  // e1 and e2 come back behind B, which puts both in front of the dead run
  // K, B. eK, anchored on K, belongs in front of them, not between them.
  it('keeps the order of two anchors in one dead run', () => {
    for (const gc of [false, true]) {
      const [srv, a, b, c] = trio(['P', 'K', 'eK', 'B', 'e1', 'e2', 'Q']);
      remove(a, 2, 3, 3);
      sync(srv, gc, a, b);
      remove(b, 1, 1);
      sync(srv, gc, b, a, a, c, b, a);
      undo(a, 3);
      expect(json(a), `gc=${gc}`).toBe('["P","eK","e1","e2","Q"]');
      expectDelivered(srv, a, b, c);
    }
  });

  // Once e2 is back, the place of K2 moves in front of it, and the place of
  // K1, which stood in front of K2, moves along.
  it('keeps the order of three anchors in one dead run', () => {
    for (const gc of [false, true]) {
      const [srv, a, b, c] = trio('P K1 e1 K2 e2 B e3 Q'.split(' '));
      remove(a, 2, 3, 4);
      sync(srv, gc, a, b);
      remove(b, 1, 1, 1);
      sync(srv, gc, b, a, a, c, b, a);
      undo(a, 3);
      expect(json(a), `gc=${gc}`).toBe('["P","e1","e2","e3","Q"]');
      expectDelivered(srv, a, b, c);
    }
  });

  // The order a collection purges in is the order the removals arrived in.
  it('keeps the order of anchors collected together', () => {
    for (const order of [
      [1, 1],
      [2, 1],
    ]) {
      const [srv, a, b, c] = trio(['P', 'A', 'eA', 'B', 'eB', 'Q']);
      remove(a, 2, 3);
      sync(srv, true, a, b);
      remove(b, ...order);
      sync(srv, true, b, a, c, b, a, c, b, a);
      expect(a.doc.getGarbageLen()).toBe(0);
      undo(a, 2);
      expect(json(a), `${order}`).toBe('["P","eA","eB","Q"]');
      expectDelivered(srv, a, b, c);
    }
  });

  // A is collected while B, the slot it stood in front of, stays. Once eB is
  // back, nothing names B any more, but A still has to find its place in front
  // of eB.
  it('keeps the order of an anchor collected before the next one', () => {
    const [srv, a, b, c] = trio(['P', 'A', 'eA', 'B', 'eB', 'Q']);
    remove(a, 2);
    sync(srv, true, a, b);
    remove(b, 1);
    sync(srv, true, b, a, c, b, a, c, b, a);
    expect(a.doc.getGarbageLen()).toBe(0);

    remove(a, 2);
    sync(srv, false, a, b);
    remove(b, 1);
    sync(srv, false, b, a, a);
    undo(a, 2);
    expect(json(a)).toBe('["P","eA","eB","Q"]');
    expectDelivered(srv, a, b, c);
  });

  // e1 and e2 both stood behind m's slot. The first undo puts e2 in front of
  // that slot, dead by then. b takes e2 away, and one pass collects both slots:
  // m's first when b moves e2, and e2's first when b removes it. In the second
  // case m's slot is what follows e2's, although m's place is in front of it.
  // The second undo still has to find a place.
  it('finds the place of an anchor whose placed slot was collected', () => {
    for (const removed of [false, true]) {
      const [srv, a, b, c] = trio(['P', 'm', 'e1', 'e2', 'Q']);
      // Put m on a slot of a move, which is collected like any other slot.
      update(a, (arr) => arr.moveAfterByIndex!(4, 1));
      update(a, (arr) => arr.moveAfterByIndex!(0, 4));
      sync(srv, true, a, b, c, a, b, c, a, b, c);
      expect(a.doc.getGarbageLen()).toBe(0);
      a.doc.clearHistory();

      update(a, (arr) => arr.moveAfterByIndex!(4, 2));
      update(a, (arr) => arr.moveAfterByIndex!(3, 2));
      expect(json(a)).toBe('["P","m","Q","e2","e1"]');
      sync(srv, true, a, b);
      update(b, (arr) => arr.moveAfterByIndex!(4, 1));
      sync(srv, true, b, a);
      a.doc.createChangePack();
      undo(a);
      expect(json(a)).toBe('["P","e2","Q","e1","m"]');

      sync(srv, true, a, b);
      if (removed) {
        remove(b, 1);
      } else {
        update(b, (arr) => arr.moveAfterByIndex!(4, 1));
      }
      sync(srv, true, b, c, a, b, c, a, b, c, a);
      expect(a.doc.getGarbageLen()).toBe(0);
      const e2 = removed ? '' : ',"e2"';
      expect(json(a)).toBe(`["P","Q","e1","m"${e2}]`);

      undo(a);
      expect(json(a)).toBe(`["P","e1","Q","m"${e2}]`);
      expectDelivered(srv, a, b, c);
    }
  });

  // The server keeps no row for a client attached with `disableGC`, so the
  // peers collect "x" without waiting for that client, and its own vector never
  // says that it has seen the removal. Its undo must still not name "x".
  it('an undo under disableGC does not name a slot peers collected', () => {
    const [srv, a, b, c] = trio(['w', 'x', 'y', 'z']);
    // a attaches again with `disableGC`. That drops its row.
    srv.detach(a);
    a.noRow = true;
    a.doc.setDisableGC(true);

    remove(a, 2);
    update(a, (arr) => arr.moveAfterByIndex!(2, 1));
    expect(json(a)).toBe('["w","z","x"]');
    sync(srv, true, a, b, c);
    remove(b, 2);
    sync(srv, true, b, c, b, c, b, c);
    expect(b.doc.getGarbageLen()).toBe(0);

    // a receives the removal after the peers collected it.
    sync(srv, true, a);
    expect(a.doc.getGarbageLen()).toBeGreaterThan(0);
    undo(a, 2);
    expectDelivered(srv, a, b, c);
    expect(json(c)).toBe('["w","y","z"]');
  });
});

// How far a got with the changes of the peer when it undoes: it received the
// removals and reported nothing, it also reported them, so a peer may have
// collected them, or it collected them itself.
type Stage = 'received' | 'reported' | 'collected';

// runSlotOrder has a delete and insert, b remove or move elements, and a undo
// and redo. It returns what a showed after each undo and redo.
function runSlotOrder(
  seed: number,
  stage: Stage,
  moves: boolean,
): Array<string> {
  const random = mulberry32(seed);
  const int = (n: number) => Math.floor(random() * n);
  const gc = stage === 'collected';
  const [srv, a, b, c] = trio('a b c d e f g h i j'.split(' '));
  a.doc.clearHistory();

  for (let i = 0, n = 2 + int(4); i < n; i++) {
    update(a, (arr) => {
      const at = int(arr.length);
      if (int(3) > 0) {
        arr.delete!(at);
      } else {
        arr.insertAfter!(idAt(arr, at), `v${i}`);
      }
    });
  }
  sync(srv, gc, a, b);
  for (let k = 0, n = 1 + int(4); k < n; k++) {
    update(b, (arr) => {
      const [i, j] = [int(arr.length), int(arr.length)];
      if (moves && i !== j && int(4) === 0) {
        arr.moveAfterByIndex!(i, j);
      } else {
        arr.delete!(i);
      }
    });
  }
  sync(srv, gc, b, a);
  if (stage !== 'received') {
    a.doc.createChangePack();
  }
  if (gc) {
    sync(srv, gc, c, b, a, c, b, a);
  }

  const states: Array<string> = [];
  for (const n of [1 + int(5), int(3), int(5)]) {
    const redo = states.length > 0 && int(2) === 0;
    for (let i = 0; i < n; i++) {
      if (redo) {
        a.doc.history.redo();
      } else {
        a.doc.history.undo();
      }
      states.push(json(a));
    }
  }
  return states;
}

// Compares every state after an undo or a redo with the one a replica that
// reported nothing shows, which still names the dead slots.
it('undos and redos do not depend on what was reported or collected', () => {
  for (let seed = 0; seed < 1000; seed++) {
    for (const moves of [false, true]) {
      const want = runSlotOrder(seed, 'received', moves);
      const got = runSlotOrder(seed, 'reported', moves);
      expect(got, `seed=${seed} moves=${moves}`).toEqual(want);
    }
    // An insert anchored on a moved element whose first slot is collected goes
    // behind the element instead, so moves are left out here.
    const want = runSlotOrder(seed, 'received', false);
    const got = runSlotOrder(seed, 'collected', false);
    expect(got, `seed=${seed} collected`).toEqual(want);
  }
}, 60_000);
