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
import type { CRDTElement } from '@yorkie-js/sdk/src/document/crdt/element';
import type {
  ElementEntry,
  RGATreeListNode,
} from '@yorkie-js/sdk/src/document/crdt/rga_tree_list';

/**
 * `SlotForwarding` maps an anchor an undo or a redo can no longer name to the
 * slot whose front is the anchor's place, or to undefined for the tail. A
 * stacked operation captures its anchor when it is pushed and runs later; by
 * then the anchor may be a slot this replica has seen dead, which a peer may
 * already have collected, or one a local collection purged. The records are:
 *
 * - When a collection purges a slot, the slot that followed it. Everything
 *   inserted between its predecessor and that successor since then was
 *   inserted in front of it.
 * - When an undo or a redo resolves such an anchor, the slot it just placed.
 *   An insert after a slot lands right behind it, in front of what earlier
 *   inserts after the same slot placed, so the anchor's place is now in front
 *   of the newest one.
 * - For every other unnameable slot that resolution walked back over, the same
 *   placed slot, unless the slot already has a record. Those slots stand in
 *   front of the anchor, so their places are in front of what was placed for
 *   it, even though it now stands in front of them; an older record names a
 *   slot that stands in front of this one already.
 *
 * Keys are `TimeTicket.toIDString`, unique across a document, so one map
 * serves every array. See `RGATreeList.resolveHistoryAnchor`.
 */
export type SlotForwarding = Map<string, TimeTicket | undefined>;

/**
 * `compressForwarding` rewrites every record a key in `keep` names so it
 * points straight at the end of its chain, and drops every other record. It
 * runs right after a collection, while the records that collection added are
 * still present. The end of a chain is the first successor that is not itself
 * forwarded (a slot still present) or undefined (the tail): the same place the
 * chain resolves to, since nothing can sit between two slots that were
 * adjacent at purge time except what was inserted in front of both.
 */
export function compressForwarding(
  forward: SlotForwarding,
  keep: Set<string>,
): void {
  const ends: SlotForwarding = new Map();
  for (const key of keep) {
    if (!forward.has(key)) {
      continue;
    }
    let next = forward.get(key);
    // Bounded by the number of records, so a cycle cannot hang the walk.
    for (let i = 0; next && i < forward.size; i++) {
      const nextKey = next.toIDString();
      if (!forward.has(nextKey)) {
        break;
      }
      next = forward.get(nextKey);
    }
    ends.set(key, next);
  }
  forward.clear();
  for (const [key, next] of ends) {
    forward.set(key, next);
  }
}

/**
 * `HistoryContext` carries what an undo or a redo needs from outside the
 * operation. `Document` installs it on a root while it produces one
 * (`CRDTRoot.setHistoryContext`). A replay of a change that was already
 * produced runs with the same `OpSource.UndoRedo` but without a context: it
 * has to repeat the operations as they were sent.
 */
export class HistoryContext {
  /**
   * `forward` holds the forwarding records; an undo or a redo adds to it.
   */
  private readonly forward: SlotForwarding;

  // `isCovered` reports whether a peer may already have collected what was
  // removed at the given time: whether the vector this replica last sent
  // covers it. A removal it does not cover cannot be in any minimum synced
  // vector yet, because that includes this replica's row, and the row only
  // advances with a pack that also carries everything this replica produced
  // before it. Undefined means nothing is.
  private readonly isCovered?: (removedAt: TimeTicket) => boolean;

  /**
   * `underCovered` holds every element below a container whose removal is
   * covered. See `CRDTRoot.removedInReplay`, which fills it.
   */
  public underCovered?: Set<CRDTElement>;

  /**
   * `passed` holds the slots the last `RGATreeList.resolveHistoryAnchor`
   * walked back over, for `recordPlacement`.
   */
  public passed: Array<TimeTicket> = [];

  /**
   * `runFronts` maps every slot a resolution in this context walked back over
   * to the front slot of the run of unnameable slots it stands in, so each is
   * walked once however many operations are anchored in the run. The entries
   * stay valid for the whole undo or redo: it places slots only behind one
   * that may be named, so never inside a run, and it neither revives nor
   * purges a slot, nor makes one unnameable, since its own removals carry
   * tickets no sent vector covers.
   */
  public readonly runFronts: Map<RGATreeListNode, RGATreeListNode> = new Map();

  // `coveredMoves` caches `newestCoveredMove`, so operations anchored on one
  // slot do not each walk every move of its element. It stays valid for the
  // same reason `runFronts` does.
  private readonly coveredMoves: Map<ElementEntry, TimeTicket | undefined> =
    new Map();

  constructor(
    forward: SlotForwarding,
    isCovered?: (removedAt: TimeTicket) => boolean,
  ) {
    this.forward = forward;
    this.isCovered = isCovered;
  }

  /**
   * `getForward` returns the forwarding records.
   */
  public getForward(): SlotForwarding {
    return this.forward;
  }

  /**
   * `covered` reports whether a peer may already have collected what was
   * removed at the given time.
   */
  public covered(removedAt: TimeTicket): boolean {
    return this.isCovered?.(removedAt) ?? false;
  }

  /**
   * `slotCovered` reports whether a removed slot is one a peer may already
   * have collected. A slot left behind by a move, or born dead under a move
   * that beat it, is dead on every replica that has seen it and any newer move
   * of the same element, but replicas record different moves as its
   * `removedAt`: the one that beat it on arrival there. A peer may purge it
   * once its own record is covered, so this replica treats the slot as
   * collectable as soon as any newer move of its owner that it still holds is
   * covered, not only the one it recorded itself.
   */
  public slotCovered(node: RGATreeListNode): boolean {
    if (!this.isCovered) {
      return false;
    }
    const element = node.getElement();
    const removedAt = element ? element.getRemovedAt() : node.getRemovedAt();
    // A dead slot always records its removal; if one ever does not, treat it
    // as the oldest removal there is.
    if (!removedAt || this.covered(removedAt)) {
      return true;
    }

    const owner = node.getOwner();
    if (element || !owner) {
      return false;
    }
    const movedAt = this.newestCoveredMove(owner);
    return !!movedAt && movedAt.after(node.getPositionCreatedAt());
  }

  /**
   * `newestCoveredMove` returns the ticket of the newest slot the given element
   * has had that the context covers, or undefined when it covers none.
   */
  private newestCoveredMove(entry: ElementEntry): TimeTicket | undefined {
    if (this.coveredMoves.has(entry)) {
      return this.coveredMoves.get(entry);
    }
    let newest: TimeTicket | undefined;
    for (const slot of [entry.positionNode, ...(entry.deadSlots ?? [])]) {
      const movedAt = slot.getPositionCreatedAt();
      if ((!newest || movedAt.after(newest)) && this.covered(movedAt)) {
        newest = movedAt;
      }
    }
    this.coveredMoves.set(entry, newest);
    return newest;
  }

  /**
   * `recordPlacement` records that an undo or a redo resolved `anchor` and
   * placed the slot `placed` for it, so the anchor's place is now in front of
   * that slot, and so is the place of every slot the resolution walked back
   * over that has no record yet. Without the latter, a later operation
   * anchored on one of those slots walks back onto `placed` and lands behind
   * it, although its anchor stands in front of this one. See `SlotForwarding`.
   */
  public recordPlacement(anchor: TimeTicket, placed: TimeTicket): void {
    this.forward.set(anchor.toIDString(), placed);
    for (const slot of this.passed) {
      const key = slot.toIDString();
      if (!this.forward.has(key)) {
        this.forward.set(key, placed);
      }
    }
    this.passed = [];
  }
}
