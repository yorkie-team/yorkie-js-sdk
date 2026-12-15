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

// The owners of dead position slots. Ported from Go's
// pkg/document/crdt/rga_tree_list_link_internal_test.go.

import { describe, it, expect } from 'vitest';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { CRDTArray } from '@yorkie-js/sdk/src/document/crdt/array';
import { CRDTObject } from '@yorkie-js/sdk/src/document/crdt/object';
import { Primitive } from '@yorkie-js/sdk/src/document/crdt/primitive';
import { RGATreeList } from '@yorkie-js/sdk/src/document/crdt/rga_tree_list';
import {
  InitialTimeTicket,
  TimeTicket,
} from '@yorkie-js/sdk/src/document/time/ticket';

function tk(lamport: number, actor = 1): TimeTicket {
  return TimeTicket.of(BigInt(lamport), 0, String(actor).padStart(24, '0'));
}

// owners maps every dead slot to the element it belongs to, checking that the
// element lists exactly the slots that name it.
function owners(list: RGATreeList): Map<string, string> {
  const out = new Map<string, string>();
  for (const node of list.allNodes()) {
    const entry = node.getElementEntry();
    if (entry) {
      for (const slot of entry.deadSlots ?? []) {
        expect(slot.getOwner()).toBe(entry);
      }
      continue;
    }
    const owner = node.getOwner();
    if (owner) {
      expect(owner.deadSlots!.has(node)).toBe(true);
    }
    out.set(
      node.getPositionCreatedAt().toTestString(),
      owner?.elem.getCreatedAt().toTestString() ?? 'unowned',
    );
  }
  return out;
}

// movedList returns [1, 2] after 1 moved three times, the second of which
// lost to the third, and 2 moved once.
function movedList(): RGATreeList {
  const list = RGATreeList.create();
  list.insert(Primitive.of(1, tk(1)));
  list.insert(Primitive.of(2, tk(2)));
  list.moveAfter(tk(2), tk(1), tk(3));
  list.moveAfter(InitialTimeTicket, tk(1), tk(5));
  list.moveAfter(tk(2), tk(1), tk(4, 2));
  list.moveAfter(tk(5), tk(2), tk(6));
  return list;
}

const movedOwners = new Map(
  [
    [tk(1), tk(1)],
    [tk(3), tk(1)],
    [tk(4, 2), tk(1)],
    [tk(2), tk(2)],
  ].map(([slot, elem]) => [slot.toTestString(), elem.toTestString()]),
);

