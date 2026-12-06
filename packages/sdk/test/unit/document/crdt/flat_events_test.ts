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

// A port of yorkie's pkg/document/json/flat_events_test.go.

import { describe, it, expect } from 'vitest';
import {
  applyFlatChange,
  EvNode,
  evIndexToPath,
  flatTreeChanges,
  flatTreeOf,
} from '@yorkie-js/sdk/src/document/crdt/flat_events';
import { Document } from '@yorkie-js/sdk/src/document/document';
import { FlatTree } from '@yorkie-js/sdk/src/yorkie';
import { CRDTFlatTree } from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import { FlatView } from '@yorkie-js/sdk/src/document/crdt/flat_view';

/**
 * `eventParas` is a root of paragraphs, each holding one text and the given
 * attributes.
 */
function eventParas(
  attrs: Record<string, string> | undefined,
  ...texts: Array<string>
): EvNode {
  const root: EvNode = { type: 'root', children: [] };
  for (const s of texts) {
    root.children!.push({
      type: 'p',
      ...(attrs ? { attributes: attrs } : {}),
      children: [{ type: 'text', value: s }],
    });
  }
  return root;
}

describe('TestFlatTreeChanges', () => {
  it('same views have no change', () => {
    const { fine, block } = flatTreeChanges(
      undefined,
      eventParas(undefined, 'ab'),
      eventParas(undefined, 'ab'),
    );
    // Go returns nil slices; JS returns empty arrays.
    expect(fine).toEqual([]);
    expect(block).toEqual([]);
  });

  it('typing is a text change', () => {
    const { fine, block } = flatTreeChanges(
      undefined,
      eventParas(undefined, 'ab'),
      eventParas(undefined, 'axb'),
    );
    expect(block.length).toBe(1);
    expect(fine.length).toBe(1);
    expect(fine[0].kind).toBe('text');
    expect(fine[0].from).toBe(2);
    expect(fine[0].to).toBe(2);
    expect(fine[0].value![0].value).toBe('x');
  });

  it('enter is a split', () => {
    const { fine } = flatTreeChanges(
      undefined,
      eventParas(undefined, 'ab'),
      eventParas(undefined, 'a', 'b'),
    );
    expect(fine).toEqual([{ kind: 'split', from: 2, to: 2, splitLevel: 1 }]);
  });

  it('deleting a boundary is a merge', () => {
    const { fine } = flatTreeChanges(
      undefined,
      eventParas(undefined, 'a', 'b'),
      eventParas(undefined, 'ab'),
    );
    expect(fine).toEqual([{ kind: 'merge', from: 2, to: 4, mergeLevel: 1 }]);
  });

  it('an attribute is a style change', () => {
    const { fine } = flatTreeChanges(
      undefined,
      eventParas(undefined, 'ab'),
      eventParas({ k: 'v' }, 'ab'),
    );
    expect(fine).toEqual([
      { kind: 'style', from: 0, to: 1, attributes: { k: 'v' } },
    ]);
  });
});

// JS only: yorkie computes no paths for FlatTree events.
describe('applyFlatChange and evIndexToPath', () => {
  it('apply the fine changes one after another to give the view after', () => {
    const p = (attrs: Record<string, string> | undefined, s: string) =>
      eventParas(attrs, s).children![0];
    const cases: Array<[EvNode, EvNode]> = [
      [eventParas(undefined, 'ab'), eventParas(undefined, 'axb')],
      [eventParas(undefined, 'abcd'), eventParas(undefined, 'ab', 'cd')],
      [eventParas(undefined, 'ab', 'cd'), eventParas(undefined, 'abcd')],
      [eventParas(undefined, 'ab'), eventParas({ a: '1' }, 'ab')],
      [
        eventParas({ a: '1' }, 'abcd'),
        { type: 'root', children: [p({ a: '1' }, 'ab'), p({ a: '2' }, 'cd')] },
      ],
      [
        { type: 'root', children: [p(undefined, 'ab'), p({ a: '1' }, 'cd')] },
        { type: 'root', children: [p({ b: '2' }, 'ab'), p(undefined, 'cd')] },
      ],
    ];
    for (const [before, after] of cases) {
      const { fine } = flatTreeChanges(undefined, before, after);
      expect(fine.length).toBeGreaterThan(0);
      let tree: EvNode | undefined = before;
      for (const c of fine) {
        tree = applyFlatChange(tree!, c);
        expect(tree).toBeDefined();
      }
      expect(tree).toEqual(after);
    }
  });

  it('refuses a change that does not apply', () => {
    const root = eventParas(undefined, 'ab');
    expect(applyFlatChange(root, { kind: 'text', from: 3, to: 9 })).toBe(
      undefined,
    );
    expect(
      applyFlatChange(root, { kind: 'style', from: 1, to: 2, attributes: {} }),
    ).toBe(undefined);
    expect(
      applyFlatChange(root, { kind: 'split', from: 1, to: 1, splitLevel: 2 }),
    ).toBe(undefined);
  });

  it('finds the paths the view finds', () => {
    type Doc = { t: FlatTree };
    const doc = new Document<Doc>('paths');
    doc.update((r) => {
      r.t = new FlatTree({
        type: 'root',
        children: [
          { type: 'p', children: [{ type: 'text', value: 'ab' }] },
          {
            type: 'ul',
            children: [
              {
                type: 'li',
                children: [
                  {
                    type: 'p',
                    children: [
                      { type: 'text', value: 'c' },
                      { type: 'img', children: [] },
                      { type: 'text', value: '\u{1F600}d' },
                    ],
                  },
                ],
              },
            ],
          },
          { type: 'p', children: [] },
        ],
      });
    });
    const view = FlatView.of(
      doc.getRootObject().get('t') as unknown as CRDTFlatTree,
    );
    const tree = flatTreeOf(view);
    for (let i = 0; i <= view.len(); i++) {
      let want: Array<number> | undefined;
      try {
        want = view.indexToPath(i);
      } catch {
        want = undefined;
      }
      expect(evIndexToPath(tree, i), `index ${i}`).toEqual(want);
    }
    expect(evIndexToPath(tree, view.len() + 1)).toBe(undefined);
  });
});
