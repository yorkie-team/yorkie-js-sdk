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

// A port of yorkie's test/conformance/flat_deepen_test.go (at the commit
// this port follows). The scripts run on the JS conformance runner
// (test/conformance/runner.ts), the port of yorkie's. yorkie also counts
// the materializations that left a level clash (json.FlatMaterializeHook);
// the JS SDK has no such hook, so those counts are not checked here.

import { describe, it, expect, vi } from 'vitest';
import { Document } from '@yorkie-js/sdk/src/document/document';
import { FlatTree } from '@yorkie-js/sdk/src/yorkie';
import type { FlatTreeRule } from '@yorkie-js/sdk/src/document/crdt/flat_rules';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import {
  checksString,
  parseScript,
  runScript,
  setRunEngine,
  RunRecord,
} from '@yorkie-js/sdk/test/conformance/runner';
import { plainRules } from '@yorkie-js/sdk/test/conformance/flat_rules';

vi.setConfig({ testTimeout: 60_000 });

/**
 * `levelScript` runs a script on flat replicas corrected with the rules.
 */
function levelScript(rules: Array<FlatTreeRule>, raw: string): RunRecord {
  setRunEngine({ flat: true, rules });
  try {
    return runScript(parseScript(raw, 'script'));
  } finally {
    setRunEngine({ flat: false });
  }
}

/**
 * `why` describes a record that did not pass.
 */
function why(r: RunRecord): string {
  return `${r.error ?? ''} ${r.expects.join('; ')} ${checksString(r.checks)} ${r.xml.join(' | ')}`;
}

// The scripts below put a change that makes a virtual node real, and so
// deepens what it held, next to concurrent changes inside that content.
// Each runs on three replicas: r0 and r1 edit concurrently, r2 only
// watches. r2 receives the two in both orders, and reloads from a
// snapshot before and after. Every run also checks I1-I4: the replicas
// converge, a snapshot of each gives the same tree, and the run with GC
// (minVV) gives the same XML.

// deepenOrders are the delivery orders of the exchange: r2 receives r0
// first, or r1 first.
const deepenOrders = ['[[1, 2], [0, 2], [0, 1]]', '[[1, 2], [0, 2], [1, 0]]'];

/**
 * `deepenRun` runs the script made of init, r0's steps, r1's steps and the
 * steps after the first exchange, in each delivery order, and checks that
 * the result is want.
 */
function deepenRun(
  name: string,
  rules: Array<FlatTreeRule>,
  init: string,
  r0: Array<string>,
  r1: Array<string>,
  after: Array<string>,
  want: string,
) {
  deepenOrders.forEach((orders, k) => {
    const steps = [
      ...r0,
      ...r1,
      '{"r": 2, "op": "snapshot"}',
      `{"op": "exchange", "orders": ${orders}}`,
      '{"r": 2, "op": "snapshot"}',
      ...after,
      '{"op": "exchange"}',
      '{"r": 0, "op": "snapshot"}',
      '{"r": 2, "op": "snapshot"}',
    ];
    const r = levelScript(
      rules,
      `{"v": 2, "id": "deepen/${name}/${k}", "replicas": 3, "delivery": "exchange",
        "init": ${init}, "steps": [${steps.join(',\n')}]}`,
    );
    expect(r.result, `order ${k}: ${why(r)}`).toBe('pass');
    expect(r.xml[0], `order ${k}`).toBe(want);
  });
}

/**
 * `expectXML` is an expect step of the given views.
 */
const expectXML = (...xml: Array<string>) =>
  `{"op": "expect", "xml": ${JSON.stringify(xml)}}`;

// pInText is a document whose second paragraph is text typed at the root:
// its text marker is at the level of the virtual paragraph holding it.
const pInText = `{"type": "root", "children": [
  {"type": "p", "children": [{"type": "text", "value": "ab"}]},
  {"type": "text", "value": "yz"}]}`;

// pInList is a list holding a paragraph without an item: the paragraph is
// real, at the level of the virtual item holding it.
// <ul>0 <li>1 <p>2 q3 r4 </p>5 </li>6 </ul>7
const pInList = `{"type": "root", "children": [
  {"type": "ul", "children": [
    {"type": "p", "children": [{"type": "text", "value": "qr"}]}]}]}`;

// textInList is a list holding text: a virtual item and paragraph hold it.
// <ul>0 <li>1 <p>2 y3 </p>4 </li>5 </ul>6
const textInList = `{"type": "root", "children": [
  {"type": "ul", "children": [{"type": "text", "value": "y"}]}]}`;

const styleItem =
  '{"r": 0, "op": "style", "from": 1, "to": 2, "attrs": {"k": "f0"}}';
const styleP =
  '{"r": 0, "op": "style", "from": 4, "to": 5, "attrs": {"k": "f0"}}';