describe('RGATreeList dead slot owners', () => {
  // An element moved k times leaves k-1 dead slots, each removed by the move
  // that created the next one, so every slot reaches its owner only through
  // the rest of the chain. Walking the chain again from each slot is
  // quadratic, and walking it recursively overflows the stack.
  it('links a long chain in linear time', () => {
    const k = 16000;
    const list = RGATreeList.create();
    for (let i = 1; i < k; i++) {
      list.addDeadPosition(tk(i + 1), tk(i + 2));
    }
    list.addMovedElement(Primitive.of(1, tk(1)), tk(k + 1), tk(k + 1));

    const start = performance.now();
    list.linkDeadSlots();
    const took = performance.now() - start;

    const entry = list.getByID(tk(1))!.getElementEntry()!;
    const slots = [...entry.deadSlots!];
    expect(slots).toHaveLength(k - 1);
    for (const [i, slot] of slots.entries()) {
      if (
        slot.getPositionCreatedAt().getLamport() !== BigInt(i + 2) ||
        slot.getOwner() !== entry
      ) {
        expect.fail(`dead slot ${i} is out of order or unowned`);
      }
    }
    expect(took, `linking took ${took}ms`).toBeLessThan(1000);
  });

  it('leaves a removedAt cycle unowned', () => {
    const list = RGATreeList.create();
    list.addDeadPosition(tk(2), tk(3));
    list.addDeadPosition(tk(3), tk(4));
    list.addDeadPosition(tk(4), tk(2));
    list.addDeadPosition(tk(5), tk(3));
    list.addDeadPosition(tk(7), tk(7));
    list.addMovedElement(Primitive.of(1, tk(1)), tk(6), tk(6));

    list.linkDeadSlots();
    expect(new Set(owners(list).values())).toEqual(new Set(['unowned']));
    expect(list.getByID(tk(1))!.getElementEntry()!.deadSlots).toBeUndefined();
  });

  it('tracks owners through moves and purges', () => {
    const list = movedList();
    expect(owners(list)).toEqual(movedOwners);

    // A purged slot leaves its owner's list.
    const entry = list.getByID(tk(1))!.getElementEntry()!;
    for (const slot of [...entry.deadSlots!]) {
      list.purge(slot);
      expect(entry.deadSlots!.has(slot)).toBe(false);
      expect(slot.getOwner()).toBeUndefined();
      owners(list);
    }
    expect(entry.deadSlots!.size).toBe(0);
  });

  it('survives a deep copy and a snapshot', () => {
    const arr = new CRDTArray(tk(1, 9), movedList());
    expect(owners(arr.deepcopy().getRGATreeList())).toEqual(movedOwners);

    const root = CRDTObject.create(InitialTimeTicket);
    root.set('arr', arr, tk(1, 9));
    const restored = converter.bytesToObject(converter.objectToBytes(root));
    const restoredArr = restored.get('arr') as CRDTArray;
    expect(owners(restoredArr.getRGATreeList())).toEqual(movedOwners);
  });

  // The slot of move 3 was removed by move 5. Once the slot of move 5 is
  // purged, a snapshot cannot tell whose slot it is, and a deep copy can.
  it('leaves a slot unowned when its chain was purged', () => {
    const list = RGATreeList.create();
    list.insert(Primitive.of(1, tk(1)));
    list.moveAfter(InitialTimeTicket, tk(1), tk(3));
    list.moveAfter(InitialTimeTicket, tk(1), tk(5));
    list.moveAfter(InitialTimeTicket, tk(1), tk(7));
    const purged = list
      .allNodes()
      .find((n) => n.getPositionCreatedAt().equals(tk(5)))!;
    list.purge(purged);

    const arr = new CRDTArray(tk(1, 9), list);
    const slot = tk(3).toTestString();
    const elem = tk(1).toTestString();
    expect(owners(arr.deepcopy().getRGATreeList()).get(slot)).toBe(elem);

    const root = CRDTObject.create(InitialTimeTicket);
    root.set('arr', arr, tk(1, 9));
    const restored = converter.bytesToObject(converter.objectToBytes(root));
    const restoredArr = restored.get('arr') as CRDTArray;
    expect(owners(restoredArr.getRGATreeList()).get(slot)).toBe('unowned');
  });
});

describe('RGATreeList.setAnchor', () => {
  const anchor = (list: RGATreeList, executedAt: TimeTicket) =>
    list.setAnchor(tk(1), executedAt).toTestString();

  it('names the newest slot of the element', () => {
    const list = RGATreeList.create();
    list.insert(Primitive.of(1, tk(1)));
    expect(anchor(list, tk(9))).toBe(tk(1).toTestString());
    list.moveAfter(InitialTimeTicket, tk(1), tk(3));
    expect(anchor(list, tk(9))).toBe(tk(3).toTestString());
    // A move that lost the register leaves an older slot.
    list.moveAfter(InitialTimeTicket, tk(1), tk(2, 2));
    expect(anchor(list, tk(9))).toBe(tk(3).toTestString());
  });

  it('skips slots made by the same change', () => {
    const list = RGATreeList.create();
    list.insert(Primitive.of(1, tk(1)));
    list.moveAfter(InitialTimeTicket, tk(1), tk(3));
    list.moveAfter(InitialTimeTicket, tk(1), tk(5));
    expect(anchor(list, tk(5))).toBe(tk(3).toTestString());
    // Same lamport, another actor: not the same change.
    expect(anchor(list, tk(5, 2))).toBe(tk(5).toTestString());
  });

  it('keeps the first slot when the change made every slot', () => {
    const list = RGATreeList.create();
    list.insert(Primitive.of(1, tk(1)));
    list.moveAfter(
      InitialTimeTicket,
      tk(1),
      TimeTicket.of(1n, 1, tk(1).getActorID()),
    );
    const set = TimeTicket.of(1n, 2, tk(1).getActorID());
    expect(anchor(list, set)).toBe(tk(1).toTestString());
  });
});
