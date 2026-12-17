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
  TimeTicket,
  TimeTicketSize,
} from '@yorkie-js/sdk/src/document/time/ticket';
import type * as Devtools from '@yorkie-js/sdk/src/devtools/types';
import { DataSize } from '@yorkie-js/sdk/src/util/resource';

/**
 * `CRDTElement` represents an element that has `TimeTicket`s.
 */
export abstract class CRDTElement {
  private createdAt: TimeTicket;
  private movedAt?: TimeTicket;
  private removedAt?: TimeTicket;

  constructor(createdAt: TimeTicket) {
    this.createdAt = createdAt;
  }

  /**
   * `getCreatedAt` returns the creation time of this element.
   */
  public getCreatedAt(): TimeTicket {
    return this.createdAt;
  }

  /**
   * `getID` returns the creation time of this element.
   */
  public getID(): TimeTicket {
    return this.createdAt;
  }

  /**
   * `getMovedAt` returns the move time of this element.
   */
  public getMovedAt(): TimeTicket | undefined {
    return this.movedAt;
  }

  /**
   * `getRemovedAt` returns the removal time of this element.
   */
  public getRemovedAt(): TimeTicket | undefined {
    return this.removedAt;
  }

  /**
   * `getPositionedAt` returns the time of this element when it was positioned
   * in the document by undo/redo or move operation.
   */
  public getPositionedAt(): TimeTicket {
    if (!this.movedAt) {
      return this.createdAt;
    }

    return this.movedAt;
  }

  /**
   * `setCreatedAt` sets the creation time of this element manually.
   */
  public setCreatedAt(createdAt: TimeTicket) {
    this.createdAt = createdAt;
  }

  /**
   * `setMovedAt` sets the move time of this element.
   */
  public setMovedAt(movedAt?: TimeTicket): boolean {
    if (!this.movedAt || (movedAt && movedAt.after(this.movedAt))) {
      this.movedAt = movedAt;
      return true;
    }

    return false;
  }

  /**
   * `setRemovedAt` sets the remove time of this element.
   */
  public setRemovedAt(removedAt?: TimeTicket): void {
    this.removedAt = removedAt;
  }

  /**
   * `renew` makes this copy the new element that every peer decodes when an
   * undo or a redo restores it into an array: created at the given time, never
   * moved and not removed. A copy keeps both times of the element it was taken
   * from, and the wire carries neither for a primitive or a counter, so the
   * replica that restored a value a peer had already removed would otherwise
   * be the only one to hold it as removed.
   */
  public renew(createdAt: TimeTicket): void {
    this.createdAt = createdAt;
    this.movedAt = undefined;
    this.removedAt = undefined;
  }

  /**
   * `restamp` replaces the removal and the move this element recorded with
   * what the given tickets map them to. `setMovedAt` would keep the later of
   * the two, and the new one need not be later. See `ActorRestamps`.
   */
  public restamp(executed: ReadonlyMap<string, TimeTicket>): void {
    const of = (ticket?: TimeTicket) =>
      ticket && (executed.get(ticket.toIDString()) ?? ticket);
    this.movedAt = of(this.movedAt);
    this.removedAt = of(this.removedAt);
  }

  /**
   * `remove` removes this element.
   */
  public remove(removedAt?: TimeTicket): boolean {
    if (
      removedAt &&
      removedAt.after(this.createdAt) &&
      (!this.removedAt || removedAt.after(this.removedAt))
    ) {
      // NOTE(chacha912): If it's a CRDTContainer, removedAt is marked only on
      // the top-level element, without marking all descendant elements. This
      // enhances the speed of deletion.
      this.removedAt = removedAt;
      return true;
    }

    return false;
  }

  /**
   * `isRemoved` check if this element was removed.
   */
  public isRemoved(): boolean {
    return !!this.removedAt;
  }

  /**
   * `getMetaUsage` returns the meta usage of this element.
   */
  public getMetaUsage(): number {
    let meta = 0;

    if (this.getCreatedAt()) {
      meta += TimeTicketSize;
    }

    if (this.getMovedAt()) {
      meta += TimeTicketSize;
    }
    if (this.getRemovedAt()) {
      meta += TimeTicketSize;
    }

    return meta;
  }

  /**
   * `getDataSize` returns the data usage of this element.
   */
  abstract getDataSize(): DataSize;

  abstract toJSON(): string;
  abstract toSortedJSON(): string;
  abstract toJSForTest(): Devtools.JSONElement;
  abstract deepcopy(): CRDTElement;
}

/**
 *
 * `CRDTContainer` represents CRDTArray or CRDtObject.
 */
export abstract class CRDTContainer extends CRDTElement {
  constructor(createdAt: TimeTicket) {
    super(createdAt);
  }

  /**
   * `subPathOf` returns the sub path of the given element.
   */
  abstract subPathOf(createdAt: TimeTicket): string | undefined;

  abstract purge(element: CRDTElement): void;

  /**
   * `purgeBarrierAt` is the element-side form of `GCParent.purgeBarrierAt`,
   * for a container whose purge unlinks a node of its RGA order (`CRDTArray`).
   */
  purgeBarrierAt?(element: CRDTElement): TimeTicket | undefined;

  abstract delete(createdAt: TimeTicket, executedAt: TimeTicket): CRDTElement;

  abstract getDescendants(
    callback: (elem: CRDTElement, parent: CRDTContainer) => boolean,
  ): void;

  /**
   * `get` returns the element of the given key or index. This method is called
   * by users. So it should return undefined if the element is removed.
   */
  abstract get(keyOrIndex: string | number): CRDTElement | undefined;

  /**
   * `getByID` returns the element of the given creation time. This method is
   * called by internal. So it should return the element even if the element is
   * removed.
   */
  abstract getByID(createdAt: TimeTicket): CRDTElement | undefined;
}
