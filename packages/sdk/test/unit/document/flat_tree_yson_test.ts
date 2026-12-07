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

// A port of yorkie's pkg/document/yson/flat_tree_test.go.
//
// The JS SDK only reads YSON (a revision's snapshot); it has no writer
// (yson.FromCRDT, Marshal) and no SetYSON. So the text Go writes is read
// here and checked against the document it came from, and a FlatTree built
// from what was read stands in for SetYSON.

import { describe, it, expect } from 'vitest';
import * as YSON from '@yorkie-js/sdk/src/document/yson';
import { Document } from '@yorkie-js/sdk/src/document/document';
import { FlatTree } from '@yorkie-js/sdk/src/yorkie';
import { CRDTFlatTree } from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import type { FlatTreeRule } from '@yorkie-js/sdk/src/document/crdt/flat_rules';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';

type Doc = { t: FlatTree };

const ysonFlatRules: Array<YSON.FlatTreeRule> = [
  { node_type: 'doc', content: '(p | table)*', marks: '', group: '' },
  { node_type: 'p', content: 'text*', marks: 'bold', group: '' },
  {
    node_type: 'table',
    content: 'tr+',
    marks: '',
    group: '',
    table_role: 'table',
  },
  { node_type: 'tr', content: 'td+', marks: '', group: '', table_role: 'row' },
  {
    node_type: 'td',
    content: 'body',
    marks: '',
    group: '',
    table_role: 'cell',
  },
  { node_type: 'body', content: 'p+', marks: '', group: '', scoped: true },
];

// the same rules as yorkie.FlatTree takes them
const flatRules: Array<FlatTreeRule> = [
  { nodeType: 'doc', content: '(p | table)*', marks: '', group: '' },
  { nodeType: 'p', content: 'text*', marks: 'bold', group: '' },
  {
    nodeType: 'table',
    content: 'tr+',
    marks: '',
    group: '',
    tableRole: 'table',
  },
  { nodeType: 'tr', content: 'td+', marks: '', group: '', tableRole: 'row' },
  { nodeType: 'td', content: 'body', marks: '', group: '', tableRole: 'cell' },
  { nodeType: 'body', content: 'p+', marks: '', group: '', scoped: true },
];

// goText is what Go's Marshal writes for newDoc(ysonFlatRules).
const goText =
  `{"t":FlatTree({"root":{"type":"doc","children":[` +
  `{"type":"p","children":[{"type":"text","value":"say \\"Tree(1)\\""}]},` +
  `{"type":"table","children":[{"type":"tr","children":[{"type":"td","children":[` +
  `{"type":"body","children":[{"type":"p","children":[]}]}]}]}]}]},"rules":[` +
  `{"node_type":"doc","content":"(p | table)*","marks":"","group":""},` +
  `{"node_type":"p","content":"text*","marks":"bold","group":""},` +
  `{"node_type":"table","content":"tr+","marks":"","group":"","table_role":"table"},` +
  `{"node_type":"tr","content":"td+","marks":"","group":"","table_role":"row"},` +
  `{"node_type":"td","content":"body","marks":"","group":"","table_role":"cell"},` +
  `{"node_type":"body","content":"p+","marks":"","group":"","scoped":true}]})}`;

function newDoc(rules?: Array<FlatTreeRule>): Document<Doc> {
  const doc = new Document<Doc>('yson-flat');
  doc.update((r) => {
    r.t = new FlatTree(
      {
        type: 'doc',
        children: [
          {
            type: 'p',
            children: [{ type: 'text', value: 'say "Tree(1)"' }],
          },
          // a table without its body: the view fills it in
          {
            type: 'table',
            children: [
              { type: 'tr', children: [{ type: 'td', children: [] }] },
            ],
          },
        ],
      } as any,
      rules ? { rules } : undefined,
    );
  });
  return doc;
}

const crdtOf = (doc: Document<Doc>) =>
  doc.getRootObject().get('t') as unknown as CRDTFlatTree;

