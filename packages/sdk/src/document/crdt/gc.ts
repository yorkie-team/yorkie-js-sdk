/*
 * Copyright 2024 The Yorkie Authors. All rights reserved.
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
import { DataSize } from '@yorkie-js/sdk/src/util/resource';
import type { VersionVector } from '@yorkie-js/sdk/src/document/time/version_vector';

/**
 * `GCPair` is a structure that represents a pair of parent and child for garbage
 * collection.
 */
export type GCPair = {
  parent: GCParent;
  child: GCChild;

  /**
   * `gcOnlySize` is set when the child's size was never counted in
   * `docSize.live`: a piece born removed by splitting an already-tombstoned
   * node, a tree node recreated already-tombstoned by a restore because its
   * parent has been removed since (see `CRDTTree.recreateFromSpan`), an
   * attribute tombstone duplicated by a value copy (a split, or a node
   * recreated from a span), or a tombstone registered by the full scan when
   * an element is registered (live only counts visible nodes there). When present,
   * `registerGCPair` adds this size to `docSize.gc` and leaves
   * `docSize.live` untouched, instead of moving the child's size from live
   * to gc.
   */
  gcOnlySize?: DataSize;
};

/**
 * `PurgeResult` is how much a purge changed the document by, besides
 * dropping the purged child, in live and in gc.
 */
export type PurgeResult = { live?: DataSize; gc?: DataSize };

/**
 * `GCParent` is an interface for the parent of the garbage collection target.
 */
export interface GCParent {
  /**
   * `purge` purges `node`. It may return how much the purge changed the rest
   * of the document by, such as the place, identity and ledger a ghost keeps
   * (see `RGATreeSplit.purgeToGhost`), so the root can keep the document
   * size right: the child's whole size leaves gc, and what the purge left
   * behind comes back.
   */
  purge(node: GCChild): PurgeResult | void;

  /**
   * `purgeBarrierAt` is an optional capability of a GC parent whose surviving
   * order is decided by which nodes are still linked.
   *
   * Every such container resolves a concurrent insert by walking forward from
   * the anchor and stopping at the first node whose positioning ticket does
   * not follow the insert: `RGATreeList.findNextBeforeExecutedAt`, the skip in
   * `RGATreeSplit.findNodeWithSplit`, and the sibling skip in
   * `CRDTTree.findNodesAndSplitText`. The walk reads the nodes currently
   * linked, tombstones included, so a tombstone with a small ticket is a hard
   * barrier that ends the walk. Purging it physically unlinks it, which means
   * collection mutates the input to the insertion rule: a replica that has
   * collected sends a still-in-flight insert past the node behind the
   * tombstone, a replica that has not does not, and the two orders never
   * reconverge.
   *
   * `removedAt` alone does not authorise the unlink. What does is the node
   * that would become the walk's new stopping point: once that node is
   * causally stable, every future insert carries a ticket after it, so every
   * future walk stops there whether or not the tombstone in front of it still
   * exists. This returns that successor's positioning ticket, which
   * `CRDTRoot.garbageCollect` requires the version vector to cover as well as
   * `removedAt`, or undefined when the child has no successor (or is not a
   * child of this kind) and unlinking it cannot move anything.
   *
   * Mirrors Go's `crdt.GCBarrier` (yorkie `ba82ed91`).
   */
  purgeBarrierAt?(node: GCChild): TimeTicket | undefined;
}

/**
 * `GCChild` is an interface for the child of the garbage collection target.
 */
export interface GCChild {
  toIDString(): string;
  getRemovedAt(): TimeTicket | undefined;
  getDataSize(): DataSize;

  /**
   * `heldFromPurge` is an optional capability of a child that has to outlive
   * the point where `removedAt` alone would release it.
   *
   * A Text node keeps a removal ledger: the deletions that removed it and
   * the undos that cancelled some of them. Once purged, the ledger is gone,
   * so the node may go only when a restore that later finds it missing can
   * answer as the ledger would. Until then `CRDTRoot.garbageCollect` skips it
   * without counting it as deferred: unlike a barrier, holding it back frees
   * nothing else, and a node held by two deletions nobody undoes stays
   * registered, and counted by `getGarbageLen`, for good.
   *
   * Mirrors Go's `crdt.GCHold`.
   */
  heldFromPurge?(vector: VersionVector): boolean;
}