// Go: TestFlatDeepenConcurrentInside. A change concurrent with the
// deepening that writes inside the deepened content from the levels before
// it, without making the virtual node real itself: its markers lie in the
// extent and are deepened with it.
describe('FlatDeepenConcurrentInside', () => {
  it('an image into the paragraph of an item made real', () => {
    deepenRun(
      'inside-img',
      plainRules(),
      pInList,
      [styleItem],
      [
        '{"r": 1, "op": "edit", "from": 4, "to": 4, "contents": [{"type": "img"}]}',
      ],
      [],
      '<root><ul><li k="f0"><p>q<img></img>r</p></li></ul></root>',
    );
  });

  it('a split of the paragraph of an item made real', () => {
    deepenRun(
      'inside-split',
      plainRules(),
      pInList,
      [styleItem],
      ['{"r": 1, "op": "edit", "from": 4, "to": 4, "split": 1}'],
      [],
      '<root><ul><li k="f0"><p>q</p><p>r</p></li></ul></root>',
    );
  });

  it('a span around a character of the paragraph', () => {
    deepenRun(
      'inside-span',
      plainRules(),
      pInList,
      [styleItem],
      [
        `{"r": 1, "op": "edit", "from": 3, "to": 4,
          "contents": [{"type": "span", "children": [{"type": "text", "value": "Q"}]}]}`,
      ],
      ['{"r": 1, "op": "near", "find": "Q", "do": "type", "text": "w"}'],
      '<root><ul><li k="f0"><p><span>Qw</span>r</p></li></ul></root>',
    );
  });

  it('an image in text typed at the root, made real twice', () => {
    // r1 makes the same paragraph real to put the image in: one node.
    deepenRun(
      'inside-img-twice',
      plainRules(),
      pInText,
      [styleP],
      [
        '{"r": 1, "op": "edit", "from": 6, "to": 6, "contents": [{"type": "img"}]}',
      ],
      [],
      '<root><p>ab</p><p k="f0">y<img></img>z</p></root>',
    );
  });

  it('a split of text typed at the root while it is styled', () => {
    // The split copy is made where r1 made the paragraph real too, so it is
    // the same node and the range write reaches the copy.
    deepenRun(
      'inside-split-root',
      plainRules(),
      pInText,
      [styleP],
      ['{"r": 1, "op": "edit", "from": 6, "to": 6, "split": 1}'],
      [],
      '<root><p>ab</p><p k="f0">y</p><p k="f0">z</p></root>',
    );
  });

  it('a deepened paragraph styled while another splits it', () => {
    // The paragraph was written at level 2 and is at 3 under the item made
    // real; r1's copy is written at 3, stored at 2 (less the deepening it
    // knew), the paragraph's stored level: the range write on the
    // paragraph reaches it.
    deepenRun(
      'inside-styled-split',
      plainRules(),
      pInList,
      [styleItem],
      [],
      [
        '{"r": 0, "op": "style", "from": 2, "to": 3, "attrs": {"m": "f1"}}',
        '{"r": 1, "op": "edit", "from": 4, "to": 4, "split": 1}',
      ],
      '<root><ul><li k="f0"><p m="f1">q</p><p m="f1">r</p></li></ul></root>',
    );
  });

  it('text typed after the paragraph while another styles it', () => {
    deepenRun(
      'inside-typed-after',
      plainRules(),
      pInText,
      [styleP],
      ['{"r": 1, "op": "edit", "from": 8, "to": 8, "text": "w"}'],
      [],
      '<root><p>ab</p><p k="f0">yz</p><p>w</p></root>',
    );
  });
});

// Go: TestFlatDeepenOverlap. Two changes that make overlapping virtual
// nodes real concurrently: the same node from two chains, a node and its
// virtual parent, and the same node with different ends.
describe('FlatDeepenOverlap', () => {
  it('one makes the item real, one the paragraph and the item', () => {
    deepenRun(
      'overlap-item-p',
      plainRules(),
      textInList,
      [styleItem],
      ['{"r": 1, "op": "style", "from": 2, "to": 3, "attrs": {"m": "f1"}}'],
      [],
      '<root><ul><li k="f0"><p m="f1">y</p></li></ul></root>',
    );
  });

  it('both make the item and the paragraph real', () => {
    deepenRun(
      'overlap-both',
      plainRules(),
      textInList,
      ['{"r": 0, "op": "edit", "from": 4, "to": 4, "split": 2}'],
      ['{"r": 1, "op": "style", "from": 2, "to": 3, "attrs": {"m": "f1"}}'],
      [],
      '<root><ul><li><p m="f1">y</p></li><li><p></p></li></ul></root>',
    );
  });

  it('the same paragraph with more text on one side', () => {
    // r1 has typed after z before it styles, so its paragraph ends later
    // than r0's: the two extents are one node's, deepened once.
    deepenRun(
      'overlap-more-text',
      plainRules(),
      pInText,
      [styleP],
      [
        '{"r": 1, "op": "edit", "from": 7, "to": 7, "contents": [{"type": "img"}]}',
        '{"r": 1, "op": "style", "from": 4, "to": 5, "attrs": {"m": "f1"}}',
      ],
      [],
      '<root><p>ab</p><p k="f0" m="f1">yz<img></img></p></root>',
    );
  });

  it('two paragraphs of text typed at the root, one each', () => {
    const init = `{"type": "root", "children": [
      {"type": "p", "children": [{"type": "text", "value": "ab"}]},
      {"type": "text", "value": "y"}, {"type": "text", "value": "z"}]}`;
    deepenRun(
      'overlap-two',
      plainRules(),
      init,
      [
        '{"r": 0, "op": "near", "find": "y", "do": "style", "attrs": {"k": "f0"}}',
      ],
      [
        '{"r": 1, "op": "near", "find": "z", "do": "style", "attrs": {"m": "f1"}}',
      ],
      [],
      '<root><p>ab</p><p k="f0">y</p><p m="f1">z</p></root>',
    );
  });
});

