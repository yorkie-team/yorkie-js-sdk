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

// A port of yorkie's api/converter/flat_tree_test.go.

import { describe, it, expect } from 'vitest';
import { create, equals, toBinary } from '@bufbuild/protobuf';
import { converter, MaxFlatTreeTokens } from '@yorkie-js/sdk/src/api/converter';
import {
  ChangeIDSchema,
  ChangePackSchema,
  ChangeSchema,
  CheckpointSchema,
  FlatTreeAnchorSchema,
  FlatTreeMarker as PbFlatTreeMarker,
  FlatTreeMarkerSchema,
  FlatTreeNodeSchema,
  FlatTreePendingRangeSchema,
  FlatTreeRestoreSpan as PbFlatTreeRestoreSpan,
  FlatTreeRestoreSpanSchema,
  FlatTreeToken as PbFlatTreeToken,
  FlatTreeTokens as PbFlatTreeTokens,
  FlatTreeTokenSchema,
  FlatTreeTokensSchema,
  JSONElementSchema,
  JSONElementSimpleSchema,
  JSONElement_FlatTreeSchema,
  JSONElement_JSONObjectSchema,
  Operation as PbOperation,
  OperationSchema,
  Operation_FlatTreeEditSchema,
  RestoreMode as PbRestoreMode,
  Operation_SetSchema,
  RHTNodeSchema,
  RuleSchema,
  SnapshotSchema,
  TextNodeIDSchema,
  TextNodePosSchema,
  TimeTicketSchema,
  TreeNodeRuleSchema,
  ValueType,
} from '@yorkie-js/sdk/src/api/yorkie/v1/resources_pb';
import {
  InitialTimeTicket,
  TimeTicket,
} from '@yorkie-js/sdk/src/document/time/ticket';
import {
  RGATreeSplitNodeID,
  RGATreeSplitPos,
} from '@yorkie-js/sdk/src/document/crdt/rga_tree_split';
import {
  CRDTFlatTree,
  FlatAnchor,
  FlatMarker,
  FlatRestoreSpan,
  FlatToken,
  FlatTokens,
} from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import {
  FlatTableRoleCell,
  FlatTableRoleRow,
  FlatTableRoleTable,
  FlatTreeRule,
  InvalidFlatTreeRules,
} from '@yorkie-js/sdk/src/document/crdt/flat_rules';
import { CRDTObject } from '@yorkie-js/sdk/src/document/crdt/object';
import { Operation } from '@yorkie-js/sdk/src/document/operation/operation';
import { FlatTreeEditOperation } from '@yorkie-js/sdk/src/document/operation/flat_tree_edit_operation';
import { FlatTreeStyleOperation } from '@yorkie-js/sdk/src/document/operation/flat_tree_style_operation';
import { SetOperation } from '@yorkie-js/sdk/src/document/operation/set_operation';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';
import { Document } from '@yorkie-js/sdk/src/document/document';

const flatActor = '000000000000000000000001';
const flatTick = (lamport: number) =>
  TimeTicket.of(BigInt(lamport), 0, flatActor);

/**
 * `pbTick` is the Protobuf form of `flatTick` (the converter keeps its own
 * private).
 */
const pbTick = (lamport: number, actor = flatActor) =>
  create(TimeTicketSchema, {
    lamport: BigInt(lamport),
    delimiter: 0,
    actorId: converter.toUint8Array(actor),
  });
const pbInitialTick = () => pbTick(0, '000000000000000000000000');

const rule = (
  nodeType: string,
  content: string,
  extra: Partial<FlatTreeRule> = {},
): FlatTreeRule => ({ nodeType, content, marks: '', group: '', ...extra });

// flatSampleRules is the view schema of the sample: a grid, a scoped type
// and every field of a rule.
const flatSampleRules: Array<FlatTreeRule> = [
  rule('root', '(p | table)*'),
  rule('p', 'text*', { marks: 'bold', group: 'block' }),
  rule('table', 'tr+', { group: 'block', tableRole: FlatTableRoleTable }),
  rule('tr', 'td+', { tableRole: FlatTableRoleRow }),
  rule('td', 'p+', { tableRole: FlatTableRoleCell }),
  rule('li', 'p+', { scoped: true }),
];

