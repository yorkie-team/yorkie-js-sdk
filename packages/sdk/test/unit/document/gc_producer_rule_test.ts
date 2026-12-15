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

// These tests pin the producer rule of Yorkie's
// docs/design/garbage-collection.md, ported from Go's
// pkg/document/gc_producer_rule_test.go: once a replica has seen a node
// dead, it never names that node in an operation it produces. Each one
// builds the window in which a peer has already collected a node while the
// producer has seen its removal but not collected it yet (yorkie#2443), and
// then has the producer emit the operation that used to name the node.

import { describe, it, expect } from 'vitest';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { CRDTArray } from '@yorkie-js/sdk/src/document/crdt/array';
import { JSONArray } from '@yorkie-js/sdk/src/document/json/array';
import { Operation } from '@yorkie-js/sdk/src/document/operation/operation';
import { AddOperation } from '@yorkie-js/sdk/src/document/operation/add_operation';
import { MoveOperation } from '@yorkie-js/sdk/src/document/operation/move_operation';
import { RemoveOperation } from '@yorkie-js/sdk/src/document/operation/remove_operation';
import { ArraySetOperation } from '@yorkie-js/sdk/src/document/operation/array_set_operation';
import { TimeTicket } from '@yorkie-js/sdk/src/document/time/ticket';
import {
  AdvClient,
  AdvServer,
  newAdvClients,
} from '@yorkie-js/sdk/test/helper/adv_sync';

type Doc = { arr: JSONArray<string | number> };
type Client = AdvClient<Doc>;

function prUpdate(c: Client, fn: (arr: JSONArray<string | number>) => void) {
  c.doc.update((r) => fn(r.arr));
}

function prSync(srv: AdvServer, gc: boolean, ...cs: Array<Client>): void {
  for (const c of cs) {
    srv.sync(c, gc);
  }
}

function prArr(c: Client): string {
  return JSON.stringify(JSON.parse(c.doc.toSortedJSON()).arr);
}

// prTrio returns three clients that all hold arr = ["a", "b", "c"].
function prTrio(): [AdvServer, Client, Client, Client] {
  const srv = new AdvServer();
  const cs = newAdvClients<Doc>(3);
  cs[0].doc.update((r) => {
    r.arr = ['a', 'b', 'c'] as unknown as JSONArray<string | number>;
  });
  for (let i = 0; i < 2; i++) {
    prSync(srv, true, ...cs);
  }
  return [srv, cs[0], cs[1], cs[2]];
}

// prWindow is run after the removal reached the server: c collects it while
// a has applied it but has not collected it yet.
function prWindow(srv: AdvServer, a: Client, c: Client): void {
  prSync(srv, true, a, c, a, c);
  expect(c.doc.getGarbageLen(), 'c must have collected the removal').toBe(0);
  expect(
    a.doc.getGarbageLen(),
    'a must hold the removal uncollected',
  ).toBeGreaterThan(0);
}

// prDeliver pushes a's change and has b and c apply it, then checks that all
// three converge.
function prDeliver(srv: AdvServer, a: Client, b: Client, c: Client): void {
  prSync(srv, true, a, b, c, a, b, c);
  expect(prArr(b)).toBe(prArr(a));
  expect(prArr(c)).toBe(prArr(a));
}

function prPendingOps(c: Client): Array<Operation> {
  return c.doc
    .createChangePack()
    .getChanges()
    .flatMap((ch) => ch.getOperations());
}

function crdtArr(root: { get(key: string): unknown }): CRDTArray {
  return root.get('arr') as CRDTArray;
}

// deadSlots maps each dead position slot of arr to its removedAt.
function deadSlots(arr: CRDTArray): Map<string, string> {
  const slots = new Map<string, string>();
  for (const n of arr.getAllRGANodes()) {
    if (!n.getElement()) {
      slots.set(
        n.getPositionCreatedAt().toIDString(),
        n.getRemovedAt()!.toIDString(),
      );
    }
  }
  return slots;
}

