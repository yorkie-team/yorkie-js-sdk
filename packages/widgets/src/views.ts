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
import type { Counter, Document } from '@yorkie-js/sdk';

/**
 * `ViewsRoot` is the root of a page's view document: one integer counter.
 * Anyone with the public key can write anything here, so readers check the
 * shape instead of trusting this type.
 */
export type ViewsRoot = { views?: Counter };

/**
 * `isIncrementable` reports whether `value` is a `Counter` that can be
 * increased. It checks the shape rather than the class so this module does
 * not load the SDK. Stored values cannot hold functions, so a plain object
 * or a primitive written in place of the counter never passes; neither does
 * a `DedupCounter`, which has no `increase`.
 */
function isIncrementable(value: unknown): value is Counter {
  if (typeof value !== 'object' || value === null) return false;
  const counter = value as Partial<Record<'getValue' | 'increase', unknown>>;
  return (
    typeof counter.getValue === 'function' &&
    typeof counter.increase === 'function'
  );
}

/**
 * `readViews` is the page's view count, or undefined when it is unknown: the
 * counter is missing, is not a `Counter`, or holds a value that is not a
 * finite number. A `Long` counter's bigint is read as a number. A negative
 * count, which only a hostile write can make, reads as 0.
 */
export function readViews(root: ViewsRoot): number | undefined {
  const views: unknown = (root as Record<string, unknown>).views;
  if (!isIncrementable(views)) return;
  const raw: unknown = views.getValue();
  const value =
    typeof raw === 'bigint' ? Number(raw) : typeof raw === 'number' ? raw : NaN;
  if (!Number.isFinite(value)) return;
  return Math.max(0, value);
}

// Document keys already counted in this page load. A reconnect, a bfcache
// restore or a second element with the same key does not count again; a
// full reload starts with an empty set and counts again.
const counted = new Set<string>();

/**
 * `countView` adds this page load's view to `doc`, creating the counter if
 * the document has none. It counts at most once per page load per
 * `documentKey`: the key is spent before the update, so a failed or refused
 * increment is not retried. A `views` that is present but not a `Counter` is
 * left as it is and spends the key too. It returns whether it counted.
 *
 * Two first visitors who both find no counter each create one, and the
 * later write replaces the earlier, so one of those first views is lost.
 * Once the counter exists, concurrent increments all add up.
 */
export function countView(
  doc: Document<ViewsRoot>,
  sdk: { Counter: typeof Counter },
  documentKey: string,
): boolean {
  if (counted.has(documentKey)) return false;
  counted.add(documentKey);

  let done = false;
  doc.update((root) => {
    const views: unknown = (root as Record<string, unknown>).views;
    if (views === undefined) {
      // A Long counter: an Int one wraps to a negative value past
      // 2,147,483,647 views.
      root.views = new sdk.Counter(BigInt(0));
    } else if (!isIncrementable(views)) {
      return;
    }
    root.views!.increase(1);
    done = true;
  }, 'Count a view');
  return done;
}

/**
 * `resetCountedForTest` forgets which keys were counted, so one test process
 * can act as several page loads.
 */
export function resetCountedForTest(): void {
  counted.clear();
}
