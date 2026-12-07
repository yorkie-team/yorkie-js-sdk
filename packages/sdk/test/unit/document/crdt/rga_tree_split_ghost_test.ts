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

// Ghost purging of RGATreeSplit, ported from Go's
// rga_tree_split_ghost_internal_test.go.

import { describe, it, expect } from 'vitest';
import {
  GhostableValue,
  RestoreSpan,
  RGATreeSplit,
  RGATreeSplitNode,
  RGATreeSplitPos,
} from '@yorkie-js/sdk/src/document/crdt/rga_tree_split';
import { GCPair } from '@yorkie-js/sdk/src/document/crdt/gc';
import { CRDTTextValue } from '@yorkie-js/sdk/src/document/crdt/text';
import { CRDTRoot } from '@yorkie-js/sdk/src/document/crdt/root';
import { TimeTicket } from '@yorkie-js/sdk/src/document/time/ticket';
import { VersionVector } from '@yorkie-js/sdk/src/document/time/version_vector';
import { DataSize } from '@yorkie-js/sdk/src/util/resource';
import { YorkieError } from '@yorkie-js/sdk/src/util/error';
import { vi } from 'vitest';

const actorA = '000000000000000000000001';
const actorB = '000000000000000000000002';

/**
 * `ghostFault`, when armed, makes the GhostValues fail where
 * `validateRestore` has passed, which only a broken invariant can do:
 * `fits` answers false after `fitsOK` calls, and `refill` throws
 * when `refillFails`.
 */
const ghostFault = {
  armed: false,
  fitsOK: 0,
  calls: 0,
  refillFails: false,
};

/**
 * `GhostValue` is a ghostable run of characters for these tests: no element
 * type implements `GhostableValue` yet, and the ghost purge must work for any
 * value that does. A ghost keeps its length and drops its characters.
 */
class GhostValue implements GhostableValue {
  constructor(
    private s: string,
    private n = s.length,
    private ghost = false,
  ) {}

  /** `length` is the run length, kept by a ghost. */
  public get length(): number {
    return this.n;
  }

  /** `substring` copies a part of the run. */
  public substring(start: number, end = this.n): GhostValue {
    return new GhostValue(
      this.ghost ? '' : this.s.substring(start, end),
      end - start,
      this.ghost,
    );
  }

  /** `truncate` keeps the first `offset` characters in place. */
  public truncate(offset: number): void {
    if (!this.ghost) this.s = this.s.substring(0, offset);
    this.n = offset;
  }

  /** `getDataSize` counts the characters a ghost no longer holds. */
  public getDataSize(): DataSize {
    return { data: this.s.length * 2, meta: 0 };
  }

  /** `toString` is the run, empty for a ghost. */
  public toString(): string {
    return this.s;
  }

  /** `toGhost` strips the characters, keeping the length. */
  public toGhost(): void {
    this.s = '';
    this.ghost = true;
  }

  /** `fits` is true but under `ghostFault`: the tests give whole spans. */
  public fits(): boolean {
    if (ghostFault.armed) {
      ghostFault.calls++;
      return ghostFault.calls <= ghostFault.fitsOK;
    }
    return true;
  }

  /** `refill` gets the characters back from a removed span. */
  public refill(from: unknown, offset: number): void {
    if (ghostFault.armed && ghostFault.refillFails) {
      throw new Error('refill fault');
    }
    this.s = String(from).substring(offset, offset + this.n);
    this.ghost = false;
  }

  /** `isGhost` tells whether the run is a ghost. */
  public isGhost(): boolean {
    return this.ghost;
  }

  /** `canAbsorb` tells whether `next` is a ghost to join. */
  public canAbsorb(next: unknown): boolean {
    return next instanceof GhostValue && next.ghost;
  }

  /** `absorb` appends ghost `next`. */
  public absorb(next: unknown): void {
    this.n += (next as GhostValue).n;
  }
}