// Go: TestFlatDeepenWrap. A list wrap (the paragraph replaced by a list
// holding a copy) concurrent with making the paragraph real.
describe('FlatDeepenWrap', () => {
  const wrap = `{"r": 1, "op": "edit", "from": 4, "to": 8, "contents": [{"type": "ul", "children": [
    {"type": "li", "children": [{"type": "p", "children": [{"type": "text", "value": "yz"}]}]}]}]}`;

  // The markers made for the paragraph go in where the wrap removed its
  // content, after the list (the later change's run first): they stay,
  // empty, and nothing they deepen is left.
  it('style', () => {
    deepenRun(
      'wrap-style',
      plainRules(),
      pInText,
      [styleP],
      [wrap],
      [],
      '<root><p>ab</p><ul><li><p>yz</p></li></ul><p k="f0"></p></root>',
    );
  });

  it('enter', () => {
    // r0's empty paragraph and the one its split made for yz.
    deepenRun(
      'wrap-enter',
      plainRules(),
      pInText,
      ['{"r": 0, "op": "edit", "from": 5, "to": 5, "split": 1}'],
      [wrap],
      [],
      '<root><p>ab</p><ul><li><p>yz</p></li></ul><p></p><p></p></root>',
    );
  });
});

// Go: TestFlatDeepenUndo. Undo and redo of the change that made the node
// real, alone, with the same node made real concurrently, after GC, and
// after edits inside it. An undo keeps the markers that made the node real
// (it looks the same either way) and takes back the rest of the change.
describe('FlatDeepenUndo', () => {
  it('undo and redo', () => {
    deepenRun(
      'undo-redo',
      plainRules(),
      pInText,
      [styleP],
      [],
      [
        '{"r": 0, "op": "undo"}',
        expectXML(
          '<root><p>ab</p><p>yz</p></root>',
          '<root><p>ab</p><p k="f0">yz</p></root>',
          '<root><p>ab</p><p k="f0">yz</p></root>',
        ),
        '{"op": "exchange"}',
        '{"r": 0, "op": "redo"}',
      ],
      '<root><p>ab</p><p k="f0">yz</p></root>',
    );
  });

  it('undo while the other made the same paragraph real', () => {
    deepenRun(
      'undo-same',
      plainRules(),
      pInText,
      [styleP],
      [
        '{"r": 1, "op": "edit", "from": 6, "to": 6, "contents": [{"type": "img"}]}',
      ],
      ['{"r": 0, "op": "undo"}'],
      '<root><p>ab</p><p>y<img></img>z</p></root>',
    );
  });

  it('undo of an item made real while the other split its paragraph', () => {
    // The item stays real, so both halves stay in it.
    deepenRun(
      'undo-item-split',
      plainRules(),
      pInList,
      [styleItem],
      ['{"r": 1, "op": "edit", "from": 4, "to": 4, "split": 1}'],
      ['{"r": 0, "op": "undo"}'],
      '<root><ul><li><p>q</p><p>r</p></li></ul></root>',
    );
  });

  it('undo of the style after another split the paragraph', () => {
    // r1's copy of the paragraph is written inside the deepening. Were the
    // undo to remove the paragraph's marker, the copy would be read one
    // level too shallow and take w, typed after it at the root, in.
    deepenRun(
      'undo-after-split',
      plainRules(),
      pInText,
      [styleP],
      [],
      [
        '{"r": 1, "op": "edit", "from": 6, "to": 6, "split": 1}',
        '{"op": "exchange"}',
        '{"r": 0, "op": "undo"}',
        '{"op": "exchange"}',
        '{"r": 1, "op": "edit", "from": 10, "to": 10, "text": "w"}',
      ],
      '<root><p>ab</p><p>y</p><p>z</p><p>w</p></root>',
    );
  });

  it('undo while the other puts an image inside', () => {
    // r1 knows the paragraph is real and writes the image less its
    // deepening; the marker the undo keeps still holds it.
    deepenRun(
      'undo-img-inside',
      plainRules(),
      pInText,
      [styleP],
      [],
      [
        '{"op": "exchange"}',
        '{"r": 0, "op": "undo"}',
        '{"r": 1, "op": "edit", "from": 6, "to": 6, "contents": [{"type": "img"}]}',
      ],
      '<root><p>ab</p><p>y<img></img>z</p></root>',
    );
  });

  it('undo, the other styles the paragraph, redo', () => {
    // The kept marker is the node r1 styles; redo writes k on it again.
    deepenRun(
      'undo-style-redo',
      plainRules(),
      pInText,
      [styleP],
      [],
      [
        '{"r": 0, "op": "undo"}',
        '{"op": "exchange"}',
        '{"r": 1, "op": "style", "from": 4, "to": 5, "attrs": {"m": "f1"}}',
        '{"op": "exchange"}',
        '{"r": 0, "op": "redo"}',
      ],
      '<root><p>ab</p><p k="f0" m="f1">yz</p></root>',
    );
  });

  it('undo of an item made real, then a split in it', () => {
    // The kept item holds both halves; split in the virtual item before it
    // was made real, the copy would open an item of its own.
    deepenRun(
      'undo-item-then-split',
      plainRules(),
      pInList,
      [styleItem],
      [],
      [
        '{"r": 0, "op": "undo"}',
        '{"op": "exchange"}',
        '{"r": 1, "op": "edit", "from": 4, "to": 4, "split": 1}',
      ],
      '<root><ul><li><p>q</p><p>r</p></li></ul></root>',
    );
  });

  it('redo after GC', () => {
    deepenRun(
      'redo-after-gc',
      plainRules(),
      pInText,
      [styleP],
      [],
      [
        '{"r": 0, "op": "undo"}',
        '{"op": "exchange"}',
        '{"r": 2, "op": "snapshot"}',
        '{"r": 0, "op": "redo"}',
        '{"r": 1, "op": "near", "find": "z", "do": "type", "text": "w"}',
      ],
      '<root><p>ab</p><p k="f0">yzw</p></root>',
    );
  });

  it('undo after the end of the extent was removed and collected', () => {
    deepenRun(
      'undo-end-collected',
      plainRules(),
      pInText,
      [styleP],
      ['{"r": 1, "op": "edit", "from": 6, "to": 7}'],
      [
        '{"op": "exchange"}',
        '{"r": 1, "op": "edit", "from": 6, "to": 6, "contents": [{"type": "img"}]}',
        '{"op": "exchange"}',
        '{"r": 0, "op": "undo"}',
        '{"op": "exchange"}',
        '{"r": 0, "op": "redo"}',
      ],
      '<root><p>ab</p><p k="f0">y<img></img></p></root>',
    );
  });
});

