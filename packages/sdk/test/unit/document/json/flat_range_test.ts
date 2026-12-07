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

// A port of yorkie's test/conformance/flat_range_test.go (at the commit
// this port follows).
//
// Range style writes (pending_ranges): a style on an element is a range from
// its marker to the last token its author saw, so a marker someone split off
// concurrently gets it too. The write stays on the marker until every replica
// knows it; GC drops it then. These tests drive the replicas by hand to put
// the GC and the arrivals exactly where each case needs them.

import { describe, it, expect } from 'vitest';
import { fromBinary } from '@bufbuild/protobuf';
import { Document, Indexable } from '@yorkie-js/sdk/src/document/document';
import { FlatTree } from '@yorkie-js/sdk/src/yorkie';
import {
  CRDTFlatTree,
  FlatStyleRegion,
} from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { SnapshotSchema } from '@yorkie-js/sdk/src/api/yorkie/v1/resources_pb';
import { Change } from '@yorkie-js/sdk/src/document/change/change';
import { ChangePack } from '@yorkie-js/sdk/src/document/change/change_pack';
import { Checkpoint } from '@yorkie-js/sdk/src/document/change/checkpoint';
import {
  InitialVersionVector,
  VersionVector,
} from '@yorkie-js/sdk/src/document/time/version_vector';
import { shapeOf } from '@yorkie-js/sdk/test/conformance/runner';
import { spaceRules } from '@yorkie-js/sdk/test/conformance/flat_rules';

type Doc = Document<{ t: FlatTree }>;
type Changes = Array<Change<Indexable>>;

const DocKey = 'conformance';

/**
 * `hop` sends a pack through the protobuf converter.
 */
function hop(pack: ChangePack<Indexable>): ChangePack<Indexable> {
  return converter.fromChangePack<Indexable>(converter.toChangePack(pack));
}

/**
 * `minVV` is the element-wise minimum over the rows; an actor missing from a
 * row counts as 0.
 */
function minVV(rows: Array<VersionVector>): VersionVector {
  const actors = new Set<string>();
  for (const row of rows) {
    for (const [actor] of row) actors.add(actor);
  }
  const out = new VersionVector(new Map());
  for (const actor of actors) {
    let min: bigint | undefined;
    for (const row of rows) {
      const l = row.get(actor) ?? 0n;
      min = min === undefined || l < min ? l : min;
    }
    out.set(actor, min!);
  }
  return out;
}

const xmlOf = (d: Doc) => d.getRoot().t.toXML();

/**
 * `RangeReplicas` is n flat replicas on a fake server in minVV mode (Go's
 * rangeRun over the conformance run): every replica keeps a row, and an
 * ack carries the minVV of the rows.
 */
class RangeReplicas {
  docs: Array<Doc> = [];
  rows: Array<VersionVector> = [];
  clientSeq: Array<number> = [];

  constructor(n: number, root: unknown) {
    for (let i = 0; i < n; i++) {
      const d: Doc = new Document(DocKey);
      d.setActor(this.actor(i));
      this.docs.push(d);
      this.clientSeq.push(0);
    }
    this.docs[0].update((r) => {
      r.t = new FlatTree(root as any, { rules: spaceRules('') });
    });
    // no rows yet: the init's ack collects nothing
    const init = this.take(0, InitialVersionVector);
    for (let i = 1; i < n; i++) {
      this.apply(i, init, 0, InitialVersionVector);
    }
    for (const d of this.docs) d.clearHistory();
    this.rows = this.docs.map((d) => d.getVersionVector().deepcopy());
  }

  /**
   * `actor` is replica i's actor.
   */
  actor(i: number): string {
    return String(i + 1).padStart(24, '0');
  }

  /**
   * `apply` hands a pack to replica r through the converter.
   */
  apply(r: number, changes: Changes, seq: number, vv: VersionVector) {
    this.docs[r].applyChangePack(
      hop(
        ChangePack.create(DocKey, Checkpoint.of(0n, seq), false, changes, vv),
      ),
    );
  }

  /**
   * `take` collects replica r's local changes and acks them with the minVV
   * of the rows (Go's run.take: nothing is pending in the log).
   */
  take(r: number, vv?: VersionVector): Changes {
    const changes = hop(this.docs[r].createChangePack()).getChanges();
    if (!changes.length) return [];
    this.clientSeq[r] = changes[changes.length - 1].getID().getClientSeq();
    if (!vv) {
      this.rows[r] = this.docs[r].getVersionVector().deepcopy();
    }
    this.apply(r, [], this.clientSeq[r], vv ?? minVV(this.rows));
    return changes;
  }

