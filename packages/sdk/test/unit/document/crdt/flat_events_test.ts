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
  EvNode,
  flatTreeChanges,
} from '@yorkie-js/sdk/src/document/crdt/flat_events';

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