describe('GC producer rule', () => {
  it('append after a seen tail removal anchors on the last live slot', () => {
    const [srv, a, b, c] = prTrio();
    prUpdate(b, (arr) => arr.delete!(2));
    prSync(srv, true, b);
    prWindow(srv, a, c);
    prUpdate(a, (arr) => arr.push('d'));
    prDeliver(srv, a, b, c);
    expect(prArr(c)).toBe('["a","b","d"]');
  });

  it('moveLast after a seen tail removal anchors on the last live slot', () => {
    const [srv, a, b, c] = prTrio();
    prUpdate(b, (arr) => arr.delete!(2));
    prSync(srv, true, b);
    prWindow(srv, a, c);
    prUpdate(a, (arr) => arr.moveLast!(arr.getElementByIndex!(0)!.getID!()));
    prDeliver(srv, a, b, c);
    expect(prArr(c)).toBe('["b","a"]');
  });

  it('set on an unmoved element stays ArraySet', () => {
    const [, a] = prTrio();
    prUpdate(a, (arr) => {
      arr[1] = 'B';
    });
    const ops = prPendingOps(a);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toBeInstanceOf(ArraySetOperation);
  });

  // A set on a moved element names the slot the producer sees the element in.
  // An ArraySet cannot name a slot, so the set is sent as the insert and the
  // removal it performs, both with the ticket of the set.
  it('set on a moved element is sent as Add and Remove', () => {
    const [, a] = prTrio();
    prUpdate(a, (arr) => arr.moveAfterByIndex!(2, 0));
    prUpdate(a, (arr) => {
      arr[2] = 7;
    });
    const [move, add, remove, ...rest] = prPendingOps(a);
    expect(rest).toHaveLength(0);
    expect(move).toBeInstanceOf(MoveOperation);
    expect(add).toBeInstanceOf(AddOperation);
    expect(remove).toBeInstanceOf(RemoveOperation);

    // The slot a move creates is keyed by the ticket of the move.
    const id = (t: TimeTicket) => t.toIDString();
    expect(id((add as AddOperation).getPrevCreatedAt())).toBe(
      id(move.getExecutedAt()),
    );
    expect(id((remove as RemoveOperation).getCreatedAt())).toBe(
      id((move as MoveOperation).getCreatedAt()),
    );
    const executedAt = id(add.getExecutedAt());
    expect(id(remove.getExecutedAt())).toBe(executedAt);
    expect(id((add as AddOperation).getValue().getCreatedAt())).toBe(
      executedAt,
    );
  });

  it('LWW loser slot carries the winning move on every replica', () => {
    const [srv, a, b] = prTrio();
    // Concurrent moves of "a". Whichever loses leaves a dead slot whose
    // removedAt must be the winning move on both replicas, and in a snapshot.
    prUpdate(a, (arr) => arr.moveAfterByIndex!(2, 0));
    prUpdate(b, (arr) => arr.moveAfterByIndex!(1, 0));
    prSync(srv, false, a, b, a);
    expect(prArr(b)).toBe(prArr(a));

    const arrA = crdtArr(a.doc.getRootObject());
    const arrB = crdtArr(b.doc.getRootObject());
    const slotsA = deadSlots(arrA);
    const slotsB = deadSlots(arrB);
    expect(slotsA.size, 'first slot and the loser slot').toBe(2);

    // A snapshot keeps each dead slot's removedAt.
    for (const c of [a, b]) {
      const bytes = converter.objectToBytes(c.doc.getRootObject());
      const obj = converter.bytesToObject(bytes);
      expect(deadSlots(crdtArr(obj))).toEqual(
        deadSlots(crdtArr(c.doc.getRootObject())),
      );
    }

    // The first slot dies with whichever move a replica applies first, so
    // its removedAt differs and either is sound. The loser slot must carry
    // the winner on both.
    for (const elem of arrA) {
      slotsA.delete(elem.getCreatedAt().toIDString());
      slotsB.delete(elem.getCreatedAt().toIDString());
    }
    expect(slotsA.size).toBe(1);
    expect(slotsB).toEqual(slotsA);
  });

  const targets: Array<
    [string, (arr: JSONArray<string | number>, target: TimeTicket) => void]
  > = [
    ['moveLast', (arr, target) => arr.moveLast!(target)],
    ['moveFront', (arr, target) => arr.moveFront!(target)],
    [
      'moveBefore',
      (arr, target) =>
        arr.moveBefore!(arr.getElementByIndex!(0)!.getID!(), target),
    ],
    [
      'moveAfter',
      (arr, target) =>
        arr.moveAfter!(arr.getElementByIndex!(0)!.getID!(), target),
    ],
    ['deleteByID', (arr, target) => arr.deleteByID!(target)],
  ];
  for (const [name, move] of targets) {
    it(`${name} of a seen-removed target is a no-op`, () => {
      const [srv, a, b, c] = prTrio();
      const stale = a.doc.getRoot().arr.getElementByIndex!(1)!.getID!();
      prUpdate(b, (arr) => arr.delete!(1));
      prSync(srv, true, b);
      prWindow(srv, a, c);
      prUpdate(a, (arr) => move(arr, stale));
      expect(prPendingOps(a)).toHaveLength(0);
      prDeliver(srv, a, b, c);
      expect(prArr(c)).toBe('["a","c"]');
    });
  }

  // The JS by-ID anchors: a prev this replica has seen removed re-resolves to
  // the nearest live element before it, as a removed next already does.
  const anchors: Array<
    [string, (arr: JSONArray<string | number>, anchor: TimeTicket) => void]
  > = [
    ['insertAfter', (arr, anchor) => arr.insertAfter!(anchor, 'z')],
    ['insertBefore', (arr, anchor) => arr.insertBefore!(anchor, 'z')],
    [
      'moveAfter',
      (arr, anchor) =>
        arr.moveAfter!(anchor, arr.getElementByIndex!(1)!.getID!()),
    ],
    [
      'moveBefore',
      (arr, anchor) =>
        arr.moveBefore!(anchor, arr.getElementByIndex!(1)!.getID!()),
    ],
  ];
  for (const [name, op] of anchors) {
    it(`${name} with a seen-removed anchor names the nearest live slot`, () => {
      const [srv, a, b, c] = prTrio();
      const stale = a.doc.getRoot().arr.getElementByIndex!(1)!.getID!();
      prUpdate(b, (arr) => arr.delete!(1));
      prSync(srv, true, b);
      prWindow(srv, a, c);
      // "a" is the nearest live element before the removed "b".
      const live = crdtArr(a.doc.getRootObject()).posCreatedAt(
        a.doc.getRoot().arr.getElementByIndex!(0)!.getID!(),
      );
      prUpdate(a, (arr) => op(arr, stale));
      const ops = prPendingOps(a) as Array<AddOperation | MoveOperation>;
      expect(ops).toHaveLength(1);
      expect(ops[0].getPrevCreatedAt().toIDString()).toBe(live.toIDString());
      prDeliver(srv, a, b, c);
    });
  }

  // The order change accepted as K1. An append made after a seen tail
  // removal anchors on the last live slot, so it lands before a concurrent,
  // older insert at that slot. Without the rule it anchors on the tombstone
  // and lands after it: ["a","b","y","e"].
  it('append order after a seen tail removal (K1)', () => {
    const [srv, a, b, c] = prTrio();
    prUpdate(b, (arr) => arr.delete!(2));
    prSync(srv, true, b);
    prUpdate(c, (arr) =>
      arr.insertAfter!(arr.getElementByIndex!(1)!.getID!(), 'y'),
    );
    prSync(srv, true, a);
    prUpdate(a, (arr) => arr.push('e'));
    prDeliver(srv, a, b, c);
    expect(prArr(c)).toBe('["a","b","e","y"]');
  });
});
