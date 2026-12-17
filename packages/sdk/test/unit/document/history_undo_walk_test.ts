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

// One client, no peer and no collection: undoing everything has to walk back
// through every state, and redoing forward through them again. The stacked
// operations name slots, and an undo puts an element back in a new one.

import { describe, it, expect } from 'vitest';
import { Document } from '@yorkie-js/sdk/src/document/document';
import { JSONArray } from '@yorkie-js/sdk/src/document/json/array';
import { mulberry32 } from '@yorkie-js/sdk/test/helper/adv_sync';
import {
  Doc,
  actorOf,
  edit,
  idAt,
  json,
  update,
} from '@yorkie-js/sdk/test/helper/array_state';

function docOf(values: Array<string>): Document<Doc> {
  const doc = new Document<Doc>('undo-walk');
  doc.setActor(actorOf(1));
  edit(doc, (r) => (r.arr = values as unknown as JSONArray<any>));
  doc.clearHistory();
  return doc;
}

// walk undoes every state back to the first one and redoes them all, twice:
// the second round runs on the slots the first one made.
function walk(doc: Document<Doc>, states: Array<string>, label?: string): void {
  for (let round = 0; round < 2; round++) {
    for (let i = states.length - 2; i >= 0; i--) {
      doc.history.undo();
      expect(json(doc), `${label} round ${round} undo ${i}`).toBe(states[i]);
    }
    for (let i = 1; i < states.length; i++) {
      doc.history.redo();
      expect(json(doc), `${label} round ${round} redo ${i}`).toBe(states[i]);
    }
  }
}

describe('undoing every change', () => {
  // The set replaces x on the slot the move gave it. The undo of the removal
  // of y names the slot x held before, which the undo of the move brings back.
  it('puts a removed element behind a neighbor that moved and was set', () => {
    const doc = docOf(['a', 'x', 'y', 'b']);
    const states = [json(doc)];
    for (const step of [
      (arr: JSONArray<any>) => arr.delete!(2),
      (arr: JSONArray<any>) => arr.moveLast!(idAt(arr, 1)),
      (arr: JSONArray<any>) => (arr[2] = 'X'),
    ]) {
      update(doc, (arr) => step(arr));
      states.push(json(doc));
    }
    expect(states).toEqual([
      '["a","x","y","b"]',
      '["a","x","b"]',
      '["a","b","x"]',
      '["a","b","X"]',
    ]);
    walk(doc, states);
  });

  it('walks back through every state', () => {
    for (let seed = 1; seed <= 500; seed++) {
      const rnd = mulberry32(seed);
      const below = (n: number) => Math.floor(rnd() * n);
      const doc = docOf(['a', 'b', 'c', 'd']);
      const states = [json(doc)];
      for (let step = 0; step < 12; step++) {
        const kind = below(10);
        update(doc, (arr) => {
          const len = arr.length;
          const i = below(len);
          if (len < 2 || kind < 1) {
            arr.push(`p${step}`);
          } else if (kind < 3) {
            arr.insertAfter!(idAt(arr, i), `i${step}`);
          } else if (kind < 5) {
            arr.delete!(i);
          } else if (kind < 8) {
            arr.moveAfterByIndex!(i, (i + 1 + below(len - 1)) % len);
          } else {
            arr[i] = `s${step}`;
          }
        });
        states.push(json(doc));
      }
      walk(doc, states, `seed=${seed}`);
    }
  });
});

// A restored container shares the slots below it with the removed original. The
// undo of the move runs in the original, where it gives c a new slot. The redo
// of the insert anchors on the slot c still has in the restored one.
it('a replay in a removed container leaves its restored copy alone', () => {
  const doc = docOf([['a', 'b', 'c']] as any);
  update(doc, (arr) => arr[0].moveLast(idAt(arr[0], 2)));
  update(doc, (arr) => arr.delete!(0));
  doc.history.undo();
  update(doc, (arr) => arr[0].push('d'));
  doc.history.undo();
  doc.history.undo();
  doc.history.redo();
  doc.history.redo();
  expect(json(doc)).toBe('[["a","b","c","d"]]');
});

// The clone serves getRoot() and runs every operation apart from the root. A
// container an undo restored shares the createdAt of what is below it with the
// removed original. A rebuilt clone has to find the restored one, as the root
// does, or the undo edits the original there.
describe('a clone rebuilt after a failed update', () => {
  type Nested = { arr: Array<{ l: Array<number> }> };

  function nested(): Document<Nested> {
    const doc = new Document<Nested>('clone');
    doc.setActor(actorOf(1));
    doc.update((r) => (r.arr = [{ l: [1] }, { l: [2] }]));
    doc.clearHistory();
    return doc;
  }

  function fail(doc: Document<Nested>): void {
    expect(() =>
      doc.update(() => {
        throw new Error('fail');
      }),
    ).toThrow('fail');
  }

  it('undoes an edit below a restored container', () => {
    const doc = nested();
    doc.update((r) => (r.arr as any).delete(0));
    doc.history.undo();
    fail(doc);
    doc.update((r) => (r.arr[0].l as any).delete(0));
    doc.history.undo();
    expect(doc.toJSON()).toBe('{"arr":[{"l":[1]},{"l":[2]}]}');
    expect((doc.getRoot() as any).toJSON()).toBe(doc.toJSON());
  });

  it('shows what the document holds', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rnd = mulberry32(seed);
      const below = (n: number) => Math.floor(rnd() * n);
      const doc = nested();
      for (let step = 0; step < 25; step++) {
        const kind = below(12);
        if (kind < 4) {
          doc.history.undo();
        } else if (kind < 5) {
          doc.history.redo();
        } else if (kind < 7) {
          fail(doc);
        } else {
          doc.update((r) => {
            const arr = r.arr as any;
            const i = below(arr.length);
            if (kind === 7 || !arr.length) {
              arr.push({ l: [step] });
            } else if (kind === 8) {
              arr.delete(i);
            } else if (kind === 9) {
              arr[i] = { l: [step] };
            } else if (kind === 10 || !arr[i].l.length) {
              arr[i].l.push(step);
            } else {
              arr[i].l.delete(below(arr[i].l.length));
            }
          });
        }
        expect((doc.getRoot() as any).toJSON(), `seed=${seed}`).toBe(
          doc.toJSON(),
        );
      }
    }
  });
});