/**
 * `flatSample` builds a FlatTree whose tokens use every stored field: a
 * table cell with a column key and attributes, a materialized marker
 * anchored after a token and one at the start of the document, a deepening
 * split copy at a stored level below 1, a pending range write, a scoped run
 * and a ghost.
 */
function flatSample(): CRDTFlatTree {
  const created = flatTick(1);
  const id = (offset: number) => RGATreeSplitNodeID.of(created, offset);
  const start = new FlatMarker('p', 1);
  start.materialized = new FlatAnchor();
  const cell = new FlatMarker('td', 3);
  cell.colKey = '1:0:col';
  cell.attrs = [
    { key: 'k', value: 'v', removed: false, updatedAt: flatTick(1) },
  ];
  const after = new FlatMarker('p', 4);
  after.materialized = new FlatAnchor(id(2), true);
  const keyed = new FlatMarker('li', -1);
  keyed.materialized = new FlatAnchor(id(9));
  keyed.deepenEnd = id(10);
  keyed.splitOf = id(3);
  const tokens: Array<FlatToken> = [
    start,
    'a',
    '😀',
    new FlatMarker('table', 1),
    new FlatMarker('tr', 2),
    cell,
    after,
    'b',
    keyed,
    'c',
    'd',
  ];
  const tree = CRDTFlatTree.create(created, tokens, 'root');
  tree.setRules(flatSampleRules);

  // a range write on the cell, still pending
  const cellID = id(5);
  const [, pairs] = tree.setAttrs(
    cellID,
    [
      { key: 'x', value: '1', removed: false },
      { key: 'k', value: '', removed: true },
    ],
    flatTick(2),
    id(7),
  );
  expect(pairs.length).toBe(1);

  // a run inserted under the cell's scope
  const pos = RGATreeSplitPos.of(id(0), 8);
  tree.edit([pos, pos], new FlatTokens(['z'], cellID), flatTick(3));

  // remove "cd" and strip it to a ghost
  const tail = id(8);
  const [removed] = tree.edit(
    [RGATreeSplitPos.of(tail, 1), RGATreeSplitPos.of(tail, 3)],
    undefined,
    flatTick(4),
  );
  for (const pair of removed) {
    pair.parent.purge(pair.child);
  }
  return tree;
}

/**
 * `objectBytes` encodes an object holding the tree under "t".
 */
function objectBytes(tree: CRDTFlatTree): Uint8Array {
  const obj = CRDTObject.create(InitialTimeTicket);
  obj.set('t', tree, tree.getCreatedAt());
  return converter.objectToBytes(obj);
}

/**
 * `flatRoundTrip` sends the tree through the snapshot encoding.
 */
function flatRoundTrip(tree: CRDTFlatTree): CRDTFlatTree {
  const decoded = converter.bytesToObject(objectBytes(tree));
  const out = decoded.get('t');
  expect(out).toBeInstanceOf(CRDTFlatTree);
  return out as unknown as CRDTFlatTree;
}

/**
 * `decodeOps` reads Protobuf operations as the converter reads them off the
 * wire (`fromOperation` is private; `bytesToOperation` wraps it).
 */
function decodeOps(pbOps: Array<PbOperation>): Array<Operation> {
  return pbOps.map((pb) =>
    converter.bytesToOperation(toBinary(OperationSchema, pb)),
  );
}

/**
 * `errorOf` returns what `f` throws.
 */
function errorOf(f: () => unknown): unknown {
  try {
    f();
  } catch (e) {
    return e;
  }
  return undefined;
}

