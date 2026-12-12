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
import { beforeEach, describe, expect, it } from 'vitest';
import { Counter, CounterType, DedupCounter, Document } from '@yorkie-js/sdk';
import {
  countView,
  readViews,
  resetCountedForTest,
  ViewsRoot,
} from '../../src/views';

const sdk = { Counter };

/**
 * `docWith` is a detached document whose root `views` is set by `init`.
 */
function docWith(init?: (root: Record<string, unknown>) => void) {
  const doc = new Document<ViewsRoot>('views-test', { disablePresence: true });
  if (init) doc.update((root) => init(root as Record<string, unknown>));
  return doc;
}

/**
 * `fake` is a root whose counter-shaped `views` returns `value`.
 */
function fake(value: unknown): ViewsRoot {
  return {
    views: { getValue: () => value, increase: () => undefined },
  } as unknown as ViewsRoot;
}

describe('readViews', () => {
  it('reads an Int or Long counter', () => {
    expect(readViews(docWith().getRoot())).toBeUndefined();
    const int = docWith((root) => (root.views = new Counter(42)));
    expect(readViews(int.getRoot())).toBe(42);
    const long = docWith((root) => (root.views = new Counter(BigInt(7))));
    expect(readViews(long.getRoot())).toBe(7);
    expect(readViews(fake(BigInt(2) ** BigInt(40)))).toBe(2 ** 40);
  });

  it('reads anything that is not a Counter as unknown', () => {
    for (const value of [5, '5', true, null, { getValue: 5 }, [1, 2]]) {
      const doc = docWith((root) => (root.views = value));
      expect(readViews(doc.getRoot())).toBeUndefined();
    }
    const dedup = docWith((root) => (root.views = new DedupCounter()));
    expect(readViews(dedup.getRoot())).toBeUndefined();
  });

  it('reads a negative count as 0 and a non-finite one as unknown', () => {
    const doc = docWith((root) => (root.views = new Counter(-3)));
    expect(readViews(doc.getRoot())).toBe(0);
    expect(readViews(fake(Number.NaN))).toBeUndefined();
    expect(readViews(fake(Number.POSITIVE_INFINITY))).toBeUndefined();
    expect(readViews(fake('12'))).toBeUndefined();
  });
});

describe('countView', () => {
  beforeEach(() => resetCountedForTest());

  it('creates the counter on the first view', () => {
    const doc = docWith();
    expect(countView(doc, sdk, 'views-a')).toBe(true);
    expect(readViews(doc.getRoot())).toBe(1);
    expect(doc.toSortedJSON()).toBe('{"views":1}');
    // Long, so it never wraps past 2,147,483,647 views.
    expect(doc.getRoot().views!.getValueType()).toBe(CounterType.Long);
  });

  it('adds to an existing counter', () => {
    const doc = docWith((root) => (root.views = new Counter(41)));
    expect(countView(doc, sdk, 'views-a')).toBe(true);
    expect(readViews(doc.getRoot())).toBe(42);
  });

  it('counts once per page load per key', () => {
    const doc = docWith();
    expect(countView(doc, sdk, 'views-a')).toBe(true);
    expect(countView(doc, sdk, 'views-a')).toBe(false);
    expect(readViews(doc.getRoot())).toBe(1);
    expect(countView(doc, sdk, 'views-b')).toBe(true);
    expect(readViews(doc.getRoot())).toBe(2);

    // A new page load counts again.
    resetCountedForTest();
    expect(countView(doc, sdk, 'views-a')).toBe(true);
    expect(readViews(doc.getRoot())).toBe(3);
  });

  it('leaves a views that is not a Counter untouched', () => {
    for (const value of [5, 'lots', { n: 1 }]) {
      resetCountedForTest();
      const doc = docWith((root) => (root.views = value));
      const before = doc.toSortedJSON();
      expect(countView(doc, sdk, 'views-a')).toBe(false);
      expect(doc.toSortedJSON()).toBe(before);
    }
    const dedup = docWith((root) => (root.views = new DedupCounter()));
    expect(countView(dedup, sdk, 'views-b')).toBe(false);
    expect(dedup.toSortedJSON()).toBe('{"views":0}');
  });

  it('spends the key even when it does not count', () => {
    const doc = docWith((root) => (root.views = 'broken'));
    expect(countView(doc, sdk, 'views-a')).toBe(false);
    doc.update((root) => (root.views = new Counter(0)));
    expect(countView(doc, sdk, 'views-a')).toBe(false);
    expect(readViews(doc.getRoot())).toBe(0);
  });
});