// Go: TestFlatDeepenMerge. A merge that removes the marker of a node made
// real, with content written inside it after. A removed deepening marker
// still deepens, so that content joins the node before at its level.
describe('FlatDeepenMerge', () => {
  it('backspace at the start of the paragraph', () => {
    deepenRun(
      'merge-backspace',
      plainRules(),
      pInText,
      [styleP],
      ['{"r": 1, "op": "edit", "from": 1, "to": 1, "text": "x"}'],
      [
        '{"r": 0, "op": "edit", "from": 7, "to": 7, "contents": [{"type": "img"}]}',
        '{"op": "exchange"}',
        '{"r": 1, "op": "edit", "from": 4, "to": 6}',
      ],
      '<root><p>xaby<img></img>z</p></root>',
    );
  });

  it('an item made real merged into the item before', () => {
    // 0<ul> 1<li> 2<p> 3a 4b 5</p> 6</li> 7<li>(virtual) 8<p> 9q 10r; after
    // x is typed before a, every index from 4 on is one more
    const init = `{"type": "root", "children": [{"type": "ul", "children": [
      {"type": "li", "children": [{"type": "p", "children": [{"type": "text", "value": "ab"}]}]},
      {"type": "p", "children": [{"type": "text", "value": "qr"}]}]}]}`;
    deepenRun(
      'merge-item',
      plainRules(),
      init,
      ['{"r": 0, "op": "style", "from": 7, "to": 8, "attrs": {"k": "f0"}}'],
      ['{"r": 1, "op": "edit", "from": 3, "to": 3, "text": "x"}'],
      [
        '{"r": 0, "op": "edit", "from": 11, "to": 11, "contents": [{"type": "img"}]}',
        '{"op": "exchange"}',
        '{"r": 1, "op": "edit", "from": 7, "to": 9}',
      ],
      '<root><ul><li><p>xab</p><p>q<img></img>r</p></li></ul></root>',
    );
  });
});

