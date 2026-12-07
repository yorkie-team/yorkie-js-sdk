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

import { TimeTicket } from '@yorkie-js/sdk/src/document/time/ticket';
import { CRDTRoot } from '@yorkie-js/sdk/src/document/crdt/root';
import { RGATreeSplitNodeID } from '@yorkie-js/sdk/src/document/crdt/rga_tree_split';
import {
  FlatAttrWrite,
  FlatStyleUndo,
} from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import { FlatView } from '@yorkie-js/sdk/src/document/crdt/flat_view';
import {
  ExecutionResult,
  Operation,
  OpSource,
} from '@yorkie-js/sdk/src/document/operation/operation';
import {
  findFlatTree,
  flatOpInfos,
} from '@yorkie-js/sdk/src/document/operation/flat_tree_edit_operation';

/**
 * `FlatTreeStyleOperation` writes attributes on one marker with
 * last-writer-wins. A `last` makes it a range write (see
 * `FlatStyleRegion`). Its reverse writes back the previous values; that of
 * a range write is expanded by the undo into one range write per piece of
 * the range (see `expandUndo`), as the markers of the range may have held
 * different values.
 */
export class FlatTreeStyleOperation extends Operation {
  private markerID: RGATreeSplitNodeID;
  private writes: Array<FlatAttrWrite>;
  private last?: RGATreeSplitNodeID;

  // `isPlaceholder` marks the reverse of a lasting edit (see
  // `FlatTreeEditOperation.setLasting`): it writes nothing and reverses to
  // itself. It is not encoded; only the local execution reads it.
  private isPlaceholder = false;

  // `undo`, on the reverse of a range write, is what the write changed on
  // each marker (see `expandUndo`). It is not encoded.
  private undo?: FlatStyleUndo;

  constructor(
    parentCreatedAt: TimeTicket,
    markerID: RGATreeSplitNodeID,
    writes: Array<FlatAttrWrite>,
    last?: RGATreeSplitNodeID,
    executedAt?: TimeTicket,
  ) {
    super(parentCreatedAt, executedAt);
    this.markerID = markerID;
    this.writes = writes;
    this.last = last;
  }

  /**
   * `create` creates a new instance of FlatTreeStyleOperation.
   */
  public static create(
    parentCreatedAt: TimeTicket,
    markerID: RGATreeSplitNodeID,
    writes: Array<FlatAttrWrite>,
    last?: RGATreeSplitNodeID,
    executedAt?: TimeTicket,
  ): FlatTreeStyleOperation {
    return new FlatTreeStyleOperation(
      parentCreatedAt,
      markerID,
      writes,
      last,
      executedAt,
    );
  }

  /**
   * `placeholder` is the reverse of a lasting edit: a style with no writes
   * on its first marker that reverses to itself.
   */
  public static placeholder(
    parentCreatedAt: TimeTicket,
    markerID: RGATreeSplitNodeID,
  ): FlatTreeStyleOperation {
    const op = new FlatTreeStyleOperation(parentCreatedAt, markerID, []);
    op.isPlaceholder = true;
    return op;
  }

  /**
   * `execute` executes this operation on the given `CRDTRoot`.
   */
  public execute(root: CRDTRoot, source: OpSource): ExecutionResult {
    const tree = findFlatTree(root, this.getParentCreatedAt());
    const before = FlatView.of(tree);
    const [prevs, pairs, grew] = tree.setAttrs(
      this.markerID,
      this.writes,
      this.getExecutedAt(),
      this.last,
    );
    for (const pair of pairs) {
      root.registerGCPair(pair);
    }
    root.acc(grew.live);
    root.accGC(grew.gc);
    const opInfos = flatOpInfos(root, tree, before, FlatView.of(tree));
    if (source === OpSource.Remote) {
      return { opInfos };
    }
    if (this.isPlaceholder) {
      return {
        opInfos,
        reverseOp: FlatTreeStyleOperation.placeholder(
          this.getParentCreatedAt(),
          this.markerID,
        ),
      };
    }
    if (!prevs.length) {
      return { opInfos };
    }
    if (!this.last) {
      return {
        opInfos,
        reverseOp: FlatTreeStyleOperation.create(
          this.getParentCreatedAt(),
          this.markerID,
          prevs[0].writes,
        ),
      };
    }
    const reverse = FlatTreeStyleOperation.create(
      this.getParentCreatedAt(),
      this.markerID,
      prevs[0].markerID.equals(this.markerID) ? prevs[0].writes : [],
      this.last,
    );
    reverse.undo = { ticket: this.getExecutedAt(), prevs };
    return { opInfos, reverseOp: reverse };
  }

  /**
   * `hasUndo` tells whether this is the reverse of a range write, which the
   * undo expands with `expandUndo` before it runs.
   */
  public hasUndo(): boolean {
    return !!this.undo;
  }

  /**
   * `expandUndo` returns the writes that undo the range write this reverses
   * (see `CRDTFlatTree.undoTargets`), unissued: each piece of the range gets
   * back its own previous value, as a range write up to the next piece so
   * that a copy a concurrent split makes of it gets the value too, and a
   * piece another write set since keeps its value. A single range write
   * cannot say that, so the undo sends these instead of this operation. Each
   * is a range write of its own, so its reverse is expanded the same way and
   * the redo is too.
   */
  public expandUndo(root: CRDTRoot): Array<FlatTreeStyleOperation> {
    const tree = findFlatTree(root, this.getParentCreatedAt());
    return tree
      .undoTargets(this.markerID, this.last, this.undo!)
      .map((t) =>
        FlatTreeStyleOperation.create(
          this.getParentCreatedAt(),
          t.markerID,
          t.writes,
          t.last,
        ),
      );
  }

  /**
   * `getEffectedCreatedAt` returns the creation time of the effected element.
   */
  public getEffectedCreatedAt(): TimeTicket {
    return this.getParentCreatedAt();
  }

  /**
   * `toTestString` returns a string containing the meta data.
   */
  public toTestString(): string {
    const parent = this.getParentCreatedAt().toTestString();
    return `${parent}.FLATSTYLE(${this.markerID.toTestString()},${JSON.stringify(this.writes)})`;
  }

  /**
   * `getMarkerID` returns the id of the marker this operation writes on.
   */
  public getMarkerID(): RGATreeSplitNodeID {
    return this.markerID;
  }

  /**
   * `getWrites` returns the attribute writes.
   */
  public getWrites(): Array<FlatAttrWrite> {
    return this.writes;
  }

  /**
   * `getLast` returns the end of a range write, or undefined for a write on
   * the marker alone.
   */
  public getLast(): RGATreeSplitNodeID | undefined {
    return this.last;
  }
}
