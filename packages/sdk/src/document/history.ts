/*
 * Copyright 2023 The Yorkie Authors. All rights reserved.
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
import { Operation } from './operation/operation';
import { Indexable } from './document';
import { ArraySetOperation } from './operation/array_set_operation';
import { RemoveOperation } from './operation/remove_operation';
import { MoveOperation } from './operation/move_operation';
import { AddOperation } from './operation/add_operation';
import { TimeTicket } from '../yorkie';
import { EditOperation } from './operation/edit_operation';
import { TreeEditOperation } from './operation/tree_edit_operation';
import { TreeStyleOperation } from './operation/tree_style_operation';
import { CRDTTreeNodeID } from './crdt/tree';
import { SlotForwarding, compressForwarding } from './crdt/history_anchor';
import type { CRDTRoot } from './crdt/root';
import { ActorRestamps, restampOperation } from './actor_restamp';

/**
 * `HistoryOperation` is a type of history operation.
 */
export type HistoryOperation<P extends Indexable> =
  | Operation
  | {
      type: 'presence';
      value: Partial<P>;
    };

/**
 * `MaxUndoRedoStackDepth` is the default maximum depth of undo/redo stack.
 * A document can override it with `DocumentOptions.maxUndoDepth`.
 */
export const MaxUndoRedoStackDepth = 50;

/**
 * `History` is a class that stores the history of the document.
 */
export class History<P extends Indexable> {
  private undoStack: Array<Array<HistoryOperation<P>>> = [];
  private redoStack: Array<Array<HistoryOperation<P>>> = [];
  private readonly maxDepth: number;

  // `forward` holds where each slot a local collection purged stood, for the
  // anchors stacked operations captured before the purge. It only holds
  // records some stacked anchor names; see `pruneForward`.
  private readonly forward: SlotForwarding = new Map();

  constructor(maxDepth: number = MaxUndoRedoStackDepth) {
    this.maxDepth = maxDepth;
  }

  /**
   * `getMaxDepth` returns how many entries each of the undo and redo stacks
   * keeps before dropping the oldest.
   */
  public getMaxDepth(): number {
    return this.maxDepth;
  }

  /**
   * `hasUndo` returns true if there are undo operations.
   */
  public hasUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /**
   * `hasRedo` returns true if there are redo operations.
   */
  public hasRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /**
   * `pushUndo` pushes new undo operations of a change to undo stack.
   */
  public pushUndo(undoOps: Array<HistoryOperation<P>>): void {
    if (this.undoStack.length >= this.maxDepth) {
      this.undoStack.shift();
    }
    this.undoStack.push(undoOps);
  }

  /**
   * `popUndo` pops the last undo operations of a change from undo stack.
   */
  public popUndo(): Array<HistoryOperation<P>> | undefined {
    return this.undoStack.pop();
  }

  /**
   * `pushRedo` pushes new redo operations of a change to redo stack.
   */
  public pushRedo(redoOps: Array<HistoryOperation<P>>): void {
    if (this.redoStack.length >= this.maxDepth) {
      this.redoStack.shift();
    }
    this.redoStack.push(redoOps);
  }

  /**
   * `popRedo` pops the last redo operations of a change from redo stack.
   */
  public popRedo(): Array<HistoryOperation<P>> | undefined {
    return this.redoStack.pop();
  }

  /**
   * `clearRedo` flushes remaining redo operations and the forwarding records
   * only they named.
   */
  public clearRedo(): void {
    this.redoStack = [];
    this.pruneForward();
  }

  /**
   * `clearUndo` flushes remaining undo operations and the forwarding records
   * only they named.
   */
  public clearUndo(): void {
    this.undoStack = [];
    this.pruneForward();
  }

  /**
   * `getForward` returns the forwarding records an undo or a redo resolves its
   * anchors with and adds to. See `SlotForwarding`.
   */
  public getForward(): SlotForwarding {
    return this.forward;
  }

  /**
   * `pruneForward` drops every forwarding record no stacked anchor names and
   * points the ones that stay past the dropped ones. It runs whenever a
   * collection adds records and whenever the stacks lose operations, so the
   * records are bounded by the anchors the stacks hold, not by how many slots
   * were ever purged. A record no stacked anchor names is never needed again:
   * an anchor pushed later names a slot the document holds at that point.
   */
  public pruneForward(): void {
    if (this.forward.size > 0) {
      compressForwarding(this.forward, this.namedAnchors());
    }
  }

  /**
   * `restamp` restamps the stacked operations and the forwarding records. See
   * `ActorRestamps`.
   */
  public restamp(restamps: ActorRestamps, root: CRDTRoot): void {
    for (const stack of [this.undoStack, this.redoStack]) {
      for (const ops of stack) {
        for (const op of ops) {
          if (op instanceof Operation) {
            restampOperation(op, restamps, root);
          }
        }
      }
    }
    const records = [...this.forward];
    this.forward.clear();
    for (const [key, next] of records) {
      this.forward.set(
        restamps.moves.get(key)?.toIDString() ?? key,
        next && (restamps.moves.get(next.toIDString()) ?? next),
      );
    }
  }

  /**
   * `namedAnchors` returns the keys of the anchors the stacked `Add` and
   * `Move` operations name.
   */
  private namedAnchors(): Set<string> {
    const keep = new Set<string>();
    for (const stack of [this.undoStack, this.redoStack]) {
      for (const ops of stack) {
        for (const op of ops) {
          if (op instanceof AddOperation || op instanceof MoveOperation) {
            keep.add(op.getPrevCreatedAt().toIDString());
          }
        }
      }
    }
    return keep;
  }

