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

// Regression tests for yorkie-team/yorkie#2443, ported from Go's
// pkg/document/gc_seen_dead_test.go: once minVV covers a removal, no replica
// may name the removed node again.
//
// Each scenario runs twice on `AdvServer`: with collection off as the
// control, which must converge, and with collection on. A failure with
// collection on is therefore caused by collection.

import { describe, it, expect } from 'vitest';
import { JSONArray } from '@yorkie-js/sdk/src/document/json/array';
import { TimeTicket } from '@yorkie-js/sdk/src/document/time/ticket';
import {
  AdvClient,
  AdvServer,
  newAdvClients,
} from '@yorkie-js/sdk/test/helper/adv_sync';

type Doc = { arr: JSONArray<string> };
type Client = AdvClient<Doc>;

function syncAll(
  srv: AdvServer,
  rounds: number,
  gc: boolean,
  ...cs: Array<Client>
): void {
  for (let i = 0; i < rounds; i++) {
    for (const c of cs) {
      srv.sync(c, gc);
    }
  }
}

function expectConverged(...cs: Array<Client>): void {
  for (const c of cs.slice(1)) {
    expect(c.doc.toSortedJSON()).toBe(cs[0].doc.toSortedJSON());
  }
}

// seenWindow leaves B's pushed removal purged on C and seen, but not yet
// collected, on A: A has pulled it and reported it, and no reply has handed
// A a vector that covers it.
function seenWindow(
  srv: AdvServer,
  gc: boolean,
  a: Client,
  b: Client,
  c: Client,
): void {
  for (const x of [a, c, a, b, c]) {
    srv.sync(x, gc);
  }
}

// seenPaired runs the scenario with collection off, which must converge, and
// then with collection on.
function seenPaired(scenario: (gc: boolean) => void): void {
  scenario(false);
  scenario(true);
}

describe('GC seen-dead anchors (yorkie#2443)', () => {
  // The #2443 shape. B attaches after A purged the tail tombstone "x",
  // receives "x" through the change log, and appends while it holds "x" as a
  // seen but uncollected tombstone. Append must anchor on the last live slot.
  it('late attacher appends after a seen tombstone', () => {
    seenPaired((gc) => {
      const srv = new AdvServer();
      const [a, b] = newAdvClients<Doc>(2);
      a.doc.update((r) => {
        r.arr = ['x'] as unknown as JSONArray<string>;
      });
      srv.sync(a, gc);
      a.doc.update((r) => {
        r.arr.delete!(0);
      });
      // A is the only attached client: its row alone makes minVV cover the
      // removal, and A purges "x".
      syncAll(srv, 2, gc, a);
      // B attaches with an empty vector, so its reply covers nothing.
      srv.sync(b, gc);
      if (gc) {
        expect(a.doc.getGarbageLen(), 'A purged the tombstone').toBe(0);
        expect(b.doc.getGarbageLen(), 'B holds the tombstone').toBe(1);
      }

      b.doc.update((r) => {
        r.arr.push('y');
      });
      syncAll(srv, 3, gc, b, a);
      expect(a.doc.toSortedJSON()).toBe('{"arr":["y"]}');
      expectConverged(a, b);
    });
  });

  // I1 for a moveAfter LWW loser. A and B move "a" concurrently and B's move
  // wins. B applies A's move after its own; the loser slot's removedAt must
  // be the winner's ticket, which A has not seen, so minVV covering A's move
  // does not let B purge the slot A still holds "a" in and inserts after.
  it('move loser slot is not purged while live elsewhere', () => {
    seenPaired((gc) => {
      const srv = new AdvServer();
      const [a, b] = newAdvClients<Doc>(2);
      a.doc.update((r) => {
        r.arr = ['a', 'b', 'c'] as unknown as JSONArray<string>;
      });
      syncAll(srv, 2, gc, a, b);

      a.doc.update((r) => r.arr.moveAfterByIndex!(2, 0));
      b.doc.update((r) => r.arr.moveAfterByIndex!(1, 0));
      srv.sync(a, gc);
      // B pulls A's losing move, then reports it: minVV covers A's move.
      syncAll(srv, 2, gc, b);

      // A has not pulled B's move: "a" is live in A's slot, at the end.
      a.doc.update((r) => {
        const last = r.arr.getElementByIndex!(r.arr.length - 1)!;
        r.arr.insertAfter!(last.getID!(), 'z');
      });
      syncAll(srv, 3, gc, a, b);
      expect(a.doc.toSortedJSON()).toBe('{"arr":["b","a","c","z"]}');
      expectConverged(a, b);
    });
  });

  // I2 for the by-ID APIs. A captures the ticket of "b" before B removes it,
  // sees the removal, and then passes the stale ticket while C has already
  // purged "b". A move of a dead target is dropped, and a dead anchor
  // re-resolves to its nearest live neighbour.
  const ops: Array<
    [string, (arr: JSONArray<string>, stale: TimeTicket) => void]
  > = [
    ['moveLast target', (arr, stale) => arr.moveLast!(stale)],
    ['moveFront target', (arr, stale) => arr.moveFront!(stale)],
    [
      'moveBefore target',
      (arr, stale) =>
        arr.moveBefore!(arr.getElementByIndex!(0)!.getID!(), stale),
    ],
    [
      'moveAfter target',
      (arr, stale) =>
        arr.moveAfter!(arr.getElementByIndex!(0)!.getID!(), stale),
    ],
    ['insertAfter anchor', (arr, stale) => arr.insertAfter!(stale, 'z')],
    ['insertBefore anchor', (arr, stale) => arr.insertBefore!(stale, 'z')],
    [
      'moveAfter anchor',
      (arr, stale) =>
        arr.moveAfter!(stale, arr.getElementByIndex!(1)!.getID!()),
    ],
    [
      'moveBefore anchor',
      (arr, stale) =>
        arr.moveBefore!(stale, arr.getElementByIndex!(0)!.getID!()),
    ],
  ];
  for (const [name, op] of ops) {
    it(`stale ticket after a seen removal: ${name}`, () => {
      seenPaired((gc) => {
        const srv = new AdvServer();
        const [a, b, c] = newAdvClients<Doc>(3);
        a.doc.update((r) => {
          r.arr = ['a', 'b', 'c'] as unknown as JSONArray<string>;
        });
        syncAll(srv, 2, gc, a, b, c);

        const stale = a.doc.getRoot().arr.getElementByIndex!(1)!.getID!();
        b.doc.update((r) => {
          r.arr.delete!(1);
        });
        srv.sync(b, gc);
        seenWindow(srv, gc, a, b, c);
        if (gc) {
          expect(c.doc.getGarbageLen(), 'C purged "b"').toBe(0);
          expect(a.doc.getGarbageLen(), 'A holds "b"').toBeGreaterThan(0);
        }

        a.doc.update((r) => op(r.arr, stale));
        syncAll(srv, 3, gc, a, b, c);
        expectConverged(a, b, c);
      });
    });
  }
});