// Go: TestFlatDeepenCost. Making a node real writes one marker per node
// however many real markers it holds: the markers inside are not
// rewritten. yorkie counts the materializations with
// json.FlatMaterializeHook (one in each of the runs off and minVV); the JS
// SDK has no hook, so this counts the tokens the making change carries
// instead: one marker.
describe('FlatDeepenCost', () => {
  const n = 300;
  const kids = [
    '{"type": "text", "value": "y"}',
    ...Array.from({ length: n }, () => '{"type": "img"}'),
  ];
  // a paragraph of text and images in a list without an item: the item
  // holds the paragraph's marker and every image's
  const init =
    '{"type": "root", "children": [{"type": "ul", "children": [{"type": "p", "children": [' +
    kids.join(',') +
    ']}]}]}';

  it('writes one marker for the item', () => {
    const r = levelScript(
      plainRules(),
      `{"v": 2, "id": "deepen/cost", "replicas": 1, "init": ${init},
        "steps": [{"r": 0, "op": "style", "from": 1, "to": 2, "attrs": {"k": "f0"}}]}`,
    );
    expect(r.result, why(r)).toBe('pass');
    expect(r.xml[0]).toBe(
      '<root><ul><li k="f0"><p>y' +
        '<img></img>'.repeat(n) +
        '</p></li></ul></root>',
    );

    const doc = new Document<{ t: FlatTree }>('deepen-cost');
    doc.update((root) => {
      root.t = new FlatTree(JSON.parse(init), { rules: plainRules() });
    });
    // the init change sets the tree: it carries no FlatTreeEdit
    doc.update((root) => root.t.style(1, 2, { k: 'f0' }));
    const pb = converter.toChangePack(doc.createChangePack());
    let edits = 0;
    let markers = 0;
    for (const c of pb.changes) {
      for (const op of c.operations) {
        if (op.body.case === 'flatTreeEdit') {
          edits++;
          markers += op.body.value.content?.tokens.length ?? 0;
        }
      }
    }
    expect(edits, 'one materialization').toBe(1);
    expect(markers, 'one marker, none rewritten inside').toBe(1);
  });
});

// Go: TestFlatDeepenSplitThrough. A split that copies the marker of a
// virtual ancestor, from inside a real node it holds, while another replica
// makes that ancestor real (deepening what it holds) and a third styles
// the item around it. The split makes the ancestor real first, so its
// copies are written with that node's deepening.
describe('FlatDeepenSplitThrough', () => {
  it('gives every order the same items', () => {
    // <ul>0 <li>1 <p>2 (virtual) <span>3 y4 z5 </span>6 </p>7 </li>8 </ul>9
    const init = `{"type": "root", "children": [{"type": "ul", "children": [{"type": "li", "children": [
      {"type": "span", "children": [{"type": "text", "value": "yz"}]}]}]}]}`;
    [
      '[[1, 2], [0, 2], [0, 1]]',
      '[[2, 1], [2, 0], [1, 0]]',
      '[[1, 2], [2, 0], [1, 0]]',
      '[[2, 1], [0, 2], [0, 1]]',
    ].forEach((orders, k) => {
      const r = levelScript(
        plainRules(),
        `{"v": 2, "id": "deepen/split-through/${k}",
          "replicas": 3, "delivery": "exchange", "init": ${init}, "steps": [
          {"r": 0, "op": "style", "from": 1, "to": 2, "attrs": {"k": "f0"}},
          {"r": 1, "op": "style", "from": 2, "to": 3, "attrs": {"m": "f1"}},
          {"r": 2, "op": "edit", "from": 5, "to": 5, "split": 3},
          {"op": "exchange", "orders": ${orders}},
          {"r": 2, "op": "snapshot"}]}`,
      );
      expect(r.result, `order ${k}: ${why(r)}`).toBe('pass');
      expect(r.xml[0], `order ${k}`).toBe(
        '<root><ul><li k="f0"><p m="f1"><span>y</span></p></li>' +
          '<li k="f0"><p m="f1"><span>z</span></p></li></ul></root>',
      );
    });
  });
});

// Go: TestFlatDeepenUnseen. Changes from replicas that have not seen the
// content as virtual: r3's copy lands in the deepened extent and is
// deepened with it, and every replica gives the copy the range write
// whatever arrived first.
describe('FlatDeepenUnseen', () => {
  it('deepens a copy written without the wrap', () => {
    const r = levelScript(
      plainRules(),
      `{"v": 2, "id": "deepen/unseen", "replicas": 4,
        "init": {"type": "root", "children": [{"type": "p", "children": []}]},
        "steps": [
          {"r": 1, "op": "edit", "from": 1, "to": 1, "text": "yz"},
          {"r": 0, "op": "edit", "from": 0, "to": 2, "contents": [{"type": "ul", "children": [
            {"type": "li", "children": [{"type": "p", "children": []}]}]}]},
          {"r": 3, "op": "pull"},
          {"r": 2, "op": "sync"},
          ${expectXML(
            '<root><ul><li><p></p></li></ul></root>',
            '<root><p>yz</p></root>',
            '<root><ul><li><p></p></li><li><p>yz</p></li></ul></root>',
            '<root><p>yz</p></root>',
          )},
          {"r": 2, "op": "style", "from": 5, "to": 6, "attrs": {"m": "f1"}},
          {"r": 1, "op": "style", "from": 0, "to": 1, "attrs": {"k": "f0"}},
          {"r": 3, "op": "edit", "from": 2, "to": 2, "split": 1},
          {"r": 0, "op": "sync"}, {"r": 1, "op": "sync"}, {"r": 2, "op": "sync"}, {"r": 3, "op": "sync"},
          {"r": 3, "op": "snapshot"}]}`,
    );
    expect(r.result, why(r)).toBe('pass');
    expect(r.xml[0]).toBe(
      '<root><ul><li><p></p></li><li m="f1"><p>y</p></li><li><p k="f0">z</p></li></ul></root>',
    );
  });
});

