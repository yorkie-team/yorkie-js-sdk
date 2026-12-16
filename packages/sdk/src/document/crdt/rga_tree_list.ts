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

import {
  TreeList,
  TreeListNode,
  TreeListValue,
} from '@yorkie-js/sdk/src/util/treelist';
import {
  InitialTimeTicket,
  TimeTicket,
  TimeTicketSize,
} from '@yorkie-js/sdk/src/document/time/ticket';
import { CRDTElement } from '@yorkie-js/sdk/src/document/crdt/element';
import { GCChild, GCParent } from '@yorkie-js/sdk/src/document/crdt/gc';
import { Primitive } from '@yorkie-js/sdk/src/document/crdt/primitive';
import {
  followForwarding,
  HistoryContext,
  SlotForwarding,
} from '@yorkie-js/sdk/src/document/crdt/history_anchor';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';
import { DataSize } from '@yorkie-js/sdk/src/util/resource';

/**
 * `ElementEntry` is the stable identity of an element in the RGATreeList.
 * It holds the element value and tracks which position node currently owns
 * it.
 */
export class ElementEntry {
  public elem: CRDTElement;
  public positionNode!: RGATreeListNode;
  public posMovedAt?: TimeTicket;

  /**
   * `deadSlots` are the still-linked dead position nodes that belong to this
   * element: the slots it was moved off, and the slots of moves that lost the
   * position register to a later one. Only a producer reads them: an undo or a
   * redo to tell which slots a peer may have collected
   * (`HistoryContext.slotCovered`), and `RGATreeList.setAnchor` to find the
   * slot the element stood in before a move in the same change. They never
   * decide where a received operation lands. A slot leaves this list when it
   * is purged, so the list is bounded by the garbage the array already holds.
   * Undefined until the element has one.
   */
  public deadSlots?: Set<RGATreeListNode>;

  constructor(elem: CRDTElement) {
    this.elem = elem;
  }
}

/**
 * `RGATreeListMove` is what an `RGATreeList.moveAfter` reports back.
 */
export type RGATreeListMove = {
  /**
   * `deadNode` is the position node the move abandoned, for GC registration.
   * Absent when the move was discarded by LWW and its position node already
   * existed.
   */
  deadNode?: RGATreeListNode;

  /**
   * `movedDiff` is the size the move added to the MOVED ELEMENT -- one ticket
   * for the `movedAt` stamp, and only the first time it is stamped. It is not
   * the dead position node's size: that node was never in live, and the caller
   * books it through a `gcOnlySize` pair instead.
   */
  movedDiff: DataSize;
};

/**
 * `RGATreeListNode` is a position slot in the RGA linked list.
 * When `elementEntry` is undefined, it is a dead slot abandoned by a move.
 */
export class RGATreeListNode implements GCChild, TreeListValue {
  public indexNode!: TreeListNode<RGATreeListNode>;
  private _elementEntry?: ElementEntry;
  private _createdAt: TimeTicket;
  private _removedAt?: TimeTicket;

  // `owner` is the element a dead slot belongs to (`ElementEntry.deadSlots`).
  // Undefined for a live slot, and for a dead slot whose element could not be
  // determined after a snapshot restore.
  private _owner?: ElementEntry;

  private prev?: RGATreeListNode;
  private next?: RGATreeListNode;

  private constructor(createdAt: TimeTicket) {
    this._createdAt = createdAt;
  }

  /**
   * `createWithElement` creates a new node that owns an element.
   */
  public static createWithElement(elem: CRDTElement): RGATreeListNode {
    const entry = new ElementEntry(elem);
    const node = new RGATreeListNode(elem.getCreatedAt());
    node._elementEntry = entry;
    entry.positionNode = node;
    node.indexNode = new TreeListNode(node);
    return node;
  }

  /**
   * `createBarePosition` creates a position node without an element
   * (used for move).
   */
  public static createBarePosition(createdAt: TimeTicket): RGATreeListNode {
    const node = new RGATreeListNode(createdAt);
    node.indexNode = new TreeListNode(node);
    return node;
  }

  /**
   * `createAfter` creates a new node with the given element after
   * the given prev node.
   */
  public static createAfter(
    prev: RGATreeListNode,
    elem: CRDTElement,
  ): RGATreeListNode {
    const newNode = RGATreeListNode.createWithElement(elem);
    RGATreeListNode.insertNodeAfter(prev, newNode);
    return newNode;
  }

  /**
   * `insertNodeAfter` inserts a node after the given prev node.
   */
  public static insertNodeAfter(
    prev: RGATreeListNode,
    newNode: RGATreeListNode,
  ): void {
    const prevNext = prev.next;
    prev.next = newNode;
    newNode.prev = prev;
    newNode.next = prevNext;
    if (prevNext) {
      prevNext.prev = newNode;
    }
  }

  /**
   * `remove` removes the element based on removing time.
   */
  public remove(removedAt: TimeTicket): boolean {
    if (!this._elementEntry) {
      return false;
    }
    return this._elementEntry.elem.remove(removedAt);
  }

