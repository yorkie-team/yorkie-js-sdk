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

/**
 * Deepening. A marker made for a virtual node goes in at the level the view
 * gave the node, which can be the level of a real marker inside the node
 * (text typed at the root is at the level of the virtual paragraph that
 * holds it). Instead of rewriting the markers inside, the new marker carries
 * the extent it deepens (`FlatMarker.deepenEnd`): every token after it up to
 * and including `deepenEnd` is one level deeper.
 *
 * - A token's level in the tree is its stored level plus the number of
 *   identities of deepening markers, live or removed, whose extent holds it.
 *   Two markers made for the same virtual node (one identity) deepen once,
 *   and a materialized marker is not deepened by the markers of its own
 *   anchor (`FlatDeepening.depth`).
 * - A change writes a marker at the level it wants in the tree less the
 *   deepening at the place it goes in. So a change that knows a deepening
 *   marker is not deepened twice by it, and a concurrent change, which wrote
 *   from the levels before it, is deepened with what it wrote into.
 * - The extent is an RGA range: it holds what a concurrent change inserts
 *   inside it, and a deleted `deepenEnd` keeps its place (tombstone, ghost).
 * - A removed deepening marker still deepens. Deepening is a function of the
 *   token line alone, tombstones and ghosts included (GC keeps markers), the
 *   same on every replica that has the same changes.
 * - An undo does not remove the marker (`FlatTreeEditOperation.setLasting`).
 * - Nothing decided when an operation is applied reads a level (a range
 *   style write finds split copies by `FlatMarker.splitOf`), since levels
 *   depend on which deepening markers have arrived.
 *
 * It mirrors yorkie's pkg/document/crdt/flat_deepen.go.
 */
import type { RGATreeSplitNodeID } from '@yorkie-js/sdk/src/document/crdt/rga_tree_split';
import type { TimeTicket } from '@yorkie-js/sdk/src/document/time/ticket';
import type { FlatMarker } from '@yorkie-js/sdk/src/document/crdt/flat_tree';

/**
 * `FlatExtent` is the extent of a deepening marker a walk is in.
 */
type FlatExtent = {
  end: RGATreeSplitNodeID;
  key: string;
  anchor: string;
};

/**
 * `flatIdentityKey` is the identity of a materialized marker at the given
 * level in the tree, as a string: its type, level, anchor and column.
 */
export function flatIdentityKey(m: FlatMarker, level: number): string {
  return `${m.type}|${level}|${m.materialized ? m.materialized.key() : ''}|${m.colKey}`;
}

/**
 * `FlatDeepening` tracks the extents a walk of the token line is in: per
 * identity the number of its extents open, and per anchor the number of
 * identities open. The state it carries from token to token is the extents
 * open there, so a walk can start at any token given them (the block index
 * keeps the state at the start of every block).
 */
export class FlatDeepening {
  private open: Array<FlatExtent> = [];
  private count = new Map<string, number>();
  private byAnchor = new Map<string, number>();

  /**
   * `clone` copies this state.
   */
  public clone(): FlatDeepening {
    const d = new FlatDeepening();
    d.open = this.open.slice();
    d.count = new Map(this.count);
    d.byAnchor = new Map(this.byAnchor);
    return d;
  }

  /**
   * `snapshot` is a copy of this state to keep and never change (a block's
   * start): one shared empty state for every state with no extent open.
   */
  public snapshot(): FlatDeepening {
    return this.open.length ? this.clone() : emptyDeepening;
  }

  /**
   * `isEmpty` tells whether no extent is open.
   */
  public isEmpty(): boolean {
    return this.open.length === 0;
  }

  /**
   * `signature` identifies the state: two walks with the same signature give
   * every later token the same deepening.
   */
  public signature(): string {
    if (!this.open.length) {
      return '';
    }
    return this.open
      .map((e) => `${e.end.toIDString()}#${e.key}`)
      .sort()
      .join(',');
  }

  /**
   * `size` is the deepening of a token inserted right after the token the
   * walk is at: the number of identities open.
   */
  public size(): number {
    return this.count.size;
  }

  /**
   * `depth` is the deepening of a token the walk is at: the number of
   * identities whose extent holds it. A materialized marker is not deepened
   * by the markers of its own anchor: those are made for nodes that start
   * where it does, and its level is the one the view gave its node from the
   * real parent outside them all.
   */
  public depth(m?: FlatMarker): number {
    let n = this.count.size;
    if (n > 0 && m && m.materialized) {
      n -= this.byAnchor.get(m.materialized.key()) ?? 0;
    }
    return n;
  }

  /**
   * `step` moves the walk past a token at the given deepening: it opens the
   * token's extent when it is a deepening marker, and closes the extents
   * that end at it (`createdAt`, `offset` being its id).
   */
  public step(
    marker: FlatMarker | undefined,
    createdAt: TimeTicket,
    offset: number,
    depth: number,
  ): void {
    if (marker && marker.deepenEnd && marker.materialized) {
      const e: FlatExtent = {
        end: marker.deepenEnd,
        key: flatIdentityKey(marker, marker.getLevel() + depth),
        anchor: marker.materialized.key(),
      };
      this.open.push(e);
      const c = (this.count.get(e.key) ?? 0) + 1;
      this.count.set(e.key, c);
      if (c === 1) {
        this.byAnchor.set(e.anchor, (this.byAnchor.get(e.anchor) ?? 0) + 1);
      }
    }
    this.leave(createdAt, offset);
  }

  /**
   * `leave` closes the extents that end at the token of the given id.
   */
  private leave(createdAt: TimeTicket, offset: number): void {
    if (!this.open.length) {
      return;
    }
    const kept: Array<FlatExtent> = [];
    for (const e of this.open) {
      if (
        e.end.getOffset() === offset &&
        e.end.getCreatedAt().equals(createdAt)
      ) {
        const c = this.count.get(e.key)! - 1;
        if (c === 0) {
          this.count.delete(e.key);
          const a = this.byAnchor.get(e.anchor)! - 1;
          if (a === 0) {
            this.byAnchor.delete(e.anchor);
          } else {
            this.byAnchor.set(e.anchor, a);
          }
        } else {
          this.count.set(e.key, c);
        }
        continue;
      }
      kept.push(e);
    }
    this.open = kept;
  }
}

/**
 * `emptyDeepening` is the state with no extent open that blocks share (see
 * `FlatDeepening.snapshot`); it is never stepped.
 */
const emptyDeepening = new FlatDeepening();
