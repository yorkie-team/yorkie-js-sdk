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

// Undoing the removal of a container restores a copy whose members keep their
// creation times, so one creation time can name a member of several containers
// at once. `CRDTRoot.findByCreatedAt` answers with the one registered last. A
// Remove has to resolve its target in the container it names instead. Ported
// from Go's pkg/document/undo_restored_identity_test.go.

import { describe, it, expect } from 'vitest';
import { JSONArray } from '@yorkie-js/sdk/src/document/json/array';
import { AdvServer, newAdvClients } from '@yorkie-js/sdk/test/helper/adv_sync';
import {
  Doc,
  deliver,
  edit,
  idAt,
  json,
  queued,
  sync,
  update,
} from '@yorkie-js/sdk/test/helper/array_state';

type Arr = JSONArray<any>;

// The container kinds under test: an array holding one container with a single
// member "x".
const kinds = [
  {
    name: 'array',
    create: () => ['x'] as unknown,
    add: (arr: Arr, i: number) => arr[i].push('y'),
    remove: (arr: Arr, i: number) => arr[i].delete(0),
    full: '["x"]',
    empty: '[]',
    added: '["x","y"]',
  },
  {
    name: 'object',
    create: () => ({ x: 'x' }) as unknown,
    add: (arr: Arr, i: number) => (arr[i].y = 'y'),
    remove: (arr: Arr, i: number) => delete arr[i].x,
    full: '{"x":"x"}',
    empty: '{}',
    added: '{"x":"x","y":"y"}',
  },
];

describe('undo on members of a restored container', () => {
  // Two clients restore the same container, so the document holds two live
  // copies of "x". Undoing the removal of "x" from one copy must bring back
  // that copy's member.
  for (const k of kinds) {
    // Which copy the root answers with depends on the order they arrived in.
    for (const order of [
      [0, 1],
      [1, 0],
    ]) {
      it(`restores the member of its own ${k.name}, ${order}`, () => {
        const srv = new AdvServer();
        const [a, b] = newAdvClients<Doc>(2);
        edit(a.doc, (r) => (r.arr = [k.create()] as unknown as Arr));
        sync(srv, false, a, b, a, b);
        for (const c of [a, b]) {
          update(c, (arr) => arr.delete!(0));
        }
        sync(srv, false, a, b, a, b);
        a.doc.history.undo();
        b.doc.history.undo();
        sync(srv, false, a, b, a, b);
        expect(json(a)).toBe(`[${k.full},${k.full}]`);

        for (const i of order) {
          update(a, (arr) => k.remove(arr, i));
        }
        expect(json(a)).toBe(`[${k.empty},${k.empty}]`);
        a.doc.history.undo();
        sync(srv, false, a, b, a, b);

        const want = [k.empty, k.empty];
        want[order[1]] = k.full;
        expect(json(a)).toBe(`[${want}]`);
        expect(json(b)).toBe(json(a));
      });
    }

    // a adds "y" to a container that b then removes and restores. The undo of
    // a names "y" in the removed original, which a peer may have collected, so
    // it must be skipped although a live "y" exists in the restored copy. The
    // moves of c put the original in front of the copy.
    for (const gc of [false, true]) {
      it(`skips a remove from a removed ${k.name}, gc=${gc}`, () => {
        const srv = new AdvServer();
        const [a, b, c] = newAdvClients<Doc>(3);
        edit(a.doc, (r) => (r.arr = [k.create()] as unknown as Arr));
        update(a, (arr) => k.add(arr, 0));
        sync(srv, gc, a, b, c, a, b, c);
        update(b, (arr) => arr.delete!(0));
        b.doc.history.undo();
        for (let i = 0; i < 3; i++) {
          update(c, (arr) => arr.moveFront!(idAt(arr, 0)));
        }
        // a has seen the removal but still holds the original. b and c have
        // collected it.
        sync(srv, gc, b, c, a, a, b, c, b, c);
        if (gc) {
          expect(c.doc.getGarbageLen()).toBe(0);
          expect(a.doc.getGarbageLen()).toBeGreaterThan(0);
        }

        const pushed = srv.log.length;
        a.doc.history.undo();
        sync(srv, gc, a, b, c, a, b, c);
        expect(srv.log.length).toBe(pushed);
        for (const x of [a, b, c]) {
          expect(json(x)).toBe(`[${k.added}]`);
        }
      });
    }
  }

  // b removes the value a set, and a undoes the set before it has reported
  // that removal, so the copy its redo restores was taken from a removed value.
  // The wire carries no removal for a primitive, so peers restore it live.
  for (const gc of [false, true]) {
    it(`redo of a set restores a live value, gc=${gc}`, () => {
      const srv = new AdvServer();
      const [a, b] = newAdvClients<Doc>(2);
      edit(a.doc, (r) => (r.arr = ['x'] as unknown as Arr));
      update(a, (arr) => (arr[0] = 'y'));
      sync(srv, gc, a, b, a, b);
      update(b, (arr) => arr.delete!(0));
      sync(srv, gc, b, a);

      a.doc.history.undo();
      expect(json(a)).toBe('["x"]');
      a.doc.history.redo();
      sync(srv, gc, a, b, a, b, a, b);
      expect(json(a)).toBe('["y"]');
      expect(json(b)).toBe('["y"]');
    });
  }

  // The copy an undo restores was taken from a moved element. Its move ticket
  // does not travel with the operation, so it must not be charged either.
  it('undo of a removed moved element charges what its peers charge', () => {
    const [a, b] = newAdvClients<Doc>(2);
    edit(a.doc, (r) => (r.arr = ['x', 'y'] as unknown as Arr));
    update(a, (arr) => arr.moveAfterByIndex!(1, 0));
    update(a, (arr) => arr.delete!(1));
    a.doc.history.undo();

    deliver(b.doc, queued(a.doc));
    expect(json(b)).toBe(json(a));
    expect(b.doc.getDocSize()).toEqual(a.doc.getDocSize());
  });
});
