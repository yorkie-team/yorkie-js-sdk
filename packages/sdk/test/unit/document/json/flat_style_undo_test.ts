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

// A port of yorkie's pkg/document/flat_style_undo_test.go.

import { describe, it, expect } from 'vitest';
import { Document } from '@yorkie-js/sdk/src/document/document';
import { FlatTree } from '@yorkie-js/sdk/src/yorkie';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { ChangePack } from '@yorkie-js/sdk/src/document/change/change_pack';
import { Checkpoint } from '@yorkie-js/sdk/src/document/change/checkpoint';
import { InitialVersionVector } from '@yorkie-js/sdk/src/document/time/version_vector';

type Doc = { f: FlatTree };

const actorA = '000000000000000000000001';
const actorB = '000000000000000000000002';

/**
 * `broadcast` sends the local changes of `from` to every other document
 * through the wire encoding, then acknowledges them on `from`.
 */
function broadcast(from: Document<Doc>, ...tos: Array<Document<Doc>>) {
  const pack = from.createChangePack();
  const pb = converter.toChangePack(pack);
  for (const to of tos) {
    to.applyChangePack(
      ChangePack.create(
        pack.getDocumentKey(),
        Checkpoint.of(0n, 0),
        false,
        converter.fromChangePack(pb).getChanges(),
        InitialVersionVector,
      ),
    );
  }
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

describe('FlatTree range style undo', () => {
  // The undo of a range style puts back each piece it reached as that
  // piece was, not the start marker's previous value on every piece.
  it('undoes each piece of the range on its own', () => {
    const d1 = new Document<Doc>('range-style-undo');
    const d2 = new Document<Doc>('range-style-undo');
    d1.setActor(actorA);
    d2.setActor(actorB);
    d1.update((r) => {
      r.f = new FlatTree({
        type: 'root',
        children: [
          {
            type: 'p',
            attributes: { a: '1' },
            children: [{ type: 'text', value: 'abcd' }],
          },
        ],
      } as any);
    });
    broadcast(d1, d2);
    d1.clearHistory();

    // d2 splits p and styles the second piece; d1, not knowing it, styles
    // p over its whole range, which reaches the piece when the split
    // arrives. d2's style is the later one.
    d2.update((r) => r.f.edit(3, 3, undefined, 1));
    d2.update((r) => r.f.style(4, 5, { a: '2' }));
    d1.update((r) => r.f.style(0, 1, { a: '3' }));
    broadcast(d1, d2);
    broadcast(d2, d1);
    let want = '<root><p a="3">ab</p><p a="2">cd</p></root>';
    expect(flatXML(d1)).toBe(want);
    expect(flatXML(d2)).toBe(want);

    d1.history.undo();
    broadcast(d1, d2);
    want = '<root><p a="1">ab</p><p a="2">cd</p></root>';
    expect(flatXML(d1)).toBe(want);
    expect(flatXML(d2)).toBe(want);

    d1.history.redo();
    broadcast(d1, d2);
    want = '<root><p a="3">ab</p><p a="2">cd</p></root>';
    expect(flatXML(d1)).toBe(want);
    expect(flatXML(d2)).toBe(want);
  });

  // The undo of a range style reaches a piece another replica splits off
  // concurrently, as the style itself did: the copy holds the style, and
  // the undo of the piece it was split from takes it back on both.
  it('reaches a piece split off concurrently', () => {
    const d1 = new Document<Doc>('range-style-undo-split');
    const d2 = new Document<Doc>('range-style-undo-split');
    d1.setActor(actorA);
    d2.setActor(actorB);
    d1.update((r) => {
      r.f = new FlatTree({
        type: 'root',
        children: [{ type: 'p', children: [{ type: 'text', value: 'abcd' }] }],
      } as any);
    });
    broadcast(d1, d2);
    d1.clearHistory();

    d1.update((r) => r.f.style(0, 1, { bold: 'true' }));
    broadcast(d1, d2);

    // d2 splits the paragraph while d1 undoes the style
    d2.update((r) => r.f.edit(3, 3, undefined, 1));
    d1.history.undo();
    broadcast(d1, d2);
    broadcast(d2, d1);
    let want = '<root><p>ab</p><p>cd</p></root>';
    expect(flatXML(d1)).toBe(want);
    expect(flatXML(d2)).toBe(want);

    // the redo writes the style back over the same range, the copy too
    d1.history.redo();
    broadcast(d1, d2);
    want = '<root><p bold="true">ab</p><p bold="true">cd</p></root>';
    expect(flatXML(d1)).toBe(want);
    expect(flatXML(d2)).toBe(want);
  });
});
