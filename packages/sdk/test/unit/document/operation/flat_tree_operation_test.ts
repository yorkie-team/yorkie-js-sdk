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

// A port of yorkie's pkg/document/operations/flat_tree_test.go.

import { describe, it, expect, vi } from 'vitest';
import {
  InitialTimeTicket,
  TimeTicket,
} from '@yorkie-js/sdk/src/document/time/ticket';
import { VersionVector } from '@yorkie-js/sdk/src/document/time/version_vector';
import {
  RGATreeSplit,
  RGATreeSplitNodeID,
  RGATreeSplitPos,
} from '@yorkie-js/sdk/src/document/crdt/rga_tree_split';
import {
  CRDTFlatTree,
  FlatMarker,
  FlatRestoreSpan,
  FlatToken,
  FlatTokens,
} from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import { FlatTextType } from '@yorkie-js/sdk/src/document/crdt/flat_rules';
import { CRDTObject } from '@yorkie-js/sdk/src/document/crdt/object';
import { CRDTRoot } from '@yorkie-js/sdk/src/document/crdt/root';
import { OpSource } from '@yorkie-js/sdk/src/document/operation/operation';
import { FlatTreeEditOperation } from '@yorkie-js/sdk/src/document/operation/flat_tree_edit_operation';
import { FlatTreeStyleOperation } from '@yorkie-js/sdk/src/document/operation/flat_tree_style_operation';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';
import type { DocSize } from '@yorkie-js/sdk/src/util/resource';

const actor = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const tick = (lamport: number) => TimeTicket.of(BigInt(lamport), 0, actor);

/**
 * `newFlatTreeTestRoot` builds a root holding a FlatTree under key "t" with
 * <root><p>abc</p><p>def</p></root>: tokens p, text, a, b, c, p, text, d,
 * e, f as one insertion.
 */
function newFlatTreeTestRoot(): [CRDTRoot, CRDTFlatTree] {
  const tokens: Array<FlatToken> = [];
  for (const s of ['abc', 'def']) {
    tokens.push(new FlatMarker('p', 1), new FlatMarker(FlatTextType, 2));
    for (const ch of s) {
      tokens.push(ch);
    }
  }
  const createdAt = TimeTicket.of(1n, 1, actor);
  const tree = CRDTFlatTree.create(createdAt, tokens, 'root');
  const obj = CRDTObject.create(InitialTimeTicket);
  obj.set('t', tree, createdAt);
  const root = new CRDTRoot(obj);
  expect(tree.toXML()).toBe('<root><p>abc</p><p>def</p></root>');
  return [root, tree];
}

/**
 * `sizeOf` copies a document size: the root keeps changing its own.
 */
function sizeOf(root: CRDTRoot): DocSize {
  const s = root.getDocSize();
  return { live: { ...s.live }, gc: { ...s.gc } };
}

/**
 * `expectRebuiltSize` checks that root's document size is the one a root
 * rebuilt from a copy of its content computes.
 */
function expectRebuiltSize(root: CRDTRoot) {
  expect(sizeOf(root.deepcopy())).toEqual(sizeOf(root));
}

/**
 * `vectorOf` is a version vector holding the actor at the given lamport.
 */
function vectorOf(lamport: number): VersionVector {
  const vv = new VersionVector();
  vv.set(actor, BigInt(lamport));
  return vv;
}

