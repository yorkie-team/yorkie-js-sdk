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
import { CRDTElement } from '@yorkie-js/sdk/src/document/crdt/element';
import { CRDTRoot } from '@yorkie-js/sdk/src/document/crdt/root';
import { CRDTArray } from '@yorkie-js/sdk/src/document/crdt/array';
import {
  Operation,
  ExecutionResult,
} from '@yorkie-js/sdk/src/document/operation/operation';
import { RemoveOperation } from '@yorkie-js/sdk/src/document/operation/remove_operation';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';

/**
 * `AddOperation` is an operation representing adding an element to an Array.
 */
export class AddOperation extends Operation {
  private prevCreatedAt: TimeTicket;
  private value: CRDTElement;
  // The slot the element held when the operation this one reverses ran. It is
  // local: peers get only the place this operation puts the element in.
  private restoredSlot?: TimeTicket;

  constructor(
    parentCreatedAt: TimeTicket,
    prevCreatedAt: TimeTicket,
    value: CRDTElement,
    executedAt?: TimeTicket,
  ) {
    super(parentCreatedAt, executedAt);
    this.prevCreatedAt = prevCreatedAt;
    this.value = value;
  }

  /**
   * `create` creates a new instance of AddOperation.
   */
  public static create(
    parentCreatedAt: TimeTicket,
    prevCreatedAt: TimeTicket,
    value: CRDTElement,
    executedAt?: TimeTicket,
  ): AddOperation {
    return new AddOperation(parentCreatedAt, prevCreatedAt, value, executedAt);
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
        `fail to execute, only array can execute add`,
      );
    }
    const array = parentObject as CRDTArray;

    // An undo or a redo must not name what a peer may have collected
    // (`HistoryContext`). An insert into such an array is declined, and such
    // an anchor is resolved to the place it stood. The clone runs first and
    // rewrites the anchor, so the root names the same slot.
    let anchor: TimeTicket | undefined;
    if (ctx) {
      if (root.removedInReplay(array)) {
        return {
          opInfos: [],
          reverseOp: this.toReverseOperation(),
          declined: true,
        };
      }
      const resolved = array.resolveHistoryAnchor(
        this.prevCreatedAt,
        ctx,
        true,
      );
      if (!resolved) {
        return;
      }
      if (!resolved.equals(this.prevCreatedAt)) {
        anchor = this.prevCreatedAt;
        this.prevCreatedAt = resolved;
      }
    }

    const value = this.value.deepcopy();
    array.insertAfter(this.prevCreatedAt, value, this.getExecutedAt());
    if (anchor) {
      ctx!.recordPlacement(anchor, value.getCreatedAt());
    }
    root.registerElement(value, array);

    return {
      opInfos: [
        {
          type: 'add',
          path: root.createPath(this.getParentCreatedAt()),
          index: Number(array.subPathOf(this.getEffectedCreatedAt())),
        },
      ],
      reverseOp: this.toReverseOperation(),
    };
  }

  private toReverseOperation(): Operation {
    // NOTE(KMSstudio): executedAt is assigned just before execution, when Document.undo() is called.
    const reverseOp = RemoveOperation.create(
      this.getParentCreatedAt(),
      this.value.getCreatedAt(),
    );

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
   * `getEffectedCreatedAt` returns the creation time of the effected element.
   */
  public getEffectedCreatedAt(): TimeTicket {
    return this.value.getCreatedAt();
  }

  /**
   * `toTestString` returns a string containing the meta data.
   */
  public toTestString(): string {
    return `${this.getParentCreatedAt().toTestString()}.ADD.${this.value.toJSON()}`;
  }

  /**
   * `getPrevCreatedAt` returns the creation time of previous element.
   */
  public getPrevCreatedAt(): TimeTicket {
    return this.prevCreatedAt;
  }

  /**
   * `getValue` returns the value of this operation.
   */
  public getValue(): CRDTElement {
    return this.value;
  }

  /**
   * `setPrevCreatedAt` sets the creation time of the previous element.
   */
  public setPrevCreatedAt(createdAt: TimeTicket) {
    this.prevCreatedAt = createdAt;
  }
}