type Removed = {
  pairs: Array<GCPair>;
  spans: Array<RestoreSpan<GhostValue>>;
};

/**
 * `Replica` is one replica's list of GhostValues and its ticket source.
 */
class Replica {
  public s = RGATreeSplit.create<GhostValue>();
  public lamport = 0;

  constructor(ghostPurge: boolean) {
    this.s.setGhostPurge(ghostPurge);
  }

  /** `tick` returns the next ticket of `actor`. */
  public tick(actor: string): TimeTicket {
    this.lamport += 1;
    return TimeTicket.of(BigInt(this.lamport), 0, actor);
  }

  /** `edit` replaces [from, to) with `s` as `actor`. */
  public edit(actor: string, from: number, to: number, s = ''): Removed {
    const range: [RGATreeSplitPos, RGATreeSplitPos] = [
      this.s.indexToPos(from),
      this.s.indexToPos(to),
    ];
    const [, pairs, , , , spans] = this.s.edit(
      range,
      this.tick(actor),
      s ? new GhostValue(s) : undefined,
    );
    // The spans share the removed nodes' values. Callers turn them into the
    // reverse operation right away, so they never see a later purge strip
    // those values; copy them the same way.
    return {
      pairs,
      spans: spans.map((sp) => ({ ...sp, value: sp.value.substring(0) })),
    };
  }

  /** `purge` purges every pair and returns what the purges left in live. */
  public purge(pairs: Array<GCPair>): DataSize {
    const kept = { data: 0, meta: 0 };
    for (const pair of pairs) {
      const res = this.s.purge(pair.child as RGATreeSplitNode<GhostValue>);
      if (res?.live) {
        kept.data += res.live.data;
        kept.meta += res.live.meta;
      }
      expect(res?.gc).toBeUndefined();
    }
    return kept;
  }

  /** `restore` undoes a deletion as `actor` and returns its live diff. */
  public restore(actor: string, spans: Array<RestoreSpan<GhostValue>>) {
    return this.s.restore(spans, this.tick(actor))[3];
  }

  /** `nodes` are the nodes after the head. */
  public nodes(): Array<RGATreeSplitNode<GhostValue>> {
    const out = [];
    for (let n = this.s.getHead().getNext(); n; n = n.getNext()) out.push(n);
    return out;
  }

  /** `text` is the visible content. */
  public text(): string {
    return this.s.toString();
  }
}

describe('RGATreeSplit ghost purge', () => {
  it('keeps the place and identity of a purged node', () => {
    const f = new Replica(true);
    f.edit(actorA, 0, 0, 'abcd');
    const { pairs } = f.edit(actorA, 1, 3);
    expect(pairs.length).toBe(1);
    const node = pairs[0].child as RGATreeSplitNode<GhostValue>;

    const kept = f.purge(pairs);

    expect(f.text()).toBe('ad');
    expect(f.s.findNode(node.getID())).toBe(node);
    expect(node.getValue().isGhost()).toBe(true);
    expect(node.getValue().length).toBe(2);
    expect(kept).toEqual(node.getDataSize());
    expect(kept.data).toBe(0);
  });

  it('revives the ghost in place on an undo after the purge', () => {
    const purged = new Replica(true);
    const kept = new Replica(true);
    for (const f of [purged, kept]) {
      f.edit(actorA, 0, 0, 'abcd');
      f.edit(actorB, 2, 2, 'x'); // a neighbour that is not purged
    }
    const p = purged.edit(actorA, 1, 4);
    const k = kept.edit(actorA, 1, 4);
    purged.purge(p.pairs);

    const liveDiff = purged.restore(actorA, p.spans);
    kept.restore(actorA, k.spans);

    expect(purged.text()).toBe('abxcd');
    expect(purged.s.toTestString()).toBe(kept.s.toTestString());
    expect(liveDiff.data).toBeGreaterThan(0);
  });

  it('unlinks the node without ghost purging', () => {
    const f = new Replica(false);
    f.edit(actorA, 0, 0, 'abcd');
    const { pairs } = f.edit(actorA, 1, 3);
    const node = pairs[0].child as RGATreeSplitNode<GhostValue>;

    const kept = f.purge(pairs);

    expect(f.text()).toBe('ad');
    expect(kept).toEqual({ data: 0, meta: 0 });
    expect(f.nodes()).not.toContain(node);
  });

  it('unlinks a value that cannot be a ghost', () => {
    // With ghost purging on, a value that cannot be a ghost is unlinked as
    // before: kept in place it would never be collected.
    const s = RGATreeSplit.create<CRDTTextValue>();
    s.setGhostPurge(true);
    const tick = (l: number) => TimeTicket.of(BigInt(l), 0, actorA);
    s.edit(
      [s.indexToPos(0), s.indexToPos(0)],
      tick(1),
      CRDTTextValue.create('abcd'),
    );
    const [, pairs] = s.edit([s.indexToPos(1), s.indexToPos(3)], tick(2));
    expect(pairs.length).toBe(1);
    const node = pairs[0].child as RGATreeSplitNode<CRDTTextValue>;

    expect(s.purge(node)).toBeUndefined();
    expect(s.toString()).toBe('ad');
    expect(s.findNode(node.getID())).not.toBe(node);
  });
});