describe('FlatTree converter', () => {
  it('TestFlatTreeSnapshot', () => {
    const tree = flatSample();
    const got = flatRoundTrip(tree);

    expect(got.toTestString()).toBe(tree.toTestString());
    // Go compares MarshalTokens; JS has no such method, so the live tokens
    // and the JSON of the view stand in for it.
    expect(got.toString()).toBe(tree.toString());
    expect(got.toJSON()).toBe(tree.toJSON());
    expect(got.getDataSize()).toEqual(tree.getDataSize());
    expect(got.getRules()).toEqual(flatSampleRules);
    expect(got.getSchema()).toEqual(tree.getSchema());
    expect(got.toXML()).toBe(tree.toXML());
    // the pending range write comes back as GC
    expect(got.getGCPairs().length).toBe(tree.getGCPairs().length);

    let ghosts = 0;
    let scoped = 0;
    for (const node of got.getRGA()) {
      const value = node.getValue();
      if (!value) {
        continue;
      }
      if (value.ghost) {
        ghosts++;
      }
      if (value.scope) {
        scoped++;
      }
    }
    expect(ghosts).toBe(1);
    expect(scoped).toBe(1);

    const cell = got.findMarker(RGATreeSplitNodeID.of(flatTick(1), 5));
    expect(cell).toBeDefined();
    expect(cell!.colKey).toBe('1:0:col');
    expect(cell!.pending.length).toBe(1);
    expect(flatTick(2).compare(cell!.pending[0].ticket)).toBe(0);

    const start = got.findMarker(RGATreeSplitNodeID.of(flatTick(1), 0));
    // the start of the document is still materialized
    expect(start!.materialized).toBeDefined();
    expect(start!.materialized!.id).toBeUndefined();

    const keyed = got.findMarker(RGATreeSplitNodeID.of(flatTick(1), 8))!;
    expect(keyed.getLevel()).toBe(-1);
    expect(keyed.deepenEnd).toBeDefined();
    expect(
      keyed.deepenEnd!.equals(RGATreeSplitNodeID.of(flatTick(1), 10)),
    ).toBe(true);
    expect(keyed.splitOf).toBeDefined();
    expect(keyed.splitOf!.equals(RGATreeSplitNodeID.of(flatTick(1), 3))).toBe(
      true,
    );

    // a second trip gives the same bytes
    expect(objectBytes(got)).toEqual(objectBytes(tree));
  });

  it('TestFlatTreeOperations', () => {
    const created = flatTick(1);
    const id = RGATreeSplitNodeID.of(created, 3);
    const pos = RGATreeSplitPos.of(id, 1);
    const marker = new FlatMarker('p', 2);
    marker.materialized = new FlatAnchor(id);
    marker.colKey = 'c';
    const content = new FlatTokens([marker, 'x'], id);
    const span: FlatRestoreSpan = {
      createdAt: created,
      start: 2,
      end: 4,
      value: new FlatTokens(['a', 'b']),
    };
    const ops: Array<Operation> = [
      FlatTreeEditOperation.create(created, pos, pos, content, flatTick(5)),
      FlatTreeEditOperation.create(
        created,
        pos,
        pos,
        undefined,
        flatTick(6),
        [span],
        'restore',
      ),
      FlatTreeStyleOperation.create(
        created,
        id,
        [
          { key: 'k', value: 'v', removed: false },
          { key: 'r', value: '', removed: true },
        ],
        RGATreeSplitNodeID.of(created, 9),
        flatTick(7),
      ),
      FlatTreeStyleOperation.create(
        created,
        id,
        [{ key: 'k', value: 'w', removed: false }],
        undefined,
        flatTick(8),
      ),
    ];
    const pbOps = ops.map((op) => converter.toOperation(op));
    const pbEdit = pbOps[0].body;
    expect(pbEdit.case).toBe('flatTreeEdit');
    if (pbEdit.case !== 'flatTreeEdit') {
      return;
    }
    // an edit carries its scope outside the tokens
    expect(pbEdit.value.content?.scope).toBeUndefined();
    expect(pbEdit.value.scope).toBeDefined();

    const got = decodeOps(pbOps);
    const again = got.map((op) => converter.toOperation(op));
    pbOps.forEach((pb, i) => {
      expect(equals(OperationSchema, pb, again[i]), `op ${i}`).toBe(true);
    });

    const edit = got[0] as FlatTreeEditOperation;
    expect(edit.getContent()!.scope!.equals(id)).toBe(true);
    const first = edit.getContent()!.tokens[0] as FlatMarker;
    expect(first.colKey).toBe('c');
    expect(first.getLevel()).toBe(2);
    expect((got[3] as FlatTreeStyleOperation).getLast()).toBeUndefined();
    expect(
      (got[2] as FlatTreeStyleOperation)
        .getLast()!
        .equals(RGATreeSplitNodeID.of(created, 9)),
    ).toBe(true);
  });

  describe('TestFlatTreeRules', () => {
    it('a Set carries the rules', () => {
      const tree = CRDTFlatTree.create(flatTick(2), [], 'root');
      tree.setRules(flatSampleRules);
      const set = SetOperation.create(
        't',
        tree,
        InitialTimeTicket,
        flatTick(2),
      );
      const [op] = decodeOps([converter.toOperation(set)]);
      const got = (op as SetOperation).getValue();
      expect(got).toBeInstanceOf(CRDTFlatTree);
      const flat = got as unknown as CRDTFlatTree;
      expect(flat.getRules()).toEqual(flatSampleRules);
      expect(flat.getSchema()?.grid).toBeDefined();
    });

    // Go checks FromRules(ToRules(rules)); the JS SDK only reads a project
    // schema's rules (fromSchemaRules), so the Protobuf rules are built by
    // hand and read back.
    it("a project schema's rules carry table_role and scoped", () => {
      const pbRules = [
        create(RuleSchema, {
          path: '$.t',
          type: 'yorkie.Tree',
          treeNodes: [
            create(TreeNodeRuleSchema, {
              nodeType: 'tr',
              content: 'td+',
              tableRole: 'row',
            }),
            create(TreeNodeRuleSchema, {
              nodeType: 'body',
              content: 'p+',
              scoped: true,
            }),
            create(TreeNodeRuleSchema, {
              nodeType: 'p',
              content: 'text*',
              marks: 'bold',
              group: 'block',
            }),
          ],
        }),
      ];
      expect(converter.fromSchemaRules(pbRules)).toEqual([
        {
          path: '$.t',
          type: 'yorkie.Tree',
          treeNodes: [
            rule('tr', 'td+', { tableRole: 'row' }),
            rule('body', 'p+', { scoped: true }),
            rule('p', 'text*', { marks: 'bold', group: 'block' }),
          ],
        },
      ]);
    });

    it('no rules stay none', () => {
      const got = flatRoundTrip(CRDTFlatTree.create(flatTick(1), [], 'root'));
      expect(got.getRules()).toBeUndefined();
      expect(got.getSchema()).toBeUndefined();
    });

    describe('rules that make no schema are refused', () => {
      const cases: Record<
        string,
        Array<{ nodeType?: string; content?: string; tableRole?: string }>
      > = {
        'unparsable content': [{ nodeType: 'p', content: '(text' }],
        'bad table role': [{ nodeType: 't', tableRole: 'column' }],
        'partial grid': [{ nodeType: 'tr', content: 'x+', tableRole: 'row' }],
        'no node type': [{ content: 'p*' }],
      };
      for (const [name, rules] of Object.entries(cases)) {
        it(name, () => {
          const pbTree = create(JSONElement_FlatTreeSchema, {
            createdAt: pbTick(1),
            rootType: 'root',
            rules: rules.map((r) => create(TreeNodeRuleSchema, r)),
          });
          const bytes = toBinary(
            JSONElementSchema,
            create(JSONElementSchema, {
              body: { case: 'flatTree', value: pbTree },
            }),
          );
          const pbOp = create(OperationSchema, {
            body: {
              case: 'set',
              value: create(Operation_SetSchema, {
                parentCreatedAt: pbInitialTick(),
                key: 't',
                value: create(JSONElementSimpleSchema, {
                  type: ValueType.FLAT_TREE,
                  createdAt: pbTick(1),
                  value: bytes,
                }),
                executedAt: pbTick(1),
              }),
            },
          });
          const err = errorOf(() => decodeOps([pbOp]));
          // Go: ErrorIs(err, ErrInvalidFlatTreeRules)
          expect(err).toBeInstanceOf(YorkieError);
          expect((err as YorkieError).code).toBe(Code.ErrInvalidArgument);
          expect((err as YorkieError).message).toContain(InvalidFlatTreeRules);
        });
      }
    });
  });

  describe('TestFlatTreeMarkerValidation', () => {
    const encode = (m: PbFlatTreeMarker) =>
      create(OperationSchema, {
        body: {
          case: 'flatTreeEdit',
          value: create(Operation_FlatTreeEditSchema, {
            parentCreatedAt: pbTick(1),
            from: create(TextNodePosSchema, { createdAt: pbTick(1) }),
            to: create(TextNodePosSchema, { createdAt: pbTick(1) }),
            executedAt: pbTick(2),
            content: create(FlatTreeTokensSchema, {
              tokens: [
                create(FlatTreeTokenSchema, {
                  body: { case: 'marker', value: m },
                }),
              ],
            }),
          }),
        },
      });
    const cases: Record<string, PbFlatTreeMarker> = {
      'deepen_end not materialized': create(FlatTreeMarkerSchema, {
        type: 'p',
        level: 1,
        deepenEnd: create(TextNodeIDSchema, { createdAt: pbTick(1) }),
      }),
      'anchor after no token': create(FlatTreeMarkerSchema, {
        type: 'p',
        level: 1,
        materialized: create(FlatTreeAnchorSchema, { after: true }),
      }),
      'pending without ticket': create(FlatTreeMarkerSchema, {
        type: 'p',
        level: 1,
        pendingRanges: [create(FlatTreePendingRangeSchema, {})],
      }),
    };
    for (const [name, m] of Object.entries(cases)) {
      it(name, () => {
        expect(() => decodeOps([encode(m)])).toThrow();
      });
    }

    it('a valid marker passes', () => {
      const m = create(FlatTreeMarkerSchema, {
        type: 'p',
        level: 0,
        materialized: create(FlatTreeAnchorSchema, {}),
        deepenEnd: create(TextNodeIDSchema, { createdAt: pbTick(1) }),
      });
      expect(() => decodeOps([encode(m)])).not.toThrow();
    });

    // Go checks ErrorIs(err, ErrInvalidFlatTreeMarker); the JS converter has
    // no separate marker error, so the code and the message that names the
    // marker's fault stand in for it.
    it('a marker error names the marker', () => {
      const m = create(FlatTreeMarkerSchema, {
        type: 'p',
        level: 1,
        materialized: create(FlatTreeAnchorSchema, { after: true }),
      });
      const err = errorOf(() => decodeOps([encode(m)]));
      expect(err).toBeInstanceOf(YorkieError);
      expect((err as YorkieError).code).toBe(Code.ErrInvalidArgument);
      expect((err as YorkieError).message).toBe(
        'flat tree: materialized after no token',
      );
    });
  });
  describe('TestFlatTreeTokenValidation', () => {
    const ghosts = (n: number): PbFlatTreeToken =>
      create(FlatTreeTokenSchema, { body: { case: 'ghost', value: n } });
    const chars = (v: string): PbFlatTreeToken =>
      create(FlatTreeTokenSchema, { body: { case: 'chars', value: v } });
    const edit = (
      content?: PbFlatTreeTokens,
      ...spans: Array<PbFlatTreeRestoreSpan>
    ) =>
      create(OperationSchema, {
        body: {
          case: 'flatTreeEdit',
          value: create(Operation_FlatTreeEditSchema, {
            parentCreatedAt: pbTick(1),
            from: create(TextNodePosSchema, { createdAt: pbTick(1) }),
            to: create(TextNodePosSchema, { createdAt: pbTick(1) }),
            executedAt: pbTick(2),
            content,
            restoreSpans: spans,
            restoreMode: spans.length
              ? PbRestoreMode.RESTORE
              : PbRestoreMode.UNSPECIFIED,
          }),
        },
      });
    const span = (start: number, end: number, value: PbFlatTreeTokens) =>
      create(FlatTreeRestoreSpanSchema, {
        createdAt: pbTick(1),
        start,
        end,
        value,
      });
    const tokens = (...ts: Array<PbFlatTreeToken>) =>
      create(FlatTreeTokensSchema, { tokens: ts });

    const cases: Record<string, PbOperation> = {
      // a ghost count asks for a token each before anything else is read
      'edit content asking for 2^32-1 ghosts': edit(
        tokens(ghosts(2 ** 32 - 1)),
      ),
      'edit content asking for more tokens than the limit': edit(
        tokens(ghosts(MaxFlatTreeTokens + 1)),
      ),
      'ghost characters in edit content': edit(tokens(chars('a'), ghosts(2))),
      'ghost flag on edit content': edit(
        create(FlatTreeTokensSchema, { ghost: true, tokens: [chars('a')] }),
      ),
      'ghost characters in a restore span': edit(
        undefined,
        span(0, 2, tokens(ghosts(2))),
      ),
      'a restore span asking for 2^32-1 ghosts': edit(
        undefined,
        span(0, 2 ** 30, tokens(ghosts(2 ** 32 - 1))),
      ),
      'ghost flag on a restore span': edit(
        undefined,
        span(
          0,
          1,
          create(FlatTreeTokensSchema, { ghost: true, tokens: [chars('a')] }),
        ),
      ),
      'a token without a body': edit(tokens(create(FlatTreeTokenSchema, {}))),
    };
    for (const [name, op] of Object.entries(cases)) {
      it(name, () => {
        const err = errorOf(() => decodeOps([op]));
        expect(err).toBeInstanceOf(YorkieError);
        expect((err as YorkieError).code).toBe(Code.ErrInvalidArgument);
      });
    }

    it('a restore span longer than its range is refused', () => {
      const err = errorOf(() =>
        decodeOps([edit(undefined, span(0, 1, tokens(chars('ab'))))]),
      );
      expect((err as YorkieError).code).toBe(Code.ErrInvalidArgument);
      // the refusal names the span's own limit, not the message's
      expect((err as YorkieError).message).toContain('more than 1 tokens');
    });

    const node = (
      offset: number,
      removed: boolean,
      ...ts: Array<PbFlatTreeToken>
    ) =>
      create(FlatTreeNodeSchema, {
        id: create(TextNodeIDSchema, { createdAt: pbTick(1), offset }),
        value: tokens(...ts),
        removedAt: removed ? pbTick(3) : undefined,
      });
    const pbTree = (...nodes: Array<ReturnType<typeof node>>) =>
      create(JSONElementSchema, {
        body: {
          case: 'flatTree',
          value: create(JSONElement_FlatTreeSchema, {
            createdAt: pbTick(1),
            nodes,
          }),
        },
      });
    const set = (key: string, bytes: Uint8Array) =>
      create(OperationSchema, {
        body: {
          case: 'set',
          value: create(Operation_SetSchema, {
            parentCreatedAt: pbInitialTick(),
            key,
            value: create(JSONElementSimpleSchema, {
              type: ValueType.FLAT_TREE,
              createdAt: pbTick(1),
              value: bytes,
            }),
            executedAt: pbTick(1),
          }),
        },
      });
    const decodeTree = (...nodes: Array<ReturnType<typeof node>>) =>
      errorOf(() =>
        decodeOps([set('t', toBinary(JSONElementSchema, pbTree(...nodes)))]),
      );

    it('a snapshot asking for 2^32-1 ghosts is refused', () => {
      expect(decodeTree(node(0, true, ghosts(2 ** 32 - 1)))).toBeInstanceOf(
        YorkieError,
      );
    });

    it('the limit counts the tokens of every node of a snapshot', () => {
      const half = MaxFlatTreeTokens / 2 + 1;
      expect(
        decodeTree(node(0, true, ghosts(half)), node(half, true, ghosts(half))),
      ).toBeInstanceOf(YorkieError);
    });

    // A few bytes of ghost count ask for many tokens, so the limit is one
    // for the whole message: trees that each stay under it could otherwise
    // add up to any number of tokens.
    const half = MaxFlatTreeTokens / 2 + 1;
    const halfTree = () =>
      toBinary(JSONElementSchema, pbTree(node(0, true, ghosts(half))));
    const change = (lamport: number, ...ops: Array<PbOperation>) =>
      create(ChangeSchema, {
        id: create(ChangeIDSchema, {
          clientSeq: lamport,
          lamport: BigInt(lamport),
          actorId: converter.toUint8Array(flatActor),
        }),
        operations: ops,
      });

    it('the limit counts the trees of every operation of a message', () => {
      expect(() =>
        converter.fromChanges([change(1, set('a', halfTree()))]),
      ).not.toThrow();
      const err = errorOf(() =>
        converter.fromChanges([
          change(1, set('a', halfTree()), set('b', halfTree())),
        ]),
      );
      expect((err as YorkieError).code).toBe(Code.ErrInvalidArgument);
    });

    it('the limit counts the trees of every change of a pack', () => {
      const err = errorOf(() =>
        converter.fromChanges([
          change(1, set('a', halfTree())),
          change(2, set('b', halfTree())),
        ]),
      );
      expect((err as YorkieError).code).toBe(Code.ErrInvalidArgument);
    });

    // Every character and marker takes bytes of the message, which bounds
    // them already, so the message's budget counts only ghost characters: a
    // pull pack holding large pastes others made still decodes.
    it('the budget counts only ghost characters', () => {
      const nearly = toBinary(
        JSONElementSchema,
        pbTree(node(0, true, ghosts(MaxFlatTreeTokens - 10))),
      );
      const text = toBinary(
        JSONElementSchema,
        pbTree(node(0, false, chars('abcdefghijklmnopqrstuvwxyz'))),
      );
      expect(() =>
        converter.fromChanges([
          change(1, set('a', nearly)),
          change(2, set('b', text)),
        ]),
      ).not.toThrow();
    });

    it('the limit counts the changes and the snapshot of a pack', () => {
      const snapshot = toBinary(
        SnapshotSchema,
        create(SnapshotSchema, {
          root: create(JSONElementSchema, {
            body: {
              case: 'jsonObject',
              value: create(JSONElement_JSONObjectSchema, {
                createdAt: pbInitialTick(),
                nodes: [
                  create(RHTNodeSchema, {
                    key: 'a',
                    element: pbTree(node(0, true, ghosts(half))),
                  }),
                ],
              }),
            },
          }),
        }),
      );
      const pack = converter.fromChangePack(
        create(ChangePackSchema, {
          documentKey: 'k',
          checkpoint: create(CheckpointSchema, { serverSeq: 1n }),
          snapshot,
          changes: [change(1, set('t', halfTree()))],
        }),
      );
      const err = errorOf(() => new Document('k').applyChangePack(pack));
      expect((err as YorkieError).code).toBe(Code.ErrInvalidArgument);
    });

    it("a snapshot's budget is what its pack left, within bounds", () => {
      const snapshot = toBinary(
        SnapshotSchema,
        create(SnapshotSchema, {
          root: create(JSONElementSchema, {
            body: {
              case: 'jsonObject',
              value: create(JSONElement_JSONObjectSchema, {
                createdAt: pbInitialTick(),
                nodes: [
                  create(RHTNodeSchema, {
                    key: 'a',
                    element: pbTree(node(0, true, ghosts(2))),
                  }),
                ],
              }),
            },
          }),
        }),
      );
      expect(() =>
        converter.bytesToSnapshot(snapshot, MaxFlatTreeTokens - 2),
      ).not.toThrow();
      // more spent than the budget holds leaves nothing
      const err = errorOf(() =>
        converter.bytesToSnapshot(snapshot, MaxFlatTreeTokens + 5),
      );
      expect((err as YorkieError).code).toBe(Code.ErrInvalidArgument);
      expect(() => converter.bytesToSnapshot(snapshot, -5)).not.toThrow();
    });

    it('the limit counts the trees of a whole snapshot', () => {
      const root = (...keys: Array<string>) =>
        toBinary(
          SnapshotSchema,
          create(SnapshotSchema, {
            root: create(JSONElementSchema, {
              body: {
                case: 'jsonObject',
                value: create(JSONElement_JSONObjectSchema, {
                  createdAt: pbInitialTick(),
                  nodes: keys.map((key) =>
                    create(RHTNodeSchema, {
                      key,
                      element: pbTree(node(0, true, ghosts(half))),
                    }),
                  ),
                }),
              },
            }),
          }),
        );
      expect(() => converter.bytesToSnapshot(root('a'))).not.toThrow();
      const err = errorOf(() => converter.bytesToSnapshot(root('a', 'b')));
      expect((err as YorkieError).code).toBe(Code.ErrInvalidArgument);
    });

    it('a ghost on a live node of a snapshot is refused', () => {
      expect(decodeTree(node(0, false, ghosts(2)))).toBeInstanceOf(YorkieError);
    });

    it('a ghost on a removed node of a snapshot passes', () => {
      expect(
        decodeTree(node(0, true, chars('a')), node(1, true, ghosts(2))),
      ).toBeUndefined();
    });
  });
});