/**
 * `permutations` lists every order of 0..n-1.
 */
function permutations(n: number): Array<Array<number>> {
  const out: Array<Array<number>> = [];
  const permute = (p: Array<number>, rest: Array<number>) => {
    if (!rest.length) {
      out.push(p);
      return;
    }
    rest.forEach((k, i) =>
      permute([...p, k], [...rest.slice(0, i), ...rest.slice(i + 1)]),
    );
  };
  permute(
    [],
    Array.from({ length: n }, (_, i) => i),
  );
  return out;
}

/**
 * `logPerms` runs, for every order of the blocks in the log, the script
 * made of init, the steps before, the blocks in that order and a sync of
 * every replica, and checks the result is want in each.
 */
function logPerms(
  replicas: number,
  init: string,
  before: Array<string>,
  blocks: Array<Array<string>>,
  want: string,
) {
  for (const perm of permutations(blocks.length)) {
    const steps = [...before];
    for (const k of perm) steps.push(...blocks[k]);
    for (let r = 0; r < replicas; r++) {
      steps.push(`{"r": ${r}, "op": "sync"}`);
    }
    steps.push(
      '{"r": 0, "op": "snapshot"}',
      `{"r": ${replicas - 1}, "op": "snapshot"}`,
    );
    const r = levelScript(
      plainRules(),
      `{"v": 2, "id": "deepen/perm/${perm.join('')}", "replicas": ${replicas},
        "init": ${init}, "steps": [${steps.join(',\n')}]}`,
    );
    expect(r.result, `order ${perm}: ${why(r)}`).toBe('pass');
    expect(r.xml[0], `order ${perm}`).toBe(want);
  }
}

// Go: TestFlatDeepenRangePieces. Which markers a range write reaches when
// the replicas that split or insert inside its range knew different
// deepening markers: those whose elements have the stored level of its
// marker's element. Every case runs in every order of the concurrent
// changes in the log, with GC (I4) and snapshots.
describe('FlatDeepenRangePieces', () => {
  // <ul>0 <li>1 (virtual) <p>2 q3 r4 s5 t6 </p>7 </li>8 </ul>9; r0 makes
  // the item real (the paragraph is deepened under it) and r2 has it
  const qrst = `{"type": "root", "children": [{"type": "ul", "children": [
    {"type": "p", "children": [{"type": "text", "value": "qrst"}]}]}]}`;
  const before = [
    '{"r": 0, "op": "style", "from": 1, "to": 2, "attrs": {"k": "f0"}}',
    '{"r": 1, "op": "pull"}',
  ];

  it('pieces split by replicas that did and did not see the item', () => {
    // r1, which has the item, splits after q and styles the piece rst (a
    // range write up to t); r2, which has not, splits before t. Its copy,
    // written one level higher than r1's piece, is a piece of the same
    // paragraph and gets the write.
    logPerms(
      3,
      qrst,
      before,
      [
        [
          '{"r": 1, "op": "edit", "from": 4, "to": 4, "split": 1}',
          '{"r": 1, "op": "style", "from": 5, "to": 6, "attrs": {"m": "f1"}}',
        ],
        ['{"r": 2, "op": "edit", "from": 6, "to": 6, "split": 1}'],
      ],
      '<root><ul><li k="f0"><p>q</p><p m="f1">rs</p><p m="f1">t</p></li></ul></root>',
    );
  });

  it('paragraphs inserted by replicas that did and did not see the item', () => {
    // r2 (no item) styles the paragraph, a range write up to t. r1 (with
    // the item) splits after r and inserts X after the first half, in the
    // item: written at 3, stored at 2. r3 (no item) does the same with Y
    // between the two virtual items its split shows: written and stored at
    // 2. Both have the paragraph's stored level and get the write.
    logPerms(
      4,
      qrst,
      before,
      [
        ['{"r": 2, "op": "style", "from": 2, "to": 3, "attrs": {"m": "f1"}}'],
        [
          '{"r": 1, "op": "edit", "from": 5, "to": 5, "split": 1}',
          `{"r": 1, "op": "edit", "from": 6, "to": 6, "contents": [
            {"type": "p", "children": [{"type": "text", "value": "X"}]}]}`,
        ],
        [
          '{"r": 3, "op": "edit", "from": 5, "to": 5, "split": 1}',
          `{"r": 3, "op": "edit", "from": 7, "to": 7, "contents": [
            {"type": "p", "children": [{"type": "text", "value": "Y"}]}]}`,
        ],
      ],
      '<root><ul><li k="f0"><p m="f1">qr</p><p m="f1">X</p><p m="f1">Y</p>' +
        '<p m="f1"></p><p m="f1">st</p></li></ul></root>',
    );
  });
});