  /**
   * `do` runs an op on replica r and returns its changes (not yet
   * delivered).
   */
  do(r: number, f: (t: FlatTree) => void): Changes {
    this.docs[r].update((root) => f(root.t));
    return this.take(r);
  }

  /**
   * `deliver` applies changes to replica r without collecting garbage.
   */
  deliver(r: number, changes: Changes) {
    this.apply(r, changes, 0, InitialVersionVector);
    this.rows[r] = this.docs[r].getVersionVector().deepcopy();
  }

  /**
   * `gc` collects on replica r what every replica knows (minVV of all
   * rows).
   */
  gc(r: number) {
    this.apply(r, [], 0, minVV(this.rows));
  }

  /**
   * `gcAll` collects on every replica.
   */
  gcAll() {
    for (let r = 0; r < this.docs.length; r++) this.gc(r);
  }

  /**
   * `pending` counts the range writes replica r still keeps.
   */
  pending(r: number): number {
    const tree = this.docs[r]
      .getRootObject()
      .get('t') as unknown as CRDTFlatTree;
    return tree.getGCPairs().filter((p) => p.child instanceof FlatStyleRegion)
      .length;
  }

  /**
   * `snapshotHasRange` tells whether replica r's snapshot still carries a
   * pending range write: a marker of the tree with pending_ranges.
   */
  snapshotHasRange(r: number): boolean {
    const bytes = converter.snapshotToBytes(
      this.docs[r].getRootObject(),
      new Map(),
    );
    const snapshot = fromBinary(SnapshotSchema, bytes);
    const body = snapshot.root?.body;
    if (body?.case !== 'jsonObject') return false;
    for (const member of body.value.nodes) {
      const elem = member.element?.body;
      if (elem?.case !== 'flatTree') continue;
      for (const node of elem.value.nodes) {
        for (const tok of node.value?.tokens ?? []) {
          if (
            tok.body.case === 'marker' &&
            tok.body.value.pendingRanges.length > 0
          ) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * `rebuild` returns a fresh replica r restored from its own snapshot
   * bytes, the way a client applies a snapshot pack from the server.
   */
  rebuild(r: number): Doc {
    const old = this.docs[r];
    const bytes = converter.snapshotToBytes(old.getRootObject(), new Map());
    const d: Doc = new Document(DocKey);
    d.setActor(this.actor(r));
    d.applyChangePack(
      hop(
        ChangePack.create(
          DocKey,
          Checkpoint.of(0n, this.clientSeq[r]),
          false,
          [],
          old.getVersionVector().deepcopy(),
          bytes,
        ),
      ),
    );
    return d;
  }

  /**
   * `assertAll` checks every replica shows want and survives a snapshot
   * rebuild.
   */
  assertAll(want: string) {
    this.docs.forEach((d, r) => {
      expect(xmlOf(d), `d${r + 1}`).toBe(want);
      const rebuilt = this.rebuild(r);
      expect(xmlOf(rebuilt), `d${r + 1} rebuilt`).toBe(want);
      expect(shapeOf(rebuilt as any), `d${r + 1} snapshot rebuild`).toBe(
        shapeOf(d as any),
      );
    });
  }
}

/**
 * `paras` is a root of paragraphs holding the given texts.
 */
function paras(...texts: Array<string>) {
  return {
    type: 'root',
    children: texts.map((s) => ({
      type: 'p',
      children: [{ type: 'text', value: s }],
    })),
  };
}

const styleK = (t: FlatTree) => t.style(0, 1, { k: 'v' });

describe('FlatRange', () => {
  // Go: TestFlatRangeGCDropsWrite. Once every replica knows the write, GC
  // drops it: no register on the marker, none in the snapshot, and the
  // style itself stays.
  it('drops the write once every replica knows it', () => {
    const x = new RangeReplicas(2, paras('abc', 'def'));
    const ch = x.do(0, styleK);
    expect(x.pending(0), 'the author keeps the write').toBe(1);
    x.deliver(1, ch);
    expect(x.pending(1), 'the receiver keeps it too until all know it').toBe(1);
    expect(x.snapshotHasRange(1), 'before GC the snapshot carries it').toBe(
      true,
    );

    x.gcAll();
    for (let r = 0; r < 2; r++) {
      expect(x.pending(r), `d${r + 1} after GC`).toBe(0);
      expect(x.snapshotHasRange(r), `d${r + 1} snapshot after GC`).toBe(false);
    }
    x.assertAll('<root><p k="v">abc</p><p>def</p></root>');
  });

  // Go: TestFlatRangeSplitArrivesBeforeGC. A split made concurrently and
  // arriving after the style (but before GC) gets the style on the part it
  // split off.
  it('styles the part a split arriving before GC took off', () => {
    const x = new RangeReplicas(3, paras('abc', 'def'));
    const style = x.do(0, styleK);
    const split = x.do(1, (t) => t.edit(2, 2, undefined, 1)); // a|bc
    x.deliver(2, style);
    x.deliver(2, split); // d3: the split arrives after the style
    x.deliver(0, split);
    x.deliver(1, style);
    x.gcAll();
    for (let r = 0; r < 3; r++) {
      expect(x.pending(r), `d${r + 1} after GC`).toBe(0);
    }
    x.assertAll('<root><p k="v">a</p><p k="v">bc</p><p>def</p></root>');
  });

  // Go: TestFlatRangeCutPaste. Cutting the paragraph and pasting it after
  // the next one, concurrently with the style: the pasted copy is new tokens
  // outside the range, so it does not get the style (as in the current Tree
  // and Yjs), and the replicas agree.
  it('does not style a cut and pasted copy', () => {
    const x = new RangeReplicas(2, paras('ab', 'cd'));
    const style = x.do(0, styleK);
    const move = x.do(1, (t) => {
      t.edit(0, 4, undefined, 0); // cut <p>ab</p>
      t.edit(4, 4, { type: 'p', children: [{ type: 'text', value: 'ab' }] }, 0);
    });
    x.deliver(0, move);
    x.deliver(1, style);
    x.gcAll();
    for (let r = 0; r < 2; r++) {
      expect(x.pending(r), `d${r + 1} after GC`).toBe(0);
    }
    x.assertAll('<root><p>cd</p><p>ab</p></root>');
  });

  // Go: TestFlatRangeWrapIntoList. Wrapping the paragraph into a list
  // concurrently with the style: the wrapped copy sits at another level, so
  // the range does not reach it; the replicas agree and GC drops the write.
  it('does not style a copy wrapped into a list', () => {
    const x = new RangeReplicas(2, paras('ab', 'cd'));
    const style = x.do(0, styleK);
    const wrap = x.do(1, (t) =>
      t.edit(
        0,
        4,
        {
          type: 'ul',
          children: [
            {
              type: 'li',
              children: [
                { type: 'p', children: [{ type: 'text', value: 'ab' }] },
              ],
            },
          ],
        },
        0,
      ),
    );
    x.deliver(0, wrap);
    x.deliver(1, style);
    x.gcAll();
    for (let r = 0; r < 2; r++) {
      expect(x.pending(r), `d${r + 1} after GC`).toBe(0);
    }
    x.assertAll('<root><ul><li><p>ab</p></li></ul><p>cd</p></root>');
  });

  // Go: TestFlatRangeSnapshotThenLateSplit. A snapshot taken while the write
  // is pending carries it: the replica rebuilt from it still gives the style
  // to a split that arrives later.
  it('keeps the write in a snapshot for a late split', () => {
    const x = new RangeReplicas(3, paras('abc', 'def'));
    const style = x.do(0, styleK);
    const split = x.do(1, (t) => t.edit(2, 2, undefined, 1));
    x.deliver(2, style);
    expect(x.snapshotHasRange(2)).toBe(true);
    x.docs[2] = x.rebuild(2); // d3 restarts from its snapshot
    x.deliver(2, split);
    x.deliver(0, split);
    x.deliver(1, style);
    x.gcAll();
    x.assertAll('<root><p k="v">a</p><p k="v">bc</p><p>def</p></root>');
  });

  // Go: TestFlatRangeLastCollectedThenSplit. The last token of the range is
  // collected while the write is pending, in an order the server allows (a
  // replica collects only once it holds every change on the server). d3 has
  // seen the removal of c but not the style; d2 holds everything and
  // collects c; then d3 splits the paragraph concurrently with the style.
  // The split-off part must get the style, and the range must still end at
  // c.
  it('styles a split after the last token of the range was collected', () => {
    const x = new RangeReplicas(3, paras('abc', 'de', 'fg'));
    const del = x.do(1, (t) => t.edit(3, 4)); // d2 removes c
    x.deliver(2, del); // d3 sees it
    const style = x.do(0, styleK); // d1 styles, range ends at c
    x.deliver(0, del); // d1's push-pull brings the removal
    x.deliver(1, style); // d2 now holds every change
    x.gc(1); // all know the removal: d2 collects c
    const split = x.do(2, (t) => t.edit(2, 2, undefined, 1)); // d3: a|b
    x.deliver(1, split);
    x.deliver(0, split);
    x.deliver(2, style);
    x.gcAll();
    x.assertAll('<root><p k="v">a</p><p k="v">b</p><p>de</p><p>fg</p></root>');
  });
});