  /**
   * `getUndoStackForTest` returns the undo stack for test.
   */
  public getUndoStackForTest(): Array<Array<HistoryOperation<P>>> {
    return this.undoStack;
  }

  /**
   * `getRedoStackForTest` returns the redo stack for test.
   */
  public getRedoStackForTest(): Array<Array<HistoryOperation<P>>> {
    return this.redoStack;
  }

  /**
   * `reconcileCreatedAt` updates the createdAt and prevCreatedAt fields.
   *
   * When an element is replaced(e.g., UndoRemove as Add, or Set),
   * it receives a new createdAt(executedAt). However, existing history
   * operations may still reference the old createdAt or prevCreatedAt.
   *
   * This method scans both undo/redo stacks and replaces any matching
   * createdAt/prevCreatedAt with the new one, ensuring consistency.
   *
   * A createdAt names an element and a prevCreatedAt names a slot. The two
   * differ once the element has moved: `slot` is the one the replaced element
   * held. An operation anchored on a slot the element has left keeps its
   * anchor, since the new element is not there.
   *
   * Only operations on the same `parent` are touched. A container an undo
   * restored shares the identities below it with the removed original, and an
   * operation that ran in one of the two says nothing about the other.
   */
  public reconcileCreatedAt(
    parent: TimeTicket,
    prevCreatedAt: TimeTicket,
    currCreatedAt: TimeTicket,
    slot: TimeTicket = prevCreatedAt,
  ): void {
    const replace = (stack: Array<Array<HistoryOperation<P>>>) => {
      // TODO(hackerwins): Optimize by indexing operations.
      for (const ops of stack) {
        for (const op of ops) {
          if (
            (op instanceof ArraySetOperation ||
              op instanceof RemoveOperation ||
              op instanceof MoveOperation) &&
            op.getParentCreatedAt().equals(parent) &&
            op.getCreatedAt().equals(prevCreatedAt)
          ) {
            op.setCreatedAt(currCreatedAt);
          }
        }
      }
    };
    replace(this.undoStack);
    replace(this.redoStack);
    this.reconcileSlot(parent, slot, currCreatedAt);
  }

  /**
   * `reconcileSlot` re-points the operations anchored on a slot to the one that
   * took its place in the array `parent`: an undo of a move puts the element
   * back in a new slot.
   */
  public reconcileSlot(
    parent: TimeTicket,
    prevSlot: TimeTicket,
    currSlot: TimeTicket,
  ): void {
    for (const stack of [this.undoStack, this.redoStack]) {
      for (const ops of stack) {
        for (const op of ops) {
          if (
            (op instanceof AddOperation || op instanceof MoveOperation) &&
            op.getParentCreatedAt().equals(parent) &&
            op.getPrevCreatedAt().equals(prevSlot)
          ) {
            op.setPrevCreatedAt(currSlot);
          }
        }
      }
    }
  }

  /**
   * `reconcileTextEdit` reconciles the text edit operation.
   * Scan both undo/redo stacks and replace the edit operation with the new position.
   */
  public reconcileTextEdit(
    parentCreatedAt: TimeTicket,
    rangeFrom: number,
    rangeTo: number,
    contentLength: number,
  ): void {
    const replace = (stack: Array<Array<HistoryOperation<P>>>) => {
      // TODO(hackerwins): Optimize by indexing operations.
      for (const ops of stack) {
        for (const op of ops) {
          if (
            op instanceof EditOperation &&
            op.getParentCreatedAt().compare(parentCreatedAt) === 0
          ) {
            op.reconcileOperation(rangeFrom, rangeTo, contentLength);
          }
        }
      }
    };
    replace(this.undoStack);
    replace(this.redoStack);
  }

  /**
   * `reconcileTreeNodeID` re-points the tree edits and tree styles in both
   * stacks that target the tree `parentCreatedAt` names, from `prev` to
   * `curr`. Used when a split re-creates an element under a new id, the tree
   * counterpart of `reconcileCreatedAt`.
   *
   * Scoped to one tree element, like `reconcileTextEdit` and
   * `reconcileTreeEdit`: a node id is only unique within its own tree, and the
   * pairs reach here from a peer's change as well as this replica's own, so an
   * unscoped sweep would let one tree's split re-point entries recorded
   * against a different tree.
   */
  public reconcileTreeNodeID(
    parentCreatedAt: TimeTicket,
    prev: CRDTTreeNodeID,
    curr: CRDTTreeNodeID,
  ): void {
    const replace = (stack: Array<Array<HistoryOperation<P>>>) => {
      for (const ops of stack) {
        for (const op of ops) {
          if (
            (op instanceof TreeEditOperation ||
              op instanceof TreeStyleOperation) &&
            op.getParentCreatedAt().compare(parentCreatedAt) === 0
          ) {
            op.reconcileNodeID(prev, curr);
          }
        }
      }
    };
    replace(this.undoStack);
    replace(this.redoStack);
  }

  /**
   * `reconcileTreeEdit` reconciles the tree edit operation.
   * Scan both undo/redo stacks and adjust tree edit operations
   * when a remote edit modifies the same tree.
   */
  public reconcileTreeEdit(
    parentCreatedAt: TimeTicket,
    rangeFrom: number,
    rangeTo: number,
    contentSize: number,
  ): void {
    const replace = (stack: Array<Array<HistoryOperation<P>>>) => {
      for (const ops of stack) {
        for (const op of ops) {
          if (
            op instanceof TreeEditOperation &&
            op.getParentCreatedAt().compare(parentCreatedAt) === 0
          ) {
            op.reconcileOperation(rangeFrom, rangeTo, contentSize);
          }
        }
      }
    };
    replace(this.undoStack);
    replace(this.redoStack);
  }
}