  /**
   * `getCreatedAt` returns the creation time. For live nodes with
   * elements, returns the element's createdAt for backward
   * compatibility.
   */
  public getCreatedAt(): TimeTicket {
    if (this._elementEntry) {
      return this._elementEntry.elem.getCreatedAt();
    }
    return this._createdAt;
  }

  /**
   * `getPositionedAt` returns the time this element was positioned.
   * For live nodes, the position register (posMovedAt) is the source
   * of truth. For dead nodes (no element), the position node's own
   * createdAt is used.
   */
  public getPositionedAt(): TimeTicket {
    if (this._elementEntry) {
      if (this._elementEntry.posMovedAt) {
        return this._elementEntry.posMovedAt;
      }
      return this._elementEntry.elem.getCreatedAt();
    }
    return this._createdAt;
  }

  /**
   * `release` releases prev and next node.
   */
  public release(): void {
    if (this.prev) {
      this.prev.next = this.next;
    }
    if (this.next) {
      this.next.prev = this.prev;
    }
    this.prev = undefined;
    this.next = undefined;
  }

  /**
   * `toString` returns a string representation of this node's value, used by
   * TreeList for debugging.
   */
  public toString(): string {
    if (!this._elementEntry) {
      return '';
    }
    return this._elementEntry.elem.toJSON();
  }

  /**
   * `getPrev` returns a previous node.
   */
  public getPrev(): RGATreeListNode | undefined {
    return this.prev;
  }

  /**
   * `getNext` returns a next node.
   */
  public getNext(): RGATreeListNode | undefined {
    return this.next;
  }

  /**
   * `getValue` returns the element value.
   */
  public getValue(): CRDTElement {
    return this._elementEntry!.elem;
  }

  /**
   * `getElement` returns the element or undefined if dead position.
   */
  public getElement(): CRDTElement | undefined {
    return this._elementEntry?.elem;
  }

  /**
   * `isRemoved` checks if the value was removed.
   */
  public isRemoved(): boolean {
    if (!this._elementEntry) {
      return true;
    }
    return this._elementEntry.elem.isRemoved();
  }

  /**
   * `getElementEntry` returns the element entry.
   */
  public getElementEntry(): ElementEntry | undefined {
    return this._elementEntry;
  }

  /**
   * `setElementEntry` sets the element entry.
   */
  public setElementEntry(entry: ElementEntry | undefined): void {
    this._elementEntry = entry;
  }

  /**
   * `getOwner` returns the element this dead slot belongs to, if known.
   */
  public getOwner(): ElementEntry | undefined {
    return this._owner;
  }

  /**
   * `setOwner` sets the element this dead slot belongs to.
   */
  public setOwner(owner: ElementEntry | undefined): void {
    this._owner = owner;
  }

  /**
   * `getPositionCreatedAt` returns the position node's own createdAt.
   */
  public getPositionCreatedAt(): TimeTicket {
    return this._createdAt;
  }

  /**
   * `isFirstSlot` reports whether this is the slot the insert of its element
   * made, as opposed to one a move made.
   */
  public isFirstSlot(): boolean {
    const entry = this._elementEntry ?? this._owner;
    return !!entry?.elem.getCreatedAt().equals(this._createdAt);
  }

  /**
   * `setPositionCreatedAt` changes the position node's own createdAt. Only
   * `RGATreeList.restampMoves` may call it, which re-keys the node.
   */
  public setPositionCreatedAt(createdAt: TimeTicket): void {
    this._createdAt = createdAt;
  }

  /**
   * `getPositionMovedAt` returns the LWW timestamp of the element's
   * move into this position. Undefined for insert-created positions.
   */
  public getPositionMovedAt(): TimeTicket | undefined {
    if (!this._elementEntry) {
      return undefined;
    }
    return this._elementEntry.posMovedAt;
  }

  /**
   * `getRemovedAt` returns the time this dead position node was
   * removed (for GC).
   */
  public getRemovedAt(): TimeTicket | undefined {
    return this._removedAt;
  }

  /**
   * `setRemovedAt` sets the removal time of this position node.
   */
  public setRemovedAt(removedAt: TimeTicket): void {
    this._removedAt = removedAt;
  }

  /**
   * `toIDString` returns a unique identifier for this position node
   * (for GC).
   */
  public toIDString(): string {
    return this._createdAt.toIDString();
  }

  /**
   * `getDataSize` returns the data size of this position node
   * (for GC).
   */
  public getDataSize(): DataSize {
    let meta = TimeTicketSize;
    if (this._removedAt) {
      meta += TimeTicketSize;
    }
    return { data: 0, meta };
  }
}

/**
 * `RGATreeList` is a replicated growable array with LWW position
 * register semantics for moves.
 */
export class RGATreeList implements GCParent {
  private dummyHead: RGATreeListNode;
  private last: RGATreeListNode;
  private nodeMapByIndex: TreeList<RGATreeListNode>;
  private nodeMapByCreatedAt: Map<string, RGATreeListNode>;
  private elementMapByCreatedAt: Map<string, ElementEntry>;

  // `pendingOwners` carries the owner, in the list being copied, of dead slots
  // appended by `addDeadPosition` until `linkDeadSlots` resolves them.
  private pendingOwners?: Map<RGATreeListNode, ElementEntry>;