describe('TestYSONFlatTree', () => {
  it('text round trip with rules', () => {
    const doc = newDoc(flatRules);
    const parsed = YSON.parse<Record<string, YSON.YSONValue>>(goText);
    const ft = parsed.t;
    // a FlatTree is not turned into a Tree
    expect(YSON.isFlatTree(ft)).toBe(true);
    expect(YSON.isTree(ft)).toBe(false);
    if (!YSON.isFlatTree(ft)) {
      return;
    }
    expect(ft.rules).toEqual(ysonFlatRules);
    expect(YSON.flatTreeRulesOf(ft.rules)).toEqual(flatRules);

    // what Go writes is the document's view and rules
    expect(ft.root).toEqual(JSON.parse(doc.getRoot().t.toJSON()));
    expect(crdtOf(doc).getRules()).toEqual(flatRules);

    // building a FlatTree from it (SetYSON) gives the same rules and view
    const rebuilt = new Document<Doc>('yson-flat');
    rebuilt.update((r) => {
      r.t = new FlatTree(ft.root as any, {
        rules: YSON.flatTreeRulesOf(ft.rules),
      });
    });
    const got = crdtOf(rebuilt);
    expect(got).toBeInstanceOf(CRDTFlatTree);
    expect(got.getRules()).toEqual(flatRules);
    expect(got.toXML()).toBe(doc.getRoot().t.toXML());
    expect(JSON.parse(got.toJSON())).toEqual(ft.root);

    // in an array too, and as the top-level element
    const ftText = goText.slice('{"t":'.length, -1);
    expect(YSON.parse(`[${ftText}]`)).toEqual([ft]);
    expect(YSON.parse(ftText)).toEqual(ft);
  });

  it('no rules: none written', () => {
    const doc = newDoc();
    expect(crdtOf(doc).getRules()).toBeUndefined();
    // Go writes no "rules" key for a FlatTree without rules
    const text = `{"t":FlatTree({"root":${doc.getRoot().t.toJSON()}})}`;
    const parsed = YSON.parse<Record<string, YSON.YSONValue>>(text);
    const ft = parsed.t;
    expect(YSON.isFlatTree(ft)).toBe(true);
    if (!YSON.isFlatTree(ft)) {
      return;
    }
    expect(ft.rules).toBeUndefined();
    expect(ft.root).toEqual(JSON.parse(doc.getRoot().t.toJSON()));
  });

  describe('bad input is refused', () => {
    const cases: Record<string, string> = {
      'unparsable content': `{"t":FlatTree({"root":{"type":"doc"},"rules":[{"node_type":"p","content":"(text"}]})}`,
      'bad table role': `{"t":FlatTree({"root":{"type":"doc"},"rules":[{"node_type":"p","table_role":"col"}]})}`,
      'unknown rule key': `{"t":FlatTree({"root":{"type":"doc"},"rules":[{"node_type":"p","contents":""}]})}`,
      'scoped not a bool': `{"t":FlatTree({"root":{"type":"doc"},"rules":[{"node_type":"p","scoped":"yes"}]})}`,
      'unknown key': `{"t":FlatTree({"root":{"type":"doc"},"schema":[]})}`,
      'no root': `{"t":FlatTree({"rules":[]})}`,
      'no argument': `{"t":FlatTree()}`,
      // Go checks this one with Validate on a built value; JS has no
      // Validate, so it is read from text.
      'rules that make no schema': `{"t":FlatTree({"root":{"type":"doc"},"rules":[{"node_type":"p","content":"+"}]})}`,
    };
    for (const [name, text] of Object.entries(cases)) {
      it(name, () => {
        let err: unknown;
        try {
          YSON.parse(text);
        } catch (e) {
          err = e;
        }
        // Go: ErrorIs(err, ErrInvalidYSON)
        expect(err).toBeInstanceOf(YorkieError);
        expect((err as YorkieError).code).toBe(Code.ErrInvalidArgument);
      });
    }
  });
});
