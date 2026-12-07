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

import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { TimeTicket } from '@yorkie-js/sdk/src/document/time/ticket';
import {
  RGATreeSplitNodeID,
  RGATreeSplitPos,
} from '@yorkie-js/sdk/src/document/crdt/rga_tree_split';
import {
  CRDTFlatTree,
  FlatAnchor,
  FlatGhost,
  FlatMarker,
  FlatToken,
  FlatTokens,
} from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import {
  FlatSchema,
  FlatTextType,
  FlatTreeRule,
  isInvalidFlatTreeRules,
  newFlatSchema,
} from '@yorkie-js/sdk/src/document/crdt/flat_rules';

const actor = '000000000000000000000001';
const tick = (n: number) => TimeTicket.of(BigInt(n), 0, actor);

/**
 * `flatParas` returns the tokens of paragraphs at level 1 holding texts, as
 * they are written without a schema: a p marker, a text marker and the
 * characters.
 */
function flatParas(...texts: Array<string>): Array<FlatToken> {
  const out: Array<FlatToken> = [];
  for (const s of texts) {
    out.push(new FlatMarker('p', 1), new FlatMarker(FlatTextType, 2));
    for (const ch of s) {
      out.push(ch);
    }
  }
  return out;
}

type SchemaVector = {
  accept: Record<string, Array<string>>;
  atomic: Array<string>;
  default: Record<string, string>;
  required: Array<string>;
  scoped: Array<string>;
  grid: { table: string; row: string; cell: string } | null;
};

/**
 * `vectorOf` is a derived schema as testdata/flat_rules.json writes it.
 */
function vectorOf(s: FlatSchema | undefined): SchemaVector | null {
  if (!s) {
    return null;
  }
  const sorted = (set: Set<string>) => [...set].sort();
  return {
    accept: Object.fromEntries(s.accept),
    atomic: sorted(s.atomic),
    default: Object.fromEntries(s.default),
    required: sorted(s.required),
    scoped: sorted(s.scoped),
    grid: s.grid ? { ...s.grid } : null,
  };
}

describe('FlatTree schema', () => {
  // The vectors are yorkie's pkg/document/crdt/testdata/flat_rules.json:
  // both SDKs must derive the same schema from the same rules.
  const file = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'testdata/flat_rules.json'), 'utf8'),
  ) as {
    cases: Array<{
      name: string;
      rules: Array<Record<string, unknown>>;
      schema: SchemaVector | null;
      error?: boolean;
    }>;
  };

  it('has vectors', () => {
    expect(file.cases.length).toBeGreaterThan(0);
  });

  for (const c of file.cases) {
    it(`derives the vector: ${c.name}`, () => {
      const rules: Array<FlatTreeRule> = c.rules.map((r) => ({
        nodeType: (r.node_type as string) ?? '',
        content: (r.content as string) ?? '',
        marks: (r.marks as string) ?? '',
        group: (r.group as string) ?? '',
        ...(r.table_role ? { tableRole: r.table_role as string } : {}),
        ...(r.scoped ? { scoped: true } : {}),
      }));
      if (c.error) {
        let err: unknown;
        try {
          newFlatSchema(rules);
        } catch (e) {
          err = e;
        }
        expect(isInvalidFlatTreeRules(err)).toBe(true);
        return;
      }
      expect(vectorOf(newFlatSchema(rules))).toEqual(c.schema);
    });
  }

  const rules: Array<FlatTreeRule> = [
    { nodeType: 'ul', content: 'li+', marks: '', group: '' },
    { nodeType: 'li', content: 'p+', marks: '', group: '' },
  ];

  it("corrects the view with the tree's own schema", () => {
    const tokens = () => [new FlatMarker('ul', 1)];
    const plain = CRDTFlatTree.create(tick(1), tokens(), 'root');
    expect(plain.toXML()).toBe('<root><ul></ul></root>');
    expect(plain.getSchema()).toBeUndefined();

    const ruled = CRDTFlatTree.create(tick(1), tokens(), 'root');
    ruled.setRules(rules);
    expect(ruled.toXML()).toBe('<root><ul><li><p></p></li></ul></root>');
    expect(plain.toXML()).toBe('<root><ul></ul></root>');
  });

  it('refuses bad rules and leaves the schema as it was', () => {
    const tree = CRDTFlatTree.create(tick(1), [], 'root');
    tree.setRules(rules);
    let err: unknown;
    try {
      tree.setRules([
        { nodeType: 'p', content: '(text', marks: '', group: '' },
      ]);
    } catch (e) {
      err = e;
    }
    expect(isInvalidFlatTreeRules(err)).toBe(true);
    expect(tree.getRules()).toEqual(rules);
    tree.setRules(undefined);
    expect(tree.getRules()).toBeUndefined();
    expect(tree.getSchema()).toBeUndefined();
  });

  it('counts the rules in the data size and copies them', () => {
    const plain = CRDTFlatTree.create(tick(1), flatParas('ab'), 'root');
    const ruled = CRDTFlatTree.create(tick(1), flatParas('ab'), 'root');
    const withScoped: Array<FlatTreeRule> = [
      ...rules,
      { nodeType: 'td', content: '', marks: '', group: '', scoped: true },
    ];
    ruled.setRules(withScoped);
    // ul li+ li p+ td: 11 UTF-16 units, 2 bytes each, and 1 for scoped
    expect(ruled.getDataSize().data).toBe(plain.getDataSize().data + 23);
    expect(ruled.getDataSize().meta).toBe(plain.getDataSize().meta);

    const cp = ruled.deepcopy();
    expect(cp.getRules()).toEqual(withScoped);
    expect(cp.getSchema()).toBe(ruled.getSchema());
    expect(cp.getDataSize()).toEqual(ruled.getDataSize());
  });
});