  constructor() {
    const dummyValue = Primitive.of(0, InitialTimeTicket);
    dummyValue.setRemovedAt(InitialTimeTicket);
    this.dummyHead = RGATreeListNode.createWithElement(dummyValue);
    this.last = this.dummyHead;
    this.nodeMapByIndex = new TreeList<RGATreeListNode>(
      this.dummyHead.indexNode,
    );
    this.nodeMapByCreatedAt = new Map();
    this.elementMapByCreatedAt = new Map();

    this.nodeMapByCreatedAt.set(
      this.dummyHead.getCreatedAt().toIDString(),
      this.dummyHead,
    );
  }

  /**
   * `create` creates instance of RGATreeList.
   */
  public static create(): RGATreeList {
    return new RGATreeList();
  }

  /**
   * `length` returns size of RGATreeList.
   */
  public get length(): number {
    return this.nodeMapByIndex.length;
  }

  /**
   * `findNextBeforeExecutedAt` walks forward from the given node,
   * skipping nodes positioned after executedAt (RGA insertion rule).
   */
  private findNextBeforeExecutedAt(
    node: RGATreeListNode,
    executedAt: TimeTicket,
  ): RGATreeListNode {
    while (
      node.getNext() &&
      node.getNext()!.getPositionedAt().after(executedAt)
    ) {
      node = node.getNext()!;
    }
    return node;
  }

  private release(node: RGATreeListNode): void {
    if (this.last === node) {
      this.last = node.getPrev()!;
    }

    node.release();

    node.getOwner()?.deadSlots?.delete(node);
    node.setOwner(undefined);

    this.nodeMapByIndex.delete(node.indexNode);
    this.nodeMapByCreatedAt.delete(node.getPositionCreatedAt().toIDString());
  }

