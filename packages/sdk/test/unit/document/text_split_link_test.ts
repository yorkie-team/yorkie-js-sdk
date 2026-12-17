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

// A port of Go's pkg/document/text_split_link_test.go.

import { describe, it, assert } from 'vitest';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { CRDTObject } from '@yorkie-js/sdk/src/document/crdt/object';
import { ElementRHT } from '@yorkie-js/sdk/src/document/crdt/element_rht';
import {
  RGATreeSplit,
  RGATreeSplitNode,
  RGATreeSplitNodeID,
  RGATreeSplitPos,
} from '@yorkie-js/sdk/src/document/crdt/rga_tree_split';
import { CRDTText, CRDTTextValue } from '@yorkie-js/sdk/src/document/crdt/text';
import { InitialActorID } from '@yorkie-js/sdk/src/document/time/actor_id';
import {
  InitialTimeTicket,
  TimeTicket,
} from '@yorkie-js/sdk/src/document/time/ticket';

const ticket = (lamport: number, delimiter: number) =>
  TimeTicket.of(BigInt(lamport), delimiter, InitialActorID);

/**
 * `piecesInOrder` returns a text that holds "XYZ" split into its characters, in
 * the given order.
 */
function piecesInOrder(order: Array<number>): CRDTText {
  const nodes = ['X', 'Y', 'Z'].map((c, i) =>
    RGATreeSplitNode.create(
      RGATreeSplitNodeID.of(ticket(1, 1), i),
      CRDTTextValue.create(c),
    ),
  );
  const split = new RGATreeSplit<CRDTTextValue>();
  let prev = split.getHead();
  for (const i of order) {
    prev = split.insertAfter(prev, nodes[i]);
  }
  nodes[1].setInsPrev(nodes[0]);
  nodes[2].setInsPrev(nodes[1]);
  return new CRDTText(split, ticket(1, 0));
}

/**
 * `pieces` writes out every piece with the one it is linked to.
 */
function pieces(text: CRDTText): Array<string> {
  return [...text.getRGATreeSplit()].map((node) => {
    const link = node.getInsPrev() && node.getInsPrevID().toTestString();
    const value = node.getValue().getContent();
    return `${node.getID().toTestString()} "${value}" after ${link ?? 'none'}`;
  });
}

// A piece can stand before the one it was split from: an undo can bring a
// purged piece back behind a later piece of its insertion. A copy and a
// snapshot of such a text used to drop the link, or to link the piece to
// another one, because they looked for it among the pieces read so far.
describe('links between the pieces of one insertion', () => {
  for (const [name, order] of [
    ['no earlier piece before it', [1, 2, 0]],
    ['another earlier piece before it', [0, 2, 1]],
    ['in order', [0, 1, 2]],
  ] as Array<[string, Array<number>]>) {
    const check = (copy: (text: CRDTText) => CRDTText) => {
      const text = piecesInOrder(order);
      const other = copy(text);
      assert.deepEqual(pieces(other), pieces(text));

      // Type at the end of every piece. This follows the link.
      let at = 100;
      for (const node of [...text.getRGATreeSplit()]) {
        const pos = RGATreeSplitPos.of(node.getID(), node.getContentLength());
        at += 1;
        for (const x of [text, other]) {
          x.edit([pos, pos], '!', ticket(at, 1));
        }
      }
      assert.deepEqual(pieces(other), pieces(text));
    };

    it(`are kept by a copy: ${name}`, () => {
      check((text) => text.deepcopy());
    });

    it(`are kept by a snapshot: ${name}`, () => {
      check((text) => {
        const root = new CRDTObject(InitialTimeTicket, ElementRHT.create());
        root.set('t', text, ticket(1, 0));
        const bytes = converter.objectToBytes(root);
        return converter.bytesToObject(bytes).get('t') as CRDTText;
      });
    });
  }
});