describe('RGATreeSplit ghost join', () => {
  it('joins neighbouring ghosts of one insertion and one actor', () => {
    const f = new Replica(true);
    f.edit(actorA, 0, 0, 'abcd');
    const b = f.edit(actorA, 1, 2);
    const c = f.edit(actorA, 1, 2);
    const before = f.nodes().length;

    const keptB = f.purge(b.pairs);
    const keptC = f.purge(c.pairs);

    expect(f.nodes().length).toBe(before - 1);
    const left = b.pairs[0].child as RGATreeSplitNode<GhostValue>;
    expect(left.getValue().length).toBe(2);
    expect({
      data: keptB.data + keptC.data,
      meta: keptB.meta + keptC.meta,
    }).toEqual(left.getDataSize());

    // an undo of the second deletion revives only its part of the ghost
    f.restore(actorA, c.spans);
    expect(f.text()).toBe('acd');
  });

  it('keeps ghosts of different actors apart', () => {
    const f = new Replica(true);
    f.edit(actorA, 0, 0, 'abcd');
    const b = f.edit(actorA, 1, 2);
    const c = f.edit(actorB, 1, 2);
    const before = f.nodes().length;

    f.purge(b.pairs);
    f.purge(c.pairs);

    expect(f.nodes().length).toBe(before);
  });
});

describe('CRDTRoot garbage collection', () => {
  for (const ghostPurge of [false, true]) {
    it(`counts what a purge leaves behind (ghost purge ${ghostPurge})`, () => {
      const f = new Replica(ghostPurge);
      f.edit(actorA, 0, 0, 'abcd');
      const { pairs } = f.edit(actorA, 1, 3);
      const node = pairs[0].child as RGATreeSplitNode<GhostValue>;

      const root = CRDTRoot.create();
      const docSize = (
        root as unknown as { docSize: { live: DataSize; gc: DataSize } }
      ).docSize;
      // registering moves the node's size from live to gc
      const size = node.getDataSize();
      root.registerGCPair(pairs[0]);
      const live = { ...docSize.live };
      expect(docSize.gc).toEqual(size);

      const vector = new VersionVector(new Map([[actorA, BigInt(f.lamport)]]));
      expect(root.garbageCollect(vector)).toBe(1);

      expect(docSize.gc).toEqual({ data: 0, meta: 0 });
      const ghost = ghostPurge ? node.getDataSize() : { data: 0, meta: 0 };
      expect(docSize.live).toEqual({
        data: live.data + ghost.data,
        meta: live.meta + ghost.meta,
      });
    });
  }
});