  /**
   * `insertAfter` adds a new node with the value after the given
   * position. prevCreatedAt is a position node identity. Looks up
   * nodeMapByCreatedAt first, then elementMapByCreatedAt for backward
   * compatibility.
   */
  public insertAfter(
    prevCreatedAt: TimeTicket,
    value: CRDTElement,
    executedAt: TimeTicket = value.getCreatedAt(),
  ): RGATreeListNode {
    let startNode = this.nodeMapByCreatedAt.get(prevCreatedAt.toIDString());
    if (!startNode) {
      const entry = this.elementMapByCreatedAt.get(prevCreatedAt.toIDString());
      if (entry) {
        startNode = entry.positionNode;
      }
    }
    if (!startNode) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `cant find the given node: ${prevCreatedAt.toIDString()}`,
      );
    }

    const prevNode = this.findNextBeforeExecutedAt(startNode, executedAt);
    const newNode = RGATreeListNode.createAfter(prevNode, value);
    if (prevNode === this.last) {
      this.last = newNode;
    }

    this.nodeMapByIndex.insertAfter(prevNode.indexNode, newNode.indexNode);
    this.nodeMapByCreatedAt.set(value.getCreatedAt().toIDString(), newNode);
    this.elementMapByCreatedAt.set(
      value.getCreatedAt().toIDString(),
      newNode.getElementEntry()!,
    );
    return newNode;
  }

  /**
   * `insertPositionAfter` creates a bare position node after
   * resolving position via forward skip (RGA insertion rule).
   * Used by moveAfter. prevCreatedAt is a POSITION node identity.
   */
  private insertPositionAfter(
    prevCreatedAt: TimeTicket,
    executedAt: TimeTicket,
  ): RGATreeListNode {
    const startNode = this.nodeMapByCreatedAt.get(prevCreatedAt.toIDString());
    if (!startNode) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `cant find the given node: ${prevCreatedAt.toIDString()}`,
      );
    }

    const prevNode = this.findNextBeforeExecutedAt(startNode, executedAt);

    const newNode = RGATreeListNode.createBarePosition(executedAt);
    RGATreeListNode.insertNodeAfter(prevNode, newNode);
    if (prevNode === this.last) {
      this.last = newNode;
    }

    this.nodeMapByIndex.insertAfter(prevNode.indexNode, newNode.indexNode);
    this.nodeMapByCreatedAt.set(executedAt.toIDString(), newNode);
    return newNode;
  }

  /**
   * `moveAfter` moves the given `createdAt` element after the
   * `prevCreatedAt` element using LWW position register semantics.
   * Returns the dead position node (if any) for GC registration, and the size
   * the move added to the element itself.
   */
  public moveAfter(
    prevCreatedAt: TimeTicket,
    createdAt: TimeTicket,
    executedAt: TimeTicket,
  ): RGATreeListMove {
    if (!this.nodeMapByCreatedAt.has(prevCreatedAt.toIDString())) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `cant find the given node: ${prevCreatedAt.toIDString()}`,
      );
    }

    const entry = this.elementMapByCreatedAt.get(createdAt.toIDString());
    if (!entry) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `cant find the given node: ${createdAt.toIDString()}`,
      );
    }

    // LWW check: if a newer move already won, this move is
    // discarded. But we still create the position node so that
    // operations referencing this move's position can find it.
    if (entry.posMovedAt && !executedAt.after(entry.posMovedAt)) {
      if (this.nodeMapByCreatedAt.has(executedAt.toIDString())) {
        return { movedDiff: { data: 0, meta: 0 } };
      }

      const deadPosNode = this.insertPositionAfter(prevCreatedAt, executedAt);
      // The slot is dead from birth, and its removedAt is the move that beat
      // it, not this move. A replica that applied this move before the winner
      // held the element here until the winner arrived, so only a vector
      // covering the winner certifies that every replica sees the slot dead.
      // Stamping this move's own ticket let a peer collect the slot while a
      // replica that had not seen the winner still anchored on it, and made
      // replicas disagree on the slot's removedAt.
      deadPosNode.setRemovedAt(entry.posMovedAt);
      this.adoptDeadSlot(entry, deadPosNode);
      this.nodeMapByIndex.updateWeight(deadPosNode.indexNode);
      return { deadNode: deadPosNode, movedDiff: { data: 0, meta: 0 } };
    }

    // `setMovedAt` below makes `getMetaUsage` count one more ticket, but only
    // the first time: a re-move overwrites a ticket already charged, and
    // charging it again would walk `docSize` up without bound on a list the
    // user reorders repeatedly.
    const firstStamp = entry.elem.getMovedAt() === undefined;

    // Create a new position node after the target position.
    const newPosNode = this.insertPositionAfter(prevCreatedAt, executedAt);

    // Mark old position as dead.
    const oldPosNode = entry.positionNode;
    oldPosNode.setElementEntry(undefined);
    oldPosNode.setRemovedAt(executedAt);
    this.adoptDeadSlot(entry, oldPosNode);
    this.nodeMapByIndex.updateWeight(oldPosNode.indexNode);

    // Attach element to new position.
    newPosNode.setElementEntry(entry);
    entry.positionNode = newPosNode;
    entry.posMovedAt = executedAt;
    entry.elem.setMovedAt(executedAt);

    this.nodeMapByIndex.updateWeight(newPosNode.indexNode);

    return {
      deadNode: oldPosNode,
      movedDiff: {
        data: 0,
        meta: firstStamp ? TimeTicketSize : 0,
      },
    };
  }

  /**
   * `adoptDeadSlot` records that the given dead slot belongs to the entry.
   */
  private adoptDeadSlot(entry: ElementEntry, node: RGATreeListNode): void {
    node.setOwner(entry);
    entry.deadSlots ??= new Set();
    entry.deadSlots.add(node);
  }

  /**
   * `insert` adds the given element after the last node.
   *
   * The anchor must be the last node's POSITION identity
   * (`getLastCreatedAt`), not its element identity (`last.getCreatedAt`).
   * When the last element was moved here, the two differ: `insertAfter`
   * resolves `nodeMapByCreatedAt` first, where the element's createdAt still
   * keys its now-dead original position node (dead positions are retained as
   * stable anchors). Anchoring on element identity would therefore append
   * after that stale dead slot instead of the tail, and since each appended
   * element carries the newest ticket the RGA forward-skip never advances —
   * so every append lands immediately after the same anchor, reversing the
   * appended run (yorkie#1948). `fromArray` is the only caller, so this was
   * seen solely via snapshot restore.
   */
  public insert(value: CRDTElement): void {
    this.insertAfter(this.getLastCreatedAt(), value);
  }

  /**
   * `getByID` returns the node of the given creation time.
   * Checks elementMapByCreatedAt first (for moved elements whose
   * position node createdAt differs), then nodeMapByCreatedAt.
   */
  public getByID(createdAt: TimeTicket): RGATreeListNode | undefined {
    const entry = this.elementMapByCreatedAt.get(createdAt.toIDString());
    if (entry) {
      return entry.positionNode;
    }
    return this.nodeMapByCreatedAt.get(createdAt.toIDString());
  }

  /**
   * `subPathOf` returns the sub path of the given element.
   */
  public subPathOf(createdAt: TimeTicket): string | undefined {
    const entry = this.elementMapByCreatedAt.get(createdAt.toIDString());
    if (!entry) {
      // Fall back to nodeMapByCreatedAt for position node lookup.
      const node = this.nodeMapByCreatedAt.get(createdAt.toIDString());
      if (!node) {
        return;
      }
      return String(this.nodeMapByIndex.indexOf(node.indexNode));
    }
    return String(this.nodeMapByIndex.indexOf(entry.positionNode.indexNode));
  }

  /**
   * `purgeBarrierAt` implements `GCParent.purgeBarrierAt`: the ticket that must be covered
   * before the given child may be unlinked is the one
   * `findNextBeforeExecutedAt` would read in its place. It handles the same
   * two kinds of child `purge` does: a dead position node a move left behind,
   * and a removed element, reached through the position node holding it.
   */
  public purgeBarrierAt(child: GCChild | CRDTElement): TimeTicket | undefined {
    if (child instanceof RGATreeListNode) {
      return successorBarrierAt(child);
    }

    const element = child as CRDTElement;
    const entry = this.elementMapByCreatedAt.get(
      element.getCreatedAt().toIDString(),
    );
    // Same identity guard as `purge`: an entry now holding a different
    // element is not this element's position, and `purge` declines anyway.
    if (!entry || entry.elem !== element) {
      return;
    }
    return successorBarrierAt(entry.positionNode);
  }

  /**
   * `purge` physically purges the given child. Handles both dead
   * position nodes (GCChild from GCParent path) and CRDTElements
   * (from CRDTContainer path).
   */
  public purge(child: GCChild | CRDTElement): void {
    if (child instanceof RGATreeListNode) {
      // GC of a dead position node.
      this.release(child);
      return;
    }

    // GC of an element.
    const element = child as CRDTElement;
    const entry = this.elementMapByCreatedAt.get(
      element.getCreatedAt().toIDString(),
    );
    if (!entry) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `fail to find the given createdAt: ${element
          .getCreatedAt()
          .toIDString()}`,
      );
    }

    // Same guard as `ElementRHT.purge`: releasing the position node of an entry
    // that now holds a different element would unlink a live one on a
    // tombstone's behalf. A genuinely missing entry still throws above.
    if (entry.elem !== element) {
      return;
    }

    const node = entry.positionNode;
    this.elementMapByCreatedAt.delete(element.getCreatedAt().toIDString());
    this.release(node);
  }

  /**
   * `getByIndex` returns node of the given index.
   */
  public getByIndex(idx: number): RGATreeListNode | undefined {
    if (idx >= this.length) {
      return;
    }

    return this.nodeMapByIndex.find(idx).getValue();
  }

  /**
   * `findPrevCreatedAt` returns the position node's createdAt of the
   * previous element. This returns a position identity suitable for
   * use as prevCreatedAt in moveAfter.
   */
  public findPrevCreatedAt(createdAt: TimeTicket): TimeTicket {
    const entry = this.elementMapByCreatedAt.get(createdAt.toIDString());
    if (!entry) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `cant find the given node: ${createdAt.toIDString()}`,
      );
    }

    let node: RGATreeListNode = entry.positionNode;
    do {
      node = node.getPrev()!;
      // Skip dead position nodes (no element).
      if (!node.getElementEntry()) {
        continue;
      }
      if (this.dummyHead === node || !node.isRemoved()) {
        break;
      }
    } while (node);

    // Return position node's createdAt (stable identity).
    return node.getPositionCreatedAt();
  }

  /**
   * `getPrevCreatedAt` returns the position node's createdAt of the
   * previous element. Delegates to findPrevCreatedAt.
   */
  public getPrevCreatedAt(createdAt: TimeTicket): TimeTicket {
    return this.findPrevCreatedAt(createdAt);
  }

  /**
   * `delete` deletes the node of the given creation time.
   */
  public delete(createdAt: TimeTicket, editedAt: TimeTicket): CRDTElement {
    const entry = this.elementMapByCreatedAt.get(createdAt.toIDString());
    if (!entry) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `cant find the given node: ${createdAt.toIDString()}`,
      );
    }

    const node = entry.positionNode;
    const alreadyRemoved = node.isRemoved();
    if (entry.elem.remove(editedAt) && !alreadyRemoved) {
      this.nodeMapByIndex.updateWeight(node.indexNode);
    }
    return entry.elem;
  }

  /**
   * `setAnchor` returns the position identity that a set this replica is
   * producing on the element of the given creation time inserts after: the
   * slot this replica sees the element in. Only the producer of a set may ask.
   * A received `ArraySet` always inserts after the element's first slot, the
   * one `createdAt` keys, because stored changes depend on it.
   *
   * Once the element moved, its first slot is one the producer has seen dead,
   * and naming it breaks "seen implies never referenced again": a replica that
   * already collected it resolves the set through the element's current slot
   * instead, and the replicas diverge. The slot returned here is live to the
   * producer, so no replica collects it before applying this set.
   *
   * Slots made earlier in the same change as the set (same actor and lamport
   * as `executedAt`) do not count: a change applies atomically, so the slot
   * such a move kills is still linked when the set runs on every replica, and
   * undo of a move and a set in one change relies on the old value returning
   * to that slot.
   */
  public setAnchor(createdAt: TimeTicket, executedAt: TimeTicket): TimeTicket {
    const entry = this.elementMapByCreatedAt.get(createdAt.toIDString());
    if (!entry || (!entry.posMovedAt && !entry.deadSlots?.size)) {
      return createdAt;
    }

    let newest: TimeTicket | undefined;
    for (const node of [entry.positionNode, ...(entry.deadSlots ?? [])]) {
      const ticket = node.getPositionCreatedAt();
      if (
        ticket.getLamport() === executedAt.getLamport() &&
        ticket.getActorID() === executedAt.getActorID()
      ) {
        continue;
      }
      if (!newest || ticket.after(newest)) {
        newest = ticket;
      }
    }
    return newest ?? createdAt;
  }

  /**
   * `set` replaces the element of the given creation time with the given
   * element, inserted after the slot `anchorAt` keys (see `setAnchor`).
   */
  public set(
    createdAt: TimeTicket,
    anchorAt: TimeTicket,
    element: CRDTElement,
    executedAt: TimeTicket,
  ): CRDTElement {
    if (!this.elementMapByCreatedAt.has(createdAt.toIDString())) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `cant find the given node: ${createdAt.toIDString()}`,
      );
    }

    this.insertAfter(anchorAt, element, executedAt);
    return this.delete(createdAt, executedAt);
  }

  /**
   * `deleteByIndex` deletes the node of the given index.
   */
  public deleteByIndex(
    index: number,
    editedAt: TimeTicket,
  ): CRDTElement | undefined {
    const node = this.getByIndex(index);
    if (!node) {
      return;
    }

    if (node.remove(editedAt)) {
      this.nodeMapByIndex.updateWeight(node.indexNode);
    }
    return node.getValue();
  }

  /**
   * `getHead` returns the value of head elements.
   */
  public getHead(): CRDTElement {
    return this.dummyHead.getValue();
  }

  /**
   * `getLast` returns the value of last elements. Skips bare position nodes
   * (created by moveAfter/addDeadPosition) that have no element.
   */
  public getLast(): CRDTElement {
    let node: RGATreeListNode = this.last;
    while (!node.getElementEntry() && node !== this.dummyHead) {
      node = node.getPrev()!;
    }
    return node.getValue();
  }

  /**
   * `getLastCreatedAt` returns the position node's createdAt of the
   * last node in the linked list. This is a position identity
   * suitable for use as prevCreatedAt.
   */
  public getLastCreatedAt(): TimeTicket {
    return this.last.getPositionCreatedAt();
  }

  /**
   * `getLastLiveCreatedAt` returns the position identity of the last slot
   * holding a live element, or the dummy head when there is none. Unlike
   * `getLastCreatedAt` it never names a slot this replica has seen dead, so
   * it is the anchor an append produces: a peer may already have collected a
   * dead tail slot. See "seen implies never referenced again" in Yorkie's
   * docs/design/garbage-collection.md.
   */
  public getLastLiveCreatedAt(): TimeTicket {
    const node = this.length > 0 ? this.getByIndex(this.length - 1) : undefined;
    return (node ?? this.dummyHead).getPositionCreatedAt();
  }

  /**
   * `posCreatedAt` returns the createdAt of the position node
   * currently holding the element. Used to convert element identity
   * to position identity.
   */
  public posCreatedAt(elemCreatedAt: TimeTicket): TimeTicket {
    const entry = this.elementMapByCreatedAt.get(elemCreatedAt.toIDString());
    if (!entry) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `cant find the given node: ${elemCreatedAt.toIDString()}`,
      );
    }
    return entry.positionNode.getPositionCreatedAt();
  }

  /**
   * `addDeadPosition` appends a dead position node during snapshot
   * restoration. `owner` is the entry of the list being copied that the slot
   * belongs to, when the caller knows it (`CRDTArray.deepcopy`); the copy of
   * that element may be appended later. Call `linkDeadSlots` once the list is
   * complete.
   */
  public addDeadPosition(
    posCreatedAt: TimeTicket,
    removedAt: TimeTicket,
    owner?: ElementEntry,
  ): void {
    const node = RGATreeListNode.createBarePosition(posCreatedAt);
    node.setRemovedAt(removedAt);
    if (owner) {
      this.pendingOwners ??= new Map();
      this.pendingOwners.set(node, owner);
    }
    const prevNode = this.last;
    RGATreeListNode.insertNodeAfter(prevNode, node);
    this.last = node;
    this.nodeMapByIndex.insertAfter(prevNode.indexNode, node.indexNode);
    this.nodeMapByCreatedAt.set(posCreatedAt.toIDString(), node);
  }

  /**
   * `linkDeadSlots` attaches every dead slot appended by `addDeadPosition` to
   * the element it belongs to, once all elements are in the list. A slot with
   * a known owner is linked to it. Otherwise the owner is inferred: a slot
   * keyed by an element's createdAt is that element's first slot, and a dead
   * slot's removedAt is the move that took the element off it (or, for a
   * losing move's slot, the move that held the register), which is the
   * createdAt of another slot of the same element. A slot whose chain reaches
   * a purged slot stays unowned, and an undo or a redo then judges it by its
   * own removedAt alone.
   *
   * Every slot on a walked chain resolves to the same owner, so the walk
   * records it for each of them and no chain is walked twice: linking is
   * linear in the number of slots, and iterative so a long chain does not
   * deepen the stack.
   */
  public linkDeadSlots(): void {
    this.copyPendingOwners();
    const resolved = new Map<RGATreeListNode, ElementEntry | undefined>();
    for (const node of this) {
      if (node.getElementEntry() || node.getOwner()) {
        continue;
      }
      const entry = this.resolveDeadSlotOwner(node, resolved);
      if (entry) {
        this.adoptDeadSlot(entry, node);
      }
    }
    this.pendingOwners = undefined;
  }

  /**
   * `copyPendingOwners` replaces each pending owner with its counterpart in
   * this list. An owner can be collected before the slots it left, and then has
   * none. Its slots still tell each other which moves killed them
   * (`HistoryContext.slotCovered`), so they share one copy of the old entry.
   */
  private copyPendingOwners(): void {
    const purged = new Map<ElementEntry, ElementEntry>();
    for (const [node, owner] of this.pendingOwners ?? []) {
      let entry =
        this.elementMapByCreatedAt.get(
          owner.elem.getCreatedAt().toIDString(),
        ) ?? purged.get(owner);
      if (!entry) {
        entry = new ElementEntry(owner.elem);
        entry.positionNode = owner.positionNode;
        purged.set(owner, entry);
      }
      this.pendingOwners!.set(node, entry);
    }
  }

  /**
   * `resolveDeadSlotOwner` follows the removedAt chain from the given slot
   * until a slot whose owner is known, and records the result in `resolved`
   * for every slot it passed. A slot already on the walk is recorded as
   * unowned before the walk leaves it, so a cycle ends at the first revisit
   * with no owner.
   */
  private resolveDeadSlotOwner(
    start: RGATreeListNode,
    resolved: Map<RGATreeListNode, ElementEntry | undefined>,
  ): ElementEntry | undefined {
    const path: Array<RGATreeListNode> = [];
    let entry: ElementEntry | undefined;
    let node: RGATreeListNode | undefined = start;
    while (node) {
      if (resolved.has(node)) {
        entry = resolved.get(node);
        break;
      }
      entry = this.deadSlotOwnerHint(node);
      if (entry) {
        break;
      }
      resolved.set(node, undefined);
      path.push(node);

      const removedAt = node.getRemovedAt();
      node = removedAt && this.nodeMapByCreatedAt.get(removedAt.toIDString());
    }
    for (const passed of path) {
      resolved.set(passed, entry);
    }
    return entry;
  }

  /**
   * `deadSlotOwnerHint` returns the owner of the given slot when the slot
   * itself tells it, without following its removedAt.
   */
  private deadSlotOwnerHint(node: RGATreeListNode): ElementEntry | undefined {
    return (
      node.getElementEntry() ??
      node.getOwner() ??
      this.pendingOwners?.get(node) ??
      this.elementMapByCreatedAt.get(node.getPositionCreatedAt().toIDString())
    );
  }

  /**
   * `restampMoves` gives every slot a restamped move created its new identity,
   * along with what names the move in this list: the register of the element it
   * placed and the removal of the slots it left dead. The new ticket has the
   * lamport of the old one, so the order of the slots stands. See
   * `ActorRestamps`.
   */
  public restampMoves(moves: ReadonlyMap<string, TimeTicket>): void {
    const of = (ticket?: TimeTicket) =>
      ticket && moves.get(ticket.toIDString());
    const first: Array<RGATreeListNode> = [];
    for (const node of this) {
      const createdAt = of(node.getPositionCreatedAt());
      if (createdAt && node.isFirstSlot()) {
        first.push(node);
      } else if (createdAt) {
        this.nodeMapByCreatedAt.delete(
          node.getPositionCreatedAt().toIDString(),
        );
        node.setPositionCreatedAt(createdAt);
        this.nodeMapByCreatedAt.set(createdAt.toIDString(), node);
      }
      const removedAt = of(node.getRemovedAt());
      if (removedAt) {
        node.setRemovedAt(removedAt);
      }
      const entry = node.getElementEntry();
      const movedAt = of(entry?.posMovedAt);
      if (entry && movedAt) {
        entry.posMovedAt = movedAt;
      }
    }
    // A slot that shared its ticket with one of the moves is alone under it
    // now.
    for (const node of first) {
      this.nodeMapByCreatedAt.set(
        node.getPositionCreatedAt().toIDString(),
        node,
      );
    }
  }

  /**
   * `isFirstSlot` reports whether the given ticket keys a slot that an insert
   * made. See `RGATreeListNode.isFirstSlot`.
   */
  public isFirstSlot(createdAt: TimeTicket): boolean {
    return !!this.nodeMapByCreatedAt.get(createdAt.toIDString())?.isFirstSlot();
  }

  /**
   * `holdsElement` reports whether this list holds the element of the given
   * creation time, removed or not. Unlike `getByID` it does not answer with a
   * slot another element was moved into.
   */
  public holdsElement(createdAt: TimeTicket): boolean {
    return this.elementMapByCreatedAt.has(createdAt.toIDString());
  }

  /**
   * `resolveHistoryAnchor` returns the position identity an undo or a redo
   * anchors on in place of `prev`, the anchor the operation captured when it
   * was pushed, or undefined when `prev` cannot be located at all. When the
   * result is not `prev`, the caller records the slot it places with
   * `HistoryContext.recordPlacement`.
   *
   * `prev` is returned unchanged unless it is a slot a peer may have
   * collected: one this replica purged, or one it holds dead under a removal
   * the context covers. Everything else is named as it was captured, so a
   * replica that has sent nothing and collected nothing undoes exactly what it
   * did. A collected or covered `prev` resolves to its place: through its
   * forwarding record when it has one, else, for a slot still held, the slot
   * itself. From there the result is the nearest slot in front that may be
   * named, or the head. The new ticket is newer than every slot here, so
   * "after the nearest nameable slot in front of a dead run" and "after the
   * dead slot" are the same visible place.
   *
   * `elementFirst` mirrors the operation's own call for a purged `prev`:
   * `insertAfter` falls back to an element identity, so an insert lands after
   * the element's current slot; `moveAfter` has no such fallback, so a move
   * tries the forwarding record first.
   */
  public resolveHistoryAnchor(
    prev: TimeTicket,
    ctx: HistoryContext,
    elementFirst: boolean,
  ): TimeTicket | undefined {
    const forward = ctx.getForward();
    const held = this.nodeMapByCreatedAt.get(prev.toIDString());

    let node: RGATreeListNode | undefined;
    if (held) {
      if (
        held === this.dummyHead ||
        !held.isRemoved() ||
        !ctx.slotCovered(held)
      ) {
        return prev;
      }
      node = this.forwardedPlace(prev, forward) ?? held;
    } else {
      // Either way the element's slot is named by its own identity: a replica
      // still holding the purged slot `prev` would resolve `prev` to that slot
      // instead and land somewhere else.
      const current = this.elementMapByCreatedAt.get(
        prev.toIDString(),
      )?.positionNode;
      node = elementFirst
        ? (current ?? this.forwardedPlace(prev, forward))
        : (this.forwardedPlace(prev, forward) ?? current);
      if (!node) {
        return;
      }
    }

    // A slot an earlier operation of this undo or redo walked over leads
    // straight to the front of its run. The slots this jumps over are left out
    // of `passed`: that operation recorded a placement for each of them.
    const walked: Array<RGATreeListNode> = [];
    let front: RGATreeListNode | undefined;
    while (node !== this.dummyHead) {
      const known = ctx.runFronts.get(node);
      if (!known) {
        if (!node.isRemoved() || !ctx.slotCovered(node)) {
          break;
        }
        walked.push(node);
      }
      front = known ?? node;
      node = front.getPrev()!;
    }
    for (const slot of walked) {
      ctx.runFronts.set(slot, front!);
    }
    ctx.passed = walked.map((slot) => slot.getPositionCreatedAt());
    return node.getPositionCreatedAt();
  }

  /**
   * `forwardedPlace` returns the node a forwarded anchor's place now follows,
   * or undefined when there is no forwarding record for it. A slot that is
   * still linked but has a record is followed too: what an undo or a redo
   * placed for it stands in front of it, and so does the place of everything
   * recorded in front of it.
   */
  private forwardedPlace(
    slot: TimeTicket,
    forward: SlotForwarding,
  ): RGATreeListNode | undefined {
    const key = slot.toIDString();
    if (!forward.has(key)) {
      return;
    }
    const next = followForwarding(forward, key);
    return next
      ? this.nodeMapByCreatedAt.get(next.toIDString())?.getPrev()
      : this.last;
  }

  /**
   * `addMovedElement` appends an element with explicit position
   * identity during snapshot restoration.
   */
  public addMovedElement(
    elem: CRDTElement,
    posCreatedAt: TimeTicket,
    posMovedAt: TimeTicket,
  ): void {
    const entry = new ElementEntry(elem);
    entry.posMovedAt = posMovedAt;

    const node = RGATreeListNode.createBarePosition(posCreatedAt);
    node.setElementEntry(entry);
    entry.positionNode = node;

    const prevNode = this.last;
    RGATreeListNode.insertNodeAfter(prevNode, node);
    this.last = node;

    this.nodeMapByIndex.insertAfter(prevNode.indexNode, node.indexNode);
    this.nodeMapByCreatedAt.set(posCreatedAt.toIDString(), node);
    this.elementMapByCreatedAt.set(elem.getCreatedAt().toIDString(), entry);
  }

  /**
   * `allNodes` returns all nodes including dead position nodes.
   */
  public allNodes(): Array<RGATreeListNode> {
    const nodes: Array<RGATreeListNode> = [];
    let current = this.dummyHead.getNext();
    while (current) {
      nodes.push(current);
      current = current.getNext();
    }
    return nodes;
  }

  /**
   * `toTestString` returns a String containing the meta data of the
   * node id for debugging purpose.
   */
  public toTestString(): string {
    const json = [];

    for (const node of this) {
      if (!node.getElementEntry()) {
        continue;
      }
      const elem = `${node.getCreatedAt().toIDString()}:${node
        .getValue()
        .toJSON()}`;
      if (node.isRemoved()) {
        json.push(`{${elem}}`);
      } else {
        json.push(`[${elem}]`);
      }
    }

    return json.join('');
  }

  // eslint-disable-next-line jsdoc/require-jsdoc
  public *[Symbol.iterator](): IterableIterator<RGATreeListNode> {
    let node = this.dummyHead.getNext();
    while (node) {
      yield node;
      node = node.getNext();
    }
  }
}

/**
 * `successorBarrierAt` returns the positioning ticket of the node that would
 * take over as `findNextBeforeExecutedAt`'s stopping point once the given node
 * is unlinked. Undefined at the tail: with nothing behind it, unlinking cannot
 * send an insert past anything.
 */
function successorBarrierAt(node: RGATreeListNode): TimeTicket | undefined {
  return node.getNext()?.getPositionedAt();
}
