/*
 * Copyright 2020 The Yorkie Authors. All rights reserved.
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
import { CRDTArray } from '@yorkie-js/sdk/src/document/crdt/array';
import {
  Operation,
  ExecutionResult,
} from '@yorkie-js/sdk/src/document/operation/operation';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';

/**
 * `MoveOperation` is an operation representing moving an element to
 * an Array.
 */
export class MoveOperation extends Operation {
  private prevCreatedAt: TimeTicket;
  private createdAt: TimeTicket;
  // The slot the element held when the operation this one reverses ran. It is
  // local: peers get only the place this operation puts the element in.
  private restoredSlot?: TimeTicket;

  constructor(
    parentCreatedAt: TimeTicket,
    prevCreatedAt: TimeTicket,
    createdAt: TimeTicket,
    executedAt?: TimeTicket,
  ) {
    super(parentCreatedAt, executedAt);
    this.prevCreatedAt = prevCreatedAt;
    this.createdAt = createdAt;
  }

  /**
   * `create` creates a new instance of MoveOperation.
   */
  public static create(
    parentCreatedAt: TimeTicket,
    prevCreatedAt: TimeTicket,
    createdAt: TimeTicket,
    executedAt?: TimeTicket,
  ): MoveOperation {
    return new MoveOperation(
      parentCreatedAt,
      prevCreatedAt,
      createdAt,
      executedAt,
    );
  }

  /**
   * `execute` executes this operation on the given `CRDTRoot`.
   */
  public execute(root: CRDTRoot): ExecutionResult | undefined {
    const ctx = root.getHistoryContext();
    const parentObject = root.findByCreatedAt(this.getParentCreatedAt());
    if (!parentObject) {
      // An undo or a redo skips an array this replica collected.
      if (ctx) {
        return;
      }
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `fail to find ${this.getParentCreatedAt()}`,
      );
    }
    if (!(parentObject instanceof CRDTArray)) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `fail to execute, only array can execute move`,
      );
    }
    const array = parentObject as CRDTArray;

    // An undo or a redo must not name what a peer may have collected
    // (`HistoryContext`). It skips a target this replica collected, declines
    // one that a peer may have collected, and resolves such an anchor to the
    // place it stood. The clone runs first and rewrites the anchor, so the
    // root names the same slot.
    let anchor: TimeTicket | undefined;
    if (ctx) {
      if (!array.holdsElement(this.createdAt)) {
        return;
      }
      if (root.removedInReplay(array.getByID(this.createdAt)!)) {
        return {
          opInfos: [],
          reverseOp: this.toReverseOperation(array),
          declined: true,
        };
      }
      const resolved = array.resolveHistoryAnchor(
        this.prevCreatedAt,
        ctx,
        false,
      );
      if (!resolved) {
        return;
      }
      if (!resolved.equals(this.prevCreatedAt)) {
        anchor = this.prevCreatedAt;
        this.prevCreatedAt = resolved;
      }
    }

    const reverseOp = this.toReverseOperation(array);

    const previousIndex = Number(array.subPathOf(this.createdAt));
    const { deadNode, movedDiff } = array.moveAfter(
      this.prevCreatedAt,
      this.createdAt,
      this.getExecutedAt(),
    );
    if (anchor) {
      ctx!.recordPlacement(anchor, this.getExecutedAt());
    }

    // The `movedAt` stamp is part of the moved element's size; see
    // `CRDTRoot.accMovedElement` for why it cannot simply go to live.
    root.accMovedElement(root.findByCreatedAt(this.createdAt)!, movedDiff);

    if (deadNode) {
      // See `json/array.ts`: a dead position node was never in live.
      root.registerGCPair({
        parent: array.getRGATreeList(),
        child: deadNode,
        gcOnlySize: deadNode.getDataSize(),
      });
    }

    const index = Number(array.subPathOf(this.createdAt));
    return {
      opInfos: [
        {
          type: 'move',
          path: root.createPath(this.getParentCreatedAt()),
          index,
          previousIndex,
        },
      ],
      reverseOp,
    };
  }

  private toReverseOperation(array: CRDTArray): Operation {
    const preservePrevCreatedAt = array.getPrevCreatedAt(this.createdAt);
    // NOTE(KMSstudio): executedAt is assigned just before execution,
    // when Document.undo() is called.
    const reverseOp = MoveOperation.create(
      this.getParentCreatedAt(),
      preservePrevCreatedAt,
      this.createdAt,
    );
    reverseOp.setRestoredSlot(array.posCreatedAt(this.createdAt));
    return reverseOp;
  }

  /**
   * `setRestoredSlot` records the slot the element held before the operation
   * that this one reverses.
   */
  public setRestoredSlot(slot: TimeTicket): void {
    this.restoredSlot = slot;
  }

  /**
   * `getRestoredSlot` returns the slot this operation brings back, or undefined
   * when it does not reverse another one.
   */
  public getRestoredSlot(): TimeTicket | undefined {
    return this.restoredSlot;
  }

  /**
   * `getEffectedCreatedAt` returns the creation time of the
   * effected element.
   */
  public getEffectedCreatedAt(): TimeTicket {
    return this.createdAt;
  }

  /**
   * `toTestString` returns a string containing the meta data.
   */
  public toTestString(): string {
    return `${this.getParentCreatedAt().toTestString()}.MOVE`;
  }

  /**
   * `getPrevCreatedAt` returns the creation time of previous
   * element.
   */
  public getPrevCreatedAt(): TimeTicket {
    return this.prevCreatedAt;
  }

  /**
   * `getCreatedAt` returns the creation time of the target element.
   */
  public getCreatedAt(): TimeTicket {
    return this.createdAt;
  }

  /**
   * `setPrevCreatedAt` sets the creation time of the previous
   * element.
   */
  public setPrevCreatedAt(createdAt: TimeTicket) {
    this.prevCreatedAt = createdAt;
  }

  /**
   * `setCreatedAt` sets the creation time of the target element.
   */
  public setCreatedAt(createdAt: TimeTicket) {
    this.createdAt = createdAt;
  }
}