// Go: TestFlatDeepenPaddedCells. The empty virtual cells a row is padded
// with are anchored after the same token, so markers made for two of them
// differ only by column. They are two nodes. The row shows its cells in
// token order, and r1's marker for the second cell, anchored after the same
// token, lands first.
describe('FlatDeepenPaddedCells', () => {
  it('makes two padded cells real as two nodes', () => {
    // <table>0 <tr>1 <td>2 <p>3 a4 </p>5 </td>6 <td>7 <p>8 b9 </p>10 </td>11
    // </tr>12 <tr>13 (padded) <td>14 <p>15 </p>16 </td>17 <td>18 <p>19 </p>20
    const init = `{"type": "root", "children": [{"type": "table", "children": [
      {"type": "tr", "children": [
        {"type": "td", "children": [{"type": "p", "children": [{"type": "text", "value": "a"}]}]},
        {"type": "td", "children": [{"type": "p", "children": [{"type": "text", "value": "b"}]}]}]},
      {"type": "tr", "children": []}]}]}`;
    deepenRun(
      'padded-cells',
      plainRules(),
      init,
      [
        '{"r": 0, "op": "edit", "from": 19, "to": 19, "text": "x"}',
        '{"r": 0, "op": "style", "from": 14, "to": 15, "attrs": {"k": "f0"}}',
      ],
      ['{"r": 1, "op": "style", "from": 18, "to": 19, "attrs": {"m": "f1"}}'],
      [],
      '<root><table><tr><td><p>a</p></td><td><p>b</p></td></tr>' +
        '<tr><td m="f1"><p>x</p></td><td k="f0"><p></p></td></tr></table></root>',
    );
  });
});

