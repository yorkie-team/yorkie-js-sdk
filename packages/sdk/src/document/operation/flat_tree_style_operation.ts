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
import { FlatAttrWrite } from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import { FlatView } from '@yorkie-js/sdk/src/document/crdt/flat_view';
import {
  ExecutionResult,
  Operation,
  OpSource,
} from '@yorkie-js/sdk/src/document/operation/operation';
import {
  bookFlatSizeDelta,
  findFlatTree,
  flatOpInfos,
} from '@yorkie-js/sdk/src/document/operation/flat_tree_edit_operation';

/**
 * `FlatTreeStyleOperation` writes attributes on one marker with
 * last-writer-wins. A `last` makes it a range write (see
 * `FlatStyleRegion`). Its reverse writes back the previous values, over the
 * same range.
 */
export class FlatTreeStyleOperation extends Operation {
  private markerID: RGATreeSplitNodeID;
  private writes: Array<FlatAttrWrite>;
  private last?: RGATreeSplitNodeID;

  // `isPlaceholder` marks the reverse of a lasting edit (see
  // `FlatTreeEditOperation.setLasting`): it writes nothing and reverses to
  // itself. It is not encoded; only the local execution reads it.
  private isPlaceholder = false;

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
    const [prev, pairs] = tree.setAttrs(
      this.markerID,
      this.writes,
      this.getExecutedAt(),
      this.last,
    );
    for (const pair of pairs) {
      root.registerGCPair(pair);
    }
    bookFlatSizeDelta(root, tree);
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
    if (!prev.length) {
      return { opInfos };
    }
    return {
      opInfos,
      reverseOp: FlatTreeStyleOperation.create(
        this.getParentCreatedAt(),
        this.markerID,
        prev,
        this.last,
      ),
    };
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