// A restore that fails after `validateRestore` passed, which only a broken
// invariant can make, returns what was done before it with the error, for
// the caller to account, instead of throwing it away. Ported from Go's
// TestGhostRestoreFailingMidway.
describe('RGATreeSplit restore failing midway', () => {
  // "ab" is removed and kept as a tombstone, "cd" removed and purged into a
  // ghost; the undo restores both spans, "ab" first.
  const setup = () => {
    const f = new Replica(true);
    f.edit(actorA, 0, 0, 'abcdef');
    const ab = f.edit(actorA, 0, 2);
    const cd = f.edit(actorA, 0, 2);
    f.purge(cd.pairs);
    expect(f.text()).toBe('ef');
    return { f, spans: [...ab.spans, ...cd.spans] };
  };
  const live = (f: Replica) => {
    const size = { data: 0, meta: 0 };
    for (const node of f.nodes()) {
      if (!node.isRemoved() || node.getValue().isGhost()) {
        size.data += node.getDataSize().data;
        size.meta += node.getDataSize().meta;
      }
    }
    return size;
  };

  it('a ghost refused past the check', () => {
    const { f, spans } = setup();
    // `validateRestore` asks each of the two pieces, the restore the ghost
    Object.assign(ghostFault, { armed: true, fitsOK: 2, calls: 0 });
    try {
      const [untombstoned, , , , , err] = f.s.restore(spans, f.tick(actorA));
      expect((err as YorkieError).code).toBe('ErrBrokenRestore');
      expect(untombstoned.length).toBe(1);
      expect(untombstoned[0].getValue().toString()).toBe('ab');
      expect(f.text()).toBe('abef');
    } finally {
      Object.assign(ghostFault, { armed: false, refillFails: false });
    }
  });

  it('a refill failing past the check', () => {
    const { f, spans } = setup();
    const before = live(f);
    Object.assign(ghostFault, {
      armed: true,
      fitsOK: 100,
      calls: 0,
      refillFails: true,
    });
    try {
      const [untombstoned, , , liveDiff, , err] = f.s.restore(
        spans,
        f.tick(actorA),
      );
      expect((err as YorkieError).code).toBe('ErrBrokenRestore');
      expect(((err as Error).cause as Error).message).toBe('refill fault');
      // the ghost is reported, so its pair is released, but stays counted
      // in live once; the tombstone revived moves its size from gc to live
      // when its pair is released, outside liveDiff
      expect(untombstoned.length).toBe(2);
      const after = live(f);
      const ab = untombstoned[0].getDataSize();
      expect({
        data: after.data - before.data,
        meta: after.meta - before.meta,
      }).toEqual({
        data: liveDiff.data + ab.data,
        meta: liveDiff.meta + ab.meta,
      });
    } finally {
      Object.assign(ghostFault, { armed: false, refillFails: false });
    }
  });

  it('a failure after the loop', () => {
    // "abcd" is removed whole and its middle restored, which splits the
    // tombstone: the remainders are pairs the caller has to register even
    // when locating the revived content then fails
    const f = new Replica(true);
    f.edit(actorA, 0, 0, 'abcd');
    const { spans } = f.edit(actorA, 0, 4);
    const middle = [
      { ...spans[0], start: 1, end: 3, value: new GhostValue('bc') },
    ];
    const spy = vi
      .spyOn(RGATreeSplit.prototype, 'findIndexesFromRange')
      .mockImplementation(() => {
        throw new Error('no index');
      });
    try {
      const [untombstoned, , , , pending, err] = f.s.restore(
        middle,
        f.tick(actorA),
      );
      expect((err as YorkieError).code).toBe('ErrBrokenRestore');
      expect(((err as Error).cause as Error).message).toBe('no index');
      expect(untombstoned.length).toBe(1);
      expect(pending.length).toBeGreaterThan(0);
    } finally {
      spy.mockRestore();
    }
    expect(f.text()).toBe('bc');
  });
});