// Go: TestFlatDeepenNeighbours. Changes next to a node made real by a
// replica that did not see it made real: content put right before or right
// after it, its extent's end removed or moved, a wrap undone, a table cell,
// and two neighbours made real by two replicas. A concurrent change that
// puts content at the same place as the marker is ordered against it by
// ticket (the "known" cases).
describe('FlatDeepenNeighbours', () => {
  const pInTextNext = `{"type": "root", "children": [
    {"type": "p", "children": [{"type": "text", "value": "ab"}]},
    {"type": "text", "value": "yz"},
    {"type": "p", "children": [{"type": "text", "value": "cd"}]}]}`;
  const textInUl = `{"type": "root", "children": [{"type": "ul", "children": [
    {"type": "p", "children": [{"type": "text", "value": "yz"}]}]}]}`;
  const pInTr = `{"type": "root", "children": [{"type": "table", "children": [{"type": "tr", "children": [
    {"type": "p", "children": [{"type": "text", "value": "ab"}]}]}]}]}`;
  const style = (r: number, from: number, attrs: string) =>
    `{"r": ${r}, "op": "style", "from": ${from}, "to": ${from + 1}, "attrs": ${attrs}}`;
  // bump raises a replica's ticket by typing x twice before ab
  const bump = (r: number) => {
    const x = `{"r": ${r}, "op": "edit", "from": 1, "to": 1, "text": "x"}`;
    return [x, x];
  };
  const para = (r: number, at: number, text: string) =>
    `{"r": ${r}, "op": "edit", "from": ${at}, "to": ${at}, "contents": [
      {"type": "p", "children": [{"type": "text", "value": "${text}"}]}]}`;

  const cases: Array<{
    name: string;
    init: string;
    r0: Array<string>;
    r1: Array<string>;
    want: string;
  }> = [
    {
      name: 'text typed after the end deleted, then a paragraph after',
      init: pInText,
      r0: [style(0, 4, '{"k": "f0"}')],
      r1: [
        '{"r": 1, "op": "edit", "from": 6, "to": 7}',
        '{"r": 1, "op": "edit", "from": 6, "to": 6, "contents": [{"type": "img"}]}',
        para(1, 8, 'P'),
      ],
      want: '<root><p>ab</p><p k="f0">y<img></img></p><p>P</p></root>',
    },
    {
      name: 'the end cut and typed into the next paragraph',
      init: pInTextNext,
      r0: [style(0, 4, '{"k": "f0"}')],
      r1: [
        '{"r": 1, "op": "edit", "from": 6, "to": 7}',
        '{"r": 1, "op": "edit", "from": 10, "to": 10, "text": "z"}',
      ],
      want: '<root><p>ab</p><p k="f0">y</p><p>cdz</p></root>',
    },
    {
      name: 'the list unwrapped while its item is made real',
      init: textInUl,
      r0: [style(0, 1, '{"k": "f0"}')],
      r1: [
        `{"r": 1, "op": "edit", "from": 0, "to": 7, "contents": [
          {"type": "p", "children": [{"type": "text", "value": "yz"}]}]}`,
      ],
      want: '<root><p>yz</p><ul><li k="f0"><p></p></li></ul></root>',
    },
    {
      name: 'a cell made real while the other splits its paragraph',
      init: pInTr,
      r0: [style(0, 2, '{"k": "f0"}')],
      r1: ['{"r": 1, "op": "edit", "from": 5, "to": 5, "split": 1}'],
      want: '<root><table><tr><td k="f0"><p>a</p><p>b</p></td></tr></table></root>',
    },
    {
      name: 'a cell made real while the other adds a paragraph after the table',
      init: pInTr,
      r0: [style(0, 2, '{"k": "f0"}')],
      r1: [para(1, 10, 'P')],
      want: '<root><table><tr><td k="f0"><p>ab</p></td></tr></table><p>P</p></root>',
    },
    {
      name: 'two neighbours made real by two replicas',
      init: `{"type": "root", "children": [{"type": "p", "children": [{"type": "text", "value": "ab"}]},
        {"type": "text", "value": "y"}, {"type": "img"}, {"type": "text", "value": "z"}]}`,
      r0: [
        '{"r": 0, "op": "near", "find": "y", "do": "style", "attrs": {"k": "f0"}}',
      ],
      r1: [
        '{"r": 1, "op": "near", "find": "z", "do": "style", "attrs": {"m": "f1"}}',
      ],
      want: '<root><p>ab</p><p k="f0">y</p><p><img></img></p><p m="f1">z</p></root>',
    },
    {
      name: 'text after the start wrapped in a span',
      init: pInText,
      r0: [style(0, 4, '{"k": "f0"}')],
      r1: [
        `{"r": 1, "op": "edit", "from": 6, "to": 7, "contents": [
          {"type": "span", "children": [{"type": "text", "value": "Z"}]}]}`,
      ],
      want: '<root><p>ab</p><p k="f0">y<span>Z</span></p></root>',
    },
    {
      name: 'text typed before the node, with a newer ticket',
      init: pInText,
      r0: [style(0, 4, '{"k": "f0"}')],
      r1: [
        ...bump(1),
        '{"r": 1, "op": "edit", "from": 6, "to": 6, "text": "Q"}',
      ],
      want: '<root><p>xxab</p><p>Q</p><p k="f0">yz</p></root>',
    },
    {
      name: 'known: text typed before the node, with an older ticket',
      init: pInText,
      r0: [...bump(0), style(0, 6, '{"k": "f0"}')],
      r1: ['{"r": 1, "op": "edit", "from": 4, "to": 4, "text": "Q"}'],
      want: '<root><p>xxab</p><p k="f0">Qyz</p></root>',
    },
    {
      name: 'known: an image at the end of the paragraph before',
      init: pInText,
      r0: [...bump(0), style(0, 6, '{"k": "f0"}')],
      r1: [
        '{"r": 1, "op": "edit", "from": 3, "to": 3, "contents": [{"type": "img"}]}',
      ],
      want: '<root><p>xxab</p><p k="f0"><img></img>yz</p></root>',
    },
    {
      name: 'known: a paragraph before the node',
      init: pInText,
      r0: [...bump(0), style(0, 6, '{"k": "f0"}')],
      r1: [para(1, 4, 'P')],
      want: '<root><p>xxab</p><p k="f0"></p><p k="f0">P</p><p>yz</p></root>',
    },
    {
      name: 'known: an item before the item',
      init: `{"type": "root", "children": [{"type": "ul", "children": [
        {"type": "li", "children": [{"type": "p", "children": [{"type": "text", "value": "ab"}]}]},
        {"type": "p", "children": [{"type": "text", "value": "yz"}]}]}]}`,
      r0: [
        '{"r": 0, "op": "edit", "from": 3, "to": 3, "text": "x"}',
        '{"r": 0, "op": "edit", "from": 3, "to": 3, "text": "x"}',
        style(0, 9, '{"k": "f0"}'),
      ],
      r1: [
        `{"r": 1, "op": "edit", "from": 7, "to": 7, "contents": [{"type": "li", "children": [
          {"type": "p", "children": [{"type": "text", "value": "L"}]}]}]}`,
      ],
      want: '<root><ul><li><p>xxab</p></li><li k="f0"><ul><li k="f0"><p>L</p></li></ul><p>yz</p></li></ul></root>',
    },
    {
      name: 'known: a paragraph after the node while its maker typed at its end',
      init: pInText,
      r0: [
        '{"r": 0, "op": "edit", "from": 7, "to": 7, "text": "w"}',
        style(0, 4, '{"k": "f0"}'),
      ],
      r1: [para(1, 8, 'P')],
      want: '<root><p>ab</p><p k="f0">yz</p><p k="f0">Pw</p></root>',
    },
    {
      name: 'known: an item after the item while its maker typed at its end',
      init: textInUl,
      r0: [
        '{"r": 0, "op": "edit", "from": 5, "to": 5, "text": "w"}',
        style(0, 1, '{"k": "f0"}'),
      ],
      r1: [
        `{"r": 1, "op": "edit", "from": 7, "to": 7, "contents": [{"type": "li", "children": [
          {"type": "p", "children": [{"type": "text", "value": "L"}]}]}]}`,
      ],
      want: '<root><ul><li k="f0"><p>yz</p><ul><li k="f0"><p>Lw</p></li></ul></li></ul></root>',
    },
  ];

  cases.forEach((c, i) => {
    it(c.name, () => {
      deepenRun(
        `neighbours-${i}`,
        plainRules(),
        c.init,
        c.r0,
        c.r1,
        [],
        c.want,
      );
    });
  });
});