describe('TestFlatTreeEdit', () => {
  it('an undo after GC revives the removed tokens in place', () => {
    const [root, tree] = newFlatTreeTestRoot();
    const head = RGATreeSplitNodeID.of(TimeTicket.of(1n, 1, actor), 0);

    // remove "bc"
    const edit = FlatTreeEditOperation.create(
      tree.getCreatedAt(),
      RGATreeSplitPos.of(head, 3),
      RGATreeSplitPos.of(head, 5),
      undefined,
      tick(2),
    );
    let res = edit.execute(root, OpSource.Local);
    // Go checks res.Observable; JS reports what it observed as op infos.
    expect(res.opInfos.length).toBeGreaterThan(0);
    expect(tree.toXML()).toBe('<root><p>a</p><p>def</p></root>');
    expect(res.reverseOp).toBeInstanceOf(FlatTreeEditOperation);
    const reverse = res.reverseOp as FlatTreeEditOperation;
    expect(reverse.getRestoreMode()).toBe('restore');

    // every replica knows the removal: GC strips it to a ghost
    const purged = root.garbageCollect(vectorOf(2));
    expect(purged).toBe(1);
    expect(reverse.getRestoreSpans()![0].value.toString()).toBe('bc');
    expectRebuiltSize(root);

    reverse.setExecutedAt(tick(3));
    res = reverse.execute(root, OpSource.UndoRedo);
    expect(res.opInfos.length).toBeGreaterThan(0);
    expect(tree.toXML()).toBe('<root><p>abc</p><p>def</p></root>');
    expectRebuiltSize(root);

    // and the redo removes it again
    expect(res.reverseOp).toBeInstanceOf(FlatTreeEditOperation);
    const redo = res.reverseOp as FlatTreeEditOperation;
    expect(redo.getRestoreMode()).toBe('retombstone');
    redo.setExecutedAt(tick(4));
    redo.execute(root, OpSource.UndoRedo);
    expect(tree.toXML()).toBe('<root><p>a</p><p>def</p></root>');
  });

  it('a restore that fails still accounts for the re-removal', () => {
    const [root, tree] = newFlatTreeTestRoot();
    const head = RGATreeSplitNodeID.of(TimeTicket.of(1n, 1, actor), 0);

    // replace "bc" with "X": the undo re-removes X and revives bc
    const edit = FlatTreeEditOperation.create(
      tree.getCreatedAt(),
      RGATreeSplitPos.of(head, 3),
      RGATreeSplitPos.of(head, 5),
      new FlatTokens(['X']),
      tick(2),
    );
    const reverse = edit.execute(root, OpSource.Local)
      .reverseOp as FlatTreeEditOperation;
    expect(tree.toXML()).toBe('<root><p>aX</p><p>def</p></root>');
    expect(reverse.getRetombstoneSpans()?.length).toBeGreaterThan(0);

    const spy = vi
      .spyOn(CRDTFlatTree.prototype, 'restoreValidated')
      .mockImplementation(() => {
        throw new Error('restore failed');
      });
    try {
      reverse.setExecutedAt(tick(3));
      expect(() => reverse.execute(root, OpSource.UndoRedo)).toThrow(
        'restore failed',
      );
    } finally {
      spy.mockRestore();
    }
    expect(tree.toXML()).toBe('<root><p>a</p><p>def</p></root>');
    expectRebuiltSize(root);
  });

  it('a restore that fails after its loop is accounted and rebuilt', () => {
    const [root, tree] = newFlatTreeTestRoot();
    const head = RGATreeSplitNodeID.of(TimeTicket.of(1n, 1, actor), 0);
    // remove "bc", then undo it: the restore revives the tokens, then fails
    // to locate what it revived
    const edit = FlatTreeEditOperation.create(
      tree.getCreatedAt(),
      RGATreeSplitPos.of(head, 3),
      RGATreeSplitPos.of(head, 5),
      undefined,
      tick(2),
    );
    const reverse = edit.execute(root, OpSource.Local)
      .reverseOp as FlatTreeEditOperation;
    expect(tree.toXML()).toBe('<root><p>a</p><p>def</p></root>');

    let inRestore = false;
    const restore = RGATreeSplit.prototype.restoreValidated;
    const find = RGATreeSplit.prototype.findIndexesFromRange;
    const spies = [
      vi
        .spyOn(RGATreeSplit.prototype, 'restoreValidated')
        .mockImplementation(function (this: any, ...args: Array<any>) {
          inRestore = true;
          try {
            return (restore as any).apply(this, args);
          } finally {
            inRestore = false;
          }
        }),
      vi
        .spyOn(RGATreeSplit.prototype, 'findIndexesFromRange')
        .mockImplementation(function (this: any, ...args: Array<any>) {
          if (inRestore) {
            throw new Error('no index');
          }
          return (find as any).apply(this, args);
        }),
    ];
    try {
      reverse.setExecutedAt(tick(3));
      expect(() => reverse.execute(root, OpSource.UndoRedo)).toThrow();
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
    // the tokens came back: the view shows them and the size counts them
    expect(tree.toXML()).toBe('<root><p>abc</p><p>def</p></root>');
    expectRebuiltSize(root);
  });

  it('a restore no honest undo sends is reported locally, skipped on replay', () => {
    const [root, tree] = newFlatTreeTestRoot();
    const head = RGATreeSplitNodeID.of(TimeTicket.of(1n, 1, actor), 0);
    const edit = FlatTreeEditOperation.create(
      tree.getCreatedAt(),
      RGATreeSplitPos.of(head, 3),
      RGATreeSplitPos.of(head, 5),
      undefined,
      tick(2),
    );
    const reverse = edit.execute(root, OpSource.Local)
      .reverseOp as FlatTreeEditOperation;
    reverse.getRestoreSpans()![0].value.tokens[0] = new FlatMarker('p', 1);
    reverse.setExecutedAt(tick(3));
    const before = sizeOf(root);

    expect(() => reverse.execute(root, OpSource.UndoRedo)).toThrow(
      'invalid restore span value',
    );
    const result = reverse.execute(root, OpSource.Remote);
    expect(result.opInfos).toEqual([]);
    expect(tree.toXML()).toBe('<root><p>a</p><p>def</p></root>');
    expect(sizeOf(root)).toEqual(before);
  });

  it('a restore identity the change cannot know is refused', () => {
    const [root, tree] = newFlatTreeTestRoot();
    const other = 'bbbbbbbbbbbbbbbbbbbbbbbb';
    const span: FlatRestoreSpan = {
      createdAt: TimeTicket.of(9n, 0, other),
      start: 0,
      end: 1,
      value: new FlatTokens(['x']),
    };
    // Go passes no positions; the JS operation takes them, so it gets the
    // head of the tree, which the restore does not read.
    const pos = RGATreeSplitPos.of(
      RGATreeSplitNodeID.of(tree.getCreatedAt(), 0),
      0,
    );
    const edit = FlatTreeEditOperation.create(
      tree.getCreatedAt(),
      pos,
      pos,
      undefined,
      tick(2),
      [span],
      'restore',
    );
    let err: unknown;
    try {
      edit.execute(root, OpSource.Remote, vectorOf(2));
    } catch (e) {
      err = e;
    }
    // Go: ErrorIs(err, ErrUnknownRestoreIdentity); JS has no separate
    // error, so the code and the message stand in for it.
    expect(err).toBeInstanceOf(YorkieError);
    expect((err as YorkieError).code).toBe(Code.ErrInvalidArgument);
    expect((err as YorkieError).message).toBe(
      'restore span identity is not causally known',
    );
  });
});

describe('TestFlatTreeStyle', () => {
  it('a range write waits in GC and its reverse writes the previous value back', () => {
    const [root, tree] = newFlatTreeTestRoot();
    const created = TimeTicket.of(1n, 1, actor);
    const marker = RGATreeSplitNodeID.of(created, 0);
    const last = RGATreeSplitNodeID.of(created, 4);

    const style = FlatTreeStyleOperation.create(
      tree.getCreatedAt(),
      marker,
      [{ key: 'k', value: 'v', removed: false }],
      last,
      tick(2),
    );
    const res = style.execute(root, OpSource.Local);
    expect(tree.toXML()).toBe('<root><p k="v">abc</p><p>def</p></root>');
    // the range write waits in GC
    expect(root.getGarbageLen()).toBe(1);
    const before = sizeOf(root).live;

    // the range write is dropped once every replica knows it, and the
    // marker's size shrinks with it
    root.garbageCollect(vectorOf(2));
    expect(root.getGarbageLen()).toBe(0);
    expect(tree.findMarker(marker)!.pending).toEqual([]);
    const after = sizeOf(root).live;
    expect(after.data + after.meta).toBeLessThan(before.data + before.meta);
    expectRebuiltSize(root);

    // the reverse writes back the previous value over the same range
    expect(res.reverseOp).toBeInstanceOf(FlatTreeStyleOperation);
    const reverse = res.reverseOp as FlatTreeStyleOperation;
    expect(reverse.getLast()).toEqual(last);
    expect(reverse.hasUndo()).toBe(true);
    reverse.setExecutedAt(tick(3));
    reverse.execute(root, OpSource.UndoRedo);
    expect(tree.toXML()).toBe('<root><p>abc</p><p>def</p></root>');
  });
});

describe('TestFlatTreeStyleReversePerMarker', () => {
  const created = TimeTicket.of(1n, 1, actor);
  const first = RGATreeSplitNodeID.of(created, 0);
  const second = RGATreeSplitNodeID.of(created, 5);
  const last = RGATreeSplitNodeID.of(created, 9);

  // the second paragraph is a piece of the first, with a value of its own
  const setup = (): [CRDTRoot, CRDTFlatTree] => {
    const [root, tree] = newFlatTreeTestRoot();
    tree.findMarker(first)!.set('a', '1', false, tick(2));
    tree.findMarker(second)!.set('a', '2', false, tick(3));
    tree.findMarker(second)!.splitOf = first;
    return [root, tree];
  };

  it('each marker gets its own value back', () => {
    const [root, tree] = setup();
    const style = FlatTreeStyleOperation.create(
      tree.getCreatedAt(),
      first,
      [{ key: 'a', value: '3', removed: false }],
      last,
      tick(4),
    );
    const res = style.execute(root, OpSource.Local);
    expect(tree.toXML()).toBe('<root><p a="3">abc</p><p a="3">def</p></root>');
    const reverse = res.reverseOp as FlatTreeStyleOperation;
    const reverses = reverse.expandUndo(root);
    expect(reverses.length).toBe(2);
    // each a range up to the next piece, the last one up to the style's
    expect(reverses[0].getLast()?.equals(second)).toBe(true);
    expect(reverses[1].getLast()?.equals(last)).toBe(true);
    reverses.forEach((r, i) => {
      r.setExecutedAt(tick(5 + i));
      r.execute(root, OpSource.UndoRedo);
    });
    expect(tree.toXML()).toBe('<root><p a="1">abc</p><p a="2">def</p></root>');
  });

  it('a write that changed only a piece still has a reverse', () => {
    const [root, tree] = setup();
    tree.findMarker(first)!.set('a', '9', false, tick(10));
    const style = FlatTreeStyleOperation.create(
      tree.getCreatedAt(),
      first,
      [{ key: 'a', value: '3', removed: false }],
      last,
      tick(4),
    );
    const res = style.execute(root, OpSource.Local);
    expect(tree.toXML()).toBe('<root><p a="9">abc</p><p a="3">def</p></root>');
    const reverse = res.reverseOp as FlatTreeStyleOperation;
    const reverses = reverse.expandUndo(root);
    expect(reverses.length).toBe(1);
    expect(reverses[0].getMarkerID().equals(second)).toBe(true);
    reverses[0].setExecutedAt(tick(11));
    reverses[0].execute(root, OpSource.UndoRedo);
    expect(tree.toXML()).toBe('<root><p a="9">abc</p><p a="2">def</p></root>');
  });
});
