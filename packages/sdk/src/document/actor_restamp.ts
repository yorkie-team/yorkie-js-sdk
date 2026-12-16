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

import {
  InitialActorID,
  type ActorID,
} from '@yorkie-js/sdk/src/document/time/actor_id';
import type { Indexable } from '@yorkie-js/sdk/src/document/document';
import type { Change } from '@yorkie-js/sdk/src/document/change/change';
import type { Operation } from '@yorkie-js/sdk/src/document/operation/operation';
import { TimeTicket } from '@yorkie-js/sdk/src/document/time/ticket';
import { CRDTArray } from '@yorkie-js/sdk/src/document/crdt/array';
import {
  CRDTContainer,
  CRDTElement,
} from '@yorkie-js/sdk/src/document/crdt/element';
import type { CRDTRoot } from '@yorkie-js/sdk/src/document/crdt/root';
import { AddOperation } from '@yorkie-js/sdk/src/document/operation/add_operation';
import { ArraySetOperation } from '@yorkie-js/sdk/src/document/operation/array_set_operation';
import { MoveOperation } from '@yorkie-js/sdk/src/document/operation/move_operation';
import { RemoveOperation } from '@yorkie-js/sdk/src/document/operation/remove_operation';
import { SetOperation } from '@yorkie-js/sdk/src/document/operation/set_operation';

/**
 * `ActorRestamps` maps the tickets the queued changes were executed with
 * (`TimeTicket.toIDString`) to the ones they are sent with once
 * `Document.setActor` changed the actor of the queue. Peers only ever see the
 * latter, so what this document recorded under the former has to follow.
 */
export type ActorRestamps = {
  /**
   * `executed` holds every queued operation on an array. An element records the
   * operation that removed or placed it as its `removedAt` or `movedAt`, and a
   * collection compares the former with the minimum synced vector: kept under
   * the old actor, it is covered at another moment here than on the peers, and
   * one side collects what the other may still name.
   *
   * An operation on an object member is sent under the new actor too, but is
   * not followed here. Clients that created one container each before they had
   * an actor gave them one createdAt, and the ticket of the Set decides which of
   * the two a later operation finds: restamped, the container that lost the key
   * could take the place of the one that won it, and edits would vanish into it.
   */
  executed: Map<string, TimeTicket>;

  /**
   * `moves` holds the queued moves alone. A move is the one array operation
   * whose ticket is also an identity: it keys the slot the move creates, and
   * later operations anchor on it. The slot of an inserted value is keyed by
   * the value's createdAt, which `setActor` leaves as it is everywhere.
   *
   * An element another client created before it had an actor may carry the
   * ticket of a move of this queue as its createdAt. Its slot is not the one
   * the move made, so whoever looks a slot up here has to rule that out first.
   */
  moves: Map<string, TimeTicket>;

  /**
   * `arrays` holds the createdAt of the array each queued move ran in, keyed
   * like `moves`.
   */
  arrays: Map<string, TimeTicket>;
};

/**
 * `collectRestamps` returns the restamps that giving the queued changes the
 * given actor causes. It has to run before their actor is changed. Only the
 * tickets of the initial actor are restamped, see `Change.setActor`.
 */
export function collectRestamps<P extends Indexable>(
  changes: Array<Change<P>>,
  actor: ActorID,
  root: CRDTRoot,
): ActorRestamps {
  const restamps: ActorRestamps = {
    executed: new Map(),
    moves: new Map(),
    arrays: new Map(),
  };
  if (actor === InitialActorID) {
    return restamps;
  }
  for (const change of changes) {
    for (const op of change.getOperations()) {
      const ticket = op.getExecutedAt();
      if (ticket.getActorID() !== InitialActorID) {
        continue;
      }
      if (!runsInArray(op, root)) {
        continue;
      }
      const restamped = ticket.setActor(actor);
      restamps.executed.set(ticket.toIDString(), restamped);
      if (op instanceof MoveOperation) {
        restamps.moves.set(ticket.toIDString(), restamped);
        restamps.arrays.set(ticket.toIDString(), op.getParentCreatedAt());
      }
    }
  }
  return restamps;
}

/**
 * `runsInArray` reports whether the given operation edits an array.
 */
function runsInArray(op: Operation, root: CRDTRoot): boolean {
  return (
    op instanceof AddOperation ||
    op instanceof MoveOperation ||
    op instanceof ArraySetOperation ||
    (op instanceof RemoveOperation &&
      root.findByCreatedAt(op.getParentCreatedAt()) instanceof CRDTArray)
  );
}

/**
 * `restampElement` restamps the given element and everything below it, removed
 * ones included: a later undo may still copy them.
 */
export function restampElement(
  element: CRDTElement,
  restamps: ActorRestamps,
): void {
  const restamp = (elem: CRDTElement) => {
    elem.restamp(restamps.executed);
    if (elem instanceof CRDTArray && restamps.moves.size > 0) {
      elem.getElements().restampMoves(restamps.moves);
    }
  };

  restamp(element);
  if (element instanceof CRDTContainer) {
    element.getDescendants((child) => {
      restamp(child);
      return false;
    });
  }
}

/**
 * `restampOperation` restamps the slots the given queued or stacked operation
 * names, and the value it carries: an undo that restores a container sends
 * what is in it, with the slots of an array and the removals. The `anchorAt` of
 * a set needs none of this: a queued set that had to pin a slot is an `Add` and
 * a `Remove` by now (`lowerArraySets`), and a stacked one pins when it runs. It
 * has to run before the root is restamped.
 */
export function restampOperation(
  op: Operation,
  restamps: ActorRestamps,
  root: CRDTRoot,
): void {
  if (op instanceof AddOperation || op instanceof MoveOperation) {
    const prev = restampedSlot(op, op.getPrevCreatedAt(), restamps, root);
    if (prev) {
      op.setPrevCreatedAt(prev);
    }
    const restored = op.getRestoredSlot();
    if (restored) {
      op.setRestoredSlot(
        restampedSlot(op, restored, restamps, root) ?? restored,
      );
    }
  }
  if (
    op instanceof AddOperation ||
    op instanceof ArraySetOperation ||
    op instanceof SetOperation
  ) {
    restampElement(op.getValue(), restamps);
  }
}

/**
 * `restampedSlot` returns the new ticket of the slot the given operation names,
 * or undefined when no queued move made that slot. The array of the operation
 * need not be the one the move ran in: undo of a set restores an array under a
 * new createdAt, with its slots.
 *
 * In the array the move ran in, the ticket always means the slot of the move.
 * An operation made after an element with the same ticket arrived there would
 * mean that element, but `Client` never hands a document remote changes while it
 * has no actor.
 */
function restampedSlot(
  op: Operation,
  slot: TimeTicket,
  restamps: ActorRestamps,
  root: CRDTRoot,
): TimeTicket | undefined {
  const key = slot.toIDString();
  const restamped = restamps.moves.get(key);
  if (!restamped) {
    return undefined;
  }
  if (!restamps.arrays.get(key)!.equals(op.getParentCreatedAt())) {
    const array = root.findByCreatedAt(op.getParentCreatedAt());
    if (array instanceof CRDTArray && array.getElements().isFirstSlot(slot)) {
      return undefined;
    }
  }
  return restamped;
}
