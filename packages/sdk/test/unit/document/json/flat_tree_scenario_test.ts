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

// Ports of scenarios in yorkie's pkg/document/flat_tree_test.go (at the
// commit this port follows).

import { describe, it, expect } from 'vitest';
import { Document } from '@yorkie-js/sdk/src/document/document';
import { FlatTree } from '@yorkie-js/sdk/src/yorkie';
import type { FlatTreeRule } from '@yorkie-js/sdk/src/document/crdt/flat_rules';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { ChangePack } from '@yorkie-js/sdk/src/document/change/change_pack';
import { Checkpoint } from '@yorkie-js/sdk/src/document/change/checkpoint';
import { InitialVersionVector } from '@yorkie-js/sdk/src/document/time/version_vector';
import { maxVectorOf } from '@yorkie-js/sdk/test/helper/helper';

type Doc = { f: FlatTree };

/**
 * `flatParas` is a root of paragraphs holding the given texts.
 */
function flatParas(...texts: Array<string>): any {
  return {
    type: 'root',
    children: texts.map((s) => ({
      type: 'p',
      children: [{ type: 'text', value: s }],
    })),
  };
}

/**
 * `deliverEncoded` sends the local changes of `from` to `to` through the
 * wire encoding, and acks them on `from` (Go's deliverEncoded).
 */
function deliverEncoded(from: Document<Doc>, to: Document<Doc>) {
  const pack = from.createChangePack();
  const decoded = converter.fromChangePack(converter.toChangePack(pack));
  to.applyChangePack(
    ChangePack.create(
      pack.getDocumentKey(),
      Checkpoint.of(0n, 0),
      false,
      decoded.getChanges(),
      InitialVersionVector,
    ),
  );
  from.applyChangePack(
    ChangePack.create(
      pack.getDocumentKey(),
      pack.getCheckpoint(),
      false,
      [],
      InitialVersionVector,
    ),
  );
}

const flatXML = (d: Document<Doc>) => d.getRoot().f.toXML();

describe('FlatTree scenarios', () => {
  // Go: TestFlatTreeUndoAfterGC
  it('undoes and redoes a removal after both replicas collect it', () => {
    const d1 = new Document<Doc>('flat-undo-gc');
    const d2 = new Document<Doc>('flat-undo-gc');
    d1.update((r) => {
      r.f = new FlatTree(flatParas('abc', 'def'));
    });
    deliverEncoded(d1, d2);
    d1.clearHistory();

    d1.update((r) => r.f.edit(2, 3, undefined, 0), 'remove b');
    deliverEncoded(d1, d2);
    expect(flatXML(d2)).toBe('<root><p>ac</p><p>def</p></root>');

    // every replica knows the removal: both collect it, leaving a ghost
    const vector = maxVectorOf([
      d1.getChangeID().getActorID(),
      d2.getChangeID().getActorID(),
    ]);
    expect(d1.garbageCollect(vector)).toBe(1);
    expect(d2.garbageCollect(vector)).toBe(1);

    d1.history.undo();
    deliverEncoded(d1, d2);
    expect(flatXML(d1)).toBe('<root><p>abc</p><p>def</p></root>');
    expect(flatXML(d2)).toBe('<root><p>abc</p><p>def</p></root>');

    d1.history.redo();
    deliverEncoded(d1, d2);
    expect(flatXML(d1)).toBe('<root><p>ac</p><p>def</p></root>');
    expect(flatXML(d2)).toBe('<root><p>ac</p><p>def</p></root>');
  });

  // Go: TestFlatTreeDeepenCost. Making a virtual node real writes one
  // marker however many real markers it holds (they are deepened, not
  // rewritten), and a replica receiving it builds the same view.
  it('writes one marker to make a virtual item real', () => {
    const rules: Array<FlatTreeRule> = [
      { nodeType: 'ul', content: 'li+', marks: '', group: '' },
      { nodeType: 'li', content: '(p | ul)+', marks: '', group: '' },
      { nodeType: 'img', content: '', marks: '', group: '' },
    ];
    const n = 2000;
    const p = {
      type: 'p',
      children: [
        { type: 'text', value: 'y' },
        ...Array.from({ length: n }, () => ({ type: 'img', children: [] })),
      ],
    };
    // a paragraph in a list without an item: the virtual item holds it
    const init = { type: 'root', children: [{ type: 'ul', children: [p] }] };
    const d1 = new Document<Doc>('deepen-cost');
    const d2 = new Document<Doc>('deepen-cost');
    d1.update((r) => {
      r.f = new FlatTree(init as any, { rules });
    });
    deliverEncoded(d1, d2);
    d1.update((r) => r.f.style(1, 2, { k: 'v' }));

    const pb = converter.toChangePack(d1.createChangePack());
    let markers = 0;
    for (const c of pb.changes) {
      for (const op of c.operations) {
        if (op.body.case === 'flatTreeEdit') {
          markers += op.body.value.content?.tokens.length ?? 0;
        }
      }
    }
    expect(markers, 'one marker for the item, none rewritten inside').toBe(1);
    deliverEncoded(d1, d2);
    expect(flatXML(d2)).toBe(flatXML(d1));
    expect(flatXML(d2)).toContain('<ul><li k="v"><p>y<img></img>');
  });
});