describe('CRDTFlatTree', () => {
  it('reads paragraphs as a Tree', () => {
    const tree = CRDTFlatTree.create(tick(1), flatParas('ab', 'cd'), 'root');
    expect(tree.toXML()).toBe('<root><p>ab</p><p>cd</p></root>');
    expect(tree.view().len()).toBe(8);
  });

  describe('folds markers made for one virtual node', () => {
    const anchor = RGATreeSplitNodeID.of(tick(1), 5);
    const mat = (id: RGATreeSplitNodeID | undefined, after: boolean) => {
      const m = new FlatMarker('p', 1);
      m.materialized = new FlatAnchor(id, after);
      return m;
    };
    const build = (...tokens: Array<FlatToken>) =>
      CRDTFlatTree.create(tick(1), tokens, 'root');

    it('markers with one identity are one node', () => {
      const tree = build(mat(anchor, false), 'a', mat(anchor, false), 'b');
      expect(tree.toXML()).toBe('<root><p>ab</p></root>');
    });

    it('an anchor after a token is another identity', () => {
      const tree = build(mat(anchor, false), 'a', mat(anchor, true), 'b');
      expect(tree.toXML()).toBe('<root><p>a</p><p>b</p></root>');
    });

    it('the start of the document is an identity too', () => {
      const tree = build(
        mat(undefined, false),
        'a',
        mat(undefined, false),
        'b',
      );
      expect(tree.toXML()).toBe('<root><p>ab</p></root>');
    });
  });

  it('revives removed tokens in place after a ghost purge', () => {
    const tree = CRDTFlatTree.create(tick(1), flatParas('abc'), 'root');
    const head = RGATreeSplitNodeID.of(tick(1), 0);
    // remove "b": tokens are p, text, a, b, c
    const from = RGATreeSplitPos.of(head, 3);
    const to = RGATreeSplitPos.of(head, 4);
    const [pairs, , spans] = tree.edit([from, to], undefined, tick(2));
    expect(spans.length).toBe(1);
    expect(tree.toXML()).toBe('<root><p>ac</p></root>');

    // GC keeps the removed run as a ghost and strips it in place; the span
    // holds its own copy.
    for (const pair of pairs) {
      pair.parent.purge(pair.child);
    }
    expect(spans[0].value.toString()).toBe('b');
    expect(tree.getGCPairs()).toEqual([]);

    tree.restore(spans, tick(3), from);
    expect(tree.toXML()).toBe('<root><p>abc</p></root>');
  });

  describe('refuses a restore it cannot refill', () => {
    // A restore span whose value has no character where a ghost lost one
    // would leave a live run holding a ghost: invisible, never collected and
    // encoded differently. It is refused before anything changes.
    const setup = () => {
      const tree = CRDTFlatTree.create(tick(1), flatParas('abcd'), 'root');
      const head = RGATreeSplitNodeID.of(tick(1), 0);
      const from = RGATreeSplitPos.of(head, 3);
      const to = RGATreeSplitPos.of(head, 5);
      const [pairs, , spans] = tree.edit([from, to], undefined, tick(2));
      for (const pair of pairs) {
        pair.parent.purge(pair.child);
      }
      return { tree, from, spans };
    };
    const cases: Record<string, Array<FlatToken>> = {
      'a marker where a character was': [new FlatMarker('p', 1), 'c'],
      'a ghost where a character was': ['b', FlatGhost],
      'fewer tokens than the span': ['b'],
    };
    for (const [name, value] of Object.entries(cases)) {
      it(name, () => {
        const { tree, from, spans } = setup();
        const xml = tree.toXML();
        const nodes = tree.toTestString();
        const size = tree.getDataSize();
        const bad = [{ ...spans[0], value: new FlatTokens(value) }];
        expect(tree.validateRestore(bad)?.message).toContain(
          'invalid restore span value',
        );
        expect(() => tree.restore(bad, tick(3), from)).toThrow(
          'invalid restore span value',
        );
        expect(tree.toXML()).toBe(xml);
        expect(tree.toTestString()).toBe(nodes);
        expect(tree.getDataSize()).toEqual(size);

        tree.restore(spans, tick(4), from);
        expect(tree.toXML()).toBe('<root><p>abcd</p></root>');
      });
    }
  });

  it('refills a ghost only when no character is missing', () => {
    const ghost = new FlatTokens([FlatGhost, FlatGhost]);
    ghost.ghost = true;
    const source = new FlatTokens(['a', new FlatMarker('p', 1)]);
    expect(ghost.fits(source, 0)).toBe(false);
    expect(() => ghost.refill(source, 0)).toThrow();
    expect(ghost.ghost).toBe(true);
    expect(ghost.tokens).toEqual([FlatGhost, FlatGhost]);

    const full = new FlatTokens(['x', 'b', 'c']);
    expect(ghost.fits(full, 1)).toBe(true);
    ghost.refill(full, 1);
    expect(ghost.ghost).toBe(false);
    expect(ghost.toString()).toBe('bc');

    // the kinds are checked on any run, not only on a ghost's characters
    const live = new FlatTokens(['a', new FlatMarker('p', 1)]);
    expect(live.fits(source, 0)).toBe(true);
    expect(live.fits(full, 1), 'a character for a marker').toBe(false);
    expect(full.fits(source, 0), 'a marker for a character').toBe(false);
    live.ghost = true;
    live.tokens[0] = FlatGhost;
    expect(live.fits(source, 0), 'a ghost keeps its kinds').toBe(true);
  });

  it('keeps a range write pending until GC purges it', () => {
    const tree = CRDTFlatTree.create(tick(1), flatParas('abc', 'def'), 'root');
    const markerID = RGATreeSplitNodeID.of(tick(1), 0);
    const last = RGATreeSplitNodeID.of(tick(1), 4);

    const [prevs, pairs, grew] = tree.setAttrs(
      markerID,
      [{ key: 'k', value: 'v', removed: false }],
      tick(2),
      last,
    );
    expect(prevs.length).toBe(1);
    expect(prevs[0].markerID.equals(markerID)).toBe(true);
    expect(prevs[0].writes).toEqual([{ key: 'k', value: '', removed: true }]);
    expect(pairs.length).toBe(1);
    expect(tree.toXML()).toBe('<root><p k="v">abc</p><p>def</p></root>');

    const marker = tree.findMarker(markerID)!;
    expect(marker.pending.length).toBe(1);
    expect(marker.pending[0].ticket.equals(tick(2))).toBe(true);
    expect(grew.live.data + grew.live.meta).toBeGreaterThan(0);

    const shrank = pairs[0].parent.purge(pairs[0].child) as {
      live?: { data: number; meta: number };
    };
    expect(tree.findMarker(markerID)!.pending).toEqual([]);
    expect(shrank.live!.data + shrank.live!.meta).toBeLessThan(0);
    expect(tree.getGCPairs()).toEqual([]);
    expect(tree.toXML()).toBe('<root><p k="v">abc</p><p>def</p></root>');
  });

  it('reports what a range write changed on each marker', () => {
    // a paragraph split in two: the second marker is a piece of the first
    const tokens = flatParas('ab', 'cd');
    const first = tokens[0] as FlatMarker;
    const second = tokens[4] as FlatMarker;
    first.set('a', '5', false, tick(10));
    second.set('a', '1', false, tick(1));
    second.splitOf = RGATreeSplitNodeID.of(tick(1), 0);
    const tree = CRDTFlatTree.create(tick(1), tokens, 'root');
    const firstID = RGATreeSplitNodeID.of(tick(1), 0);
    const secondID = RGATreeSplitNodeID.of(tick(1), 4);
    const last = RGATreeSplitNodeID.of(tick(1), 7);

    // a range write older than the first marker's value reaches only the
    // piece: what it changed there is all an undo has to write back
    let [prevs] = tree.setAttrs(
      firstID,
      [{ key: 'a', value: '3', removed: false }],
      tick(5),
      last,
    );
    expect(prevs.length).toBe(1);
    expect(prevs[0].markerID.equals(secondID)).toBe(true);
    expect(prevs[0].writes).toEqual([{ key: 'a', value: '1', removed: false }]);

    // a newer one changes both, each from its own value
    [prevs] = tree.setAttrs(
      firstID,
      [
        { key: 'a', value: '4', removed: false },
        { key: 'b', value: 'x', removed: false },
      ],
      tick(11),
      last,
    );
    expect(prevs.length).toBe(2);
    expect(prevs[0].markerID.equals(firstID)).toBe(true);
    expect(prevs[0].writes).toEqual([
      { key: 'a', value: '5', removed: false },
      { key: 'b', value: '', removed: true },
    ]);
    expect(prevs[1].markerID.equals(secondID)).toBe(true);
    expect(prevs[1].writes).toEqual([
      { key: 'a', value: '3', removed: false },
      { key: 'b', value: '', removed: true },
    ]);
  });

  it('undoes a range write on the pieces that still hold it', () => {
    // a paragraph split in three after a range write set a=3 on it at 5:
    // the second piece copied the write, the third was set since
    const tokens = flatParas('ab', 'cd', 'ef');
    const ids: Array<RGATreeSplitNodeID> = [];
    tokens.forEach((t, i) => {
      if (t instanceof FlatMarker && t.type === 'p') {
        ids.push(RGATreeSplitNodeID.of(tick(1), i));
      }
    });
    expect(ids.length).toBe(3);
    const markers = ids.map((id) => tokens[id.getOffset()] as FlatMarker);
    markers[0].set('a', '3', false, tick(5));
    markers[1].set('a', '3', false, tick(5));
    markers[2].set('a', '2', false, tick(7));
    markers[1].splitOf = ids[0];
    markers[2].splitOf = ids[0];
    const tree = CRDTFlatTree.create(tick(1), tokens, 'root');

    // the write changed the first marker from 1: the copy gets that back,
    // the piece set since keeps its value
    const undo = {
      ticket: tick(5),
      prevs: [
        {
          markerID: ids[0],
          writes: [{ key: 'a', value: '1', removed: false }],
        },
      ],
    };
    let targets = tree.undoTargets(ids[0], undefined, undo);
    expect(targets.length).toBe(2);
    expect(targets[0].markerID.equals(ids[0])).toBe(true);
    expect(targets[1].markerID.equals(ids[1])).toBe(true);
    expect(targets[1].writes).toEqual([
      { key: 'a', value: '1', removed: false },
    ]);

    // a piece the write changed gets its own previous value back, whatever
    // it holds now
    undo.prevs.push({
      markerID: ids[2],
      writes: [{ key: 'a', value: '9', removed: false }],
    });
    targets = tree.undoTargets(ids[0], undefined, undo);
    expect(targets.length).toBe(3);
    expect(targets[2].markerID.equals(ids[2])).toBe(true);
    expect(targets[2].writes).toEqual([
      { key: 'a', value: '9', removed: false },
    ]);

    // a write that did not change the first marker undoes no other piece
    undo.prevs = undo.prevs.slice(1);
    targets = tree.undoTargets(ids[0], undefined, undo);
    expect(targets.length).toBe(1);
    expect(targets[0].markerID.equals(ids[2])).toBe(true);
  });

  // The pieces split off a marker a range style changed, after the style:
  // each gets back what the marker it follows had before the style, and
  // each write is a range up to the next piece, so a copy a concurrent
  // split makes of the piece gets it too.
  it('undoes the pieces split off each marker a range write changed', () => {
    // A (align=left) and its piece B (align=center) were styled right at 5
    // by one range write; B' was split off B since, copying the write.
    const tokens = flatParas('ab', 'cd', 'ef');
    const ids: Array<RGATreeSplitNodeID> = [];
    tokens.forEach((t, i) => {
      if (t instanceof FlatMarker && t.type === 'p') {
        ids.push(RGATreeSplitNodeID.of(tick(1), i));
      }
    });
    expect(ids.length).toBe(3);
    for (const id of ids) {
      (tokens[id.getOffset()] as FlatMarker).set(
        'align',
        'right',
        false,
        tick(5),
      );
    }
    (tokens[ids[1].getOffset()] as FlatMarker).splitOf = ids[0];
    (tokens[ids[2].getOffset()] as FlatMarker).splitOf = ids[0];
    const tree = CRDTFlatTree.create(tick(1), tokens, 'root');
    const last = RGATreeSplitNodeID.of(tick(1), tokens.length);

    const left = [{ key: 'align', value: 'left', removed: false }];
    const center = [{ key: 'align', value: 'center', removed: false }];
    const undo = {
      ticket: tick(5),
      prevs: [
        { markerID: ids[0], writes: left },
        { markerID: ids[1], writes: center },
      ],
    };
    let targets = tree.undoTargets(ids[0], last, undo);
    expect(targets.length).toBe(3);
    [left, center, center].forEach((want, i) => {
      expect(targets[i].markerID.equals(ids[i])).toBe(true);
      expect(targets[i].writes, `piece ${i}`).toEqual(want);
    });
    expect(targets[0].last?.equals(ids[1])).toBe(true);
    expect(targets[1].last?.equals(ids[2])).toBe(true);
    expect(targets[2].last?.equals(last)).toBe(true);

    // A kept a value set since, so the style changed only B: B' still gets
    // B's previous value
    undo.prevs = undo.prevs.slice(1);
    targets = tree.undoTargets(ids[0], last, undo);
    expect(targets.length).toBe(2);
    expect(targets[0].markerID.equals(ids[1])).toBe(true);
    expect(targets[1].markerID.equals(ids[2])).toBe(true);
    expect(targets[1].writes).toEqual(center);
  });

  describe('wraps what its parent cannot take', () => {
    const rules: Array<FlatTreeRule> = [
      ['root', '(p | h1 | ul | table)*'],
      ['p', '(text | span | img)*'],
      ['h1', '(text | span | img)*'],
      ['span', 'text*'],
      ['ul', 'li+'],
      ['li', '(p | ul)+'],
      ['table', 'tr+'],
      ['tr', 'td+'],
      ['td', 'p+'],
      ['img', ''],
    ].map(([nodeType, content]) => ({
      nodeType,
      content,
      marks: '',
      group: '',
    }));
    const newTree = (tokens: Array<FlatToken>) => {
      const tree = CRDTFlatTree.create(tick(1), tokens, 'root');
      tree.setRules(rules);
      return tree;
    };
    const block = (...types: Array<string>): Array<FlatToken> => [
      ...types.map((t, i) => new FlatMarker(t, i + 1)),
      'x',
    ];

    it('text left at the root gets the default chain', () => {
      expect(newTree(block(FlatTextType)).toXML()).toBe(
        '<root><p>x</p></root>',
      );
    });

    it('a list item left at the root gets its list', () => {
      expect(newTree(block('li', 'p', FlatTextType)).toXML()).toBe(
        '<root><ul><li><p>x</p></li></ul></root>',
      );
    });

    it('a list item left in a paragraph leaves it for a list', () => {
      const tree = newTree([
        ...block('p', FlatTextType),
        new FlatMarker('li', 2),
        new FlatMarker('p', 3),
        'y',
      ]);
      expect(tree.toXML()).toBe(
        '<root><p>x</p><ul><li><p>y</p></li></ul></root>',
      );
    });

    it('an orphan cell gets its table and row', () => {
      expect(newTree(block('td', 'p', FlatTextType)).toXML()).toBe(
        '<root><table><tr><td><p>x</p></td></tr></table></root>',
      );
    });
  });
});
