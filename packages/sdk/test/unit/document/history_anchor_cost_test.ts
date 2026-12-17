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

// Undo of an entry with many array operations must not walk the whole run of
// removed slots for every operation, nor order tickets, which compares actors
// with localeCompare, against every stacked operation. These tests count calls
// instead of time; without either rule the counts exceed the bounds by more
// than an order of magnitude.

import { afterEach, describe, it, expect, vi } from 'vitest';
import { Document } from '@yorkie-js/sdk/src/document/document';
import { HistoryContext } from '@yorkie-js/sdk/src/document/crdt/history_anchor';
import { JSONArray } from '@yorkie-js/sdk/src/document/json/array';
import { TimeTicket } from '@yorkie-js/sdk/src/document/time/ticket';
import {
  actorOf,
  deliver,
  idAt,
  queued,
} from '@yorkie-js/sdk/test/helper/array_state';

type Doc = { arr: JSONArray<number> };

const N = 400;

function newDoc(): Document<Doc> {
  const doc = new Document<Doc>('history-cost');
  doc.update((r) => {
    // Pushed one by one, so the undo stack holds an operation per element.
    r.arr = [] as unknown as JSONArray<number>;
    for (let i = 0; i < N; i++) {
      r.arr.push(i);
    }
  });
  // A pack marks what it carries as sent, so a later removal is one a peer may
  // collect only after the next pack.
  doc.createChangePack();
  return doc;
}

const edits: Array<[string, (arr: JSONArray<number>) => void]> = [
  [
    'removing every element back to front',
    (arr) => {
      for (let i = N - 1; i >= 0; i--) {
        arr.delete!(i);
      }
    },
  ],
  [
    'moving every element to the front',
    (arr) => {
      for (let i = 0; i < N; i++) {
        arr.moveFront!(arr.getElementByIndex!(N - 1)!.getID!());
      }
    },
  ],
];

describe('Array undo cost', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  for (const [name, edit] of edits) {
    it(`undo of ${name} walks each removed slot once`, () => {
      const doc = newDoc();
      const before = doc.toJSON();
      doc.update((r) => edit(r.arr));
      const after = doc.toJSON();

      const slotCovered = vi.spyOn(HistoryContext.prototype, 'slotCovered');
      const toIDString = vi.spyOn(TimeTicket.prototype, 'toIDString');
      const steps: Array<Record<string, number>> = [];
      for (const replay of ['undo', 'redo', 'undo'] as const) {
        // Cover the removals, so every anchor in the run has to be resolved.
        doc.createChangePack();
        slotCovered.mockClear();
        toIDString.mockClear();
        doc.history[replay]();
        steps.push({
          slotCovered: slotCovered.mock.calls.length,
          toIDString: toIDString.mock.calls.length,
        });
        expect(doc.toJSON()).toBe(replay === 'undo' ? before : after);
      }

      // An undo does resolve anchors here, so the bound measures something.
      expect(Math.max(...steps.map((s) => s.slotCovered))).toBeGreaterThan(N);
      for (const s of steps) {
        expect(s.slotCovered, JSON.stringify(steps)).toBeLessThanOrEqual(4 * N);
        expect(s.toIDString, JSON.stringify(steps)).toBeLessThanOrEqual(50 * N);
      }
    });
  }

  // Every restored element is anchored in front of one slot, whose element a
  // peer has moved many times since. None of those moves is reported yet, so
  // the slot itself answers none of the questions.
  it('undo walks the moves of the element it is anchored on once', () => {
    const [doc, peer] = [newDoc(), new Document<Doc>('history-cost')];
    doc.setActor(actorOf(1));
    peer.setActor(actorOf(2));
    deliver(peer as any, queued(doc as any));
    doc.update((r) => {
      for (let i = 1; i < N; i++) {
        r.arr.delete!(1);
      }
    });
    const id = idAt((peer.getRoot() as any).arr, 0);
    for (let i = 0; i < N; i++) {
      peer.update((r) => (i % 2 ? r.arr.moveFront!(id) : r.arr.moveLast!(id)));
    }
    doc.createChangePack();
    deliver(doc as any, queued(peer as any));

    const covered = vi.spyOn(HistoryContext.prototype, 'covered');
    doc.history.undo();
    expect((doc.getRoot() as any).arr.length).toBe(N);
    expect(covered.mock.calls.length).toBeGreaterThan(N);
    expect(covered.mock.calls.length).toBeLessThanOrEqual(10 * N);
  });

  it('undo of a removal does not order tickets to reconcile the stacks', () => {
    const doc = newDoc();
    doc.update((r) => edits[0][1](r.arr));

    // Restoring an element re-points every stacked operation that names it,
    // and the stack still holds the N operations that built the array.
    const compare = vi.spyOn(TimeTicket.prototype, 'compare');
    doc.history.undo();
    expect(compare.mock.calls.length).toBeLessThanOrEqual(20 * N);
  });
});

describe('TimeTicket.equals', () => {
  it('agrees with compare', () => {
    const actors = ['0'.repeat(24), `${'0'.repeat(23)}a`, 'f'.repeat(24)];
    const tickets: Array<TimeTicket> = [];
    for (const lamport of [0n, 1n, 9223372036854775807n]) {
      for (const delimiter of [0, 1, 4294967295]) {
        for (const actor of actors) {
          tickets.push(TimeTicket.of(lamport, delimiter, actor));
        }
      }
    }
    for (const a of tickets) {
      for (const b of tickets) {
        const copy = TimeTicket.fromStruct(b.toStruct());
        expect(a.equals(copy)).toBe(a.compare(copy) === 0);
      }
    }
  });
});
