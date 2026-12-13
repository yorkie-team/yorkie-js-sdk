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

/**
 * `ReplayEntry` is one recorded event as the panel lists it. `isFiltered`
 * marks an event the slider hides; the replay still applies it.
 */
export type ReplayEntry = { isFiltered: boolean };

/**
 * `ReplayKey` names what a replayed document was built from. While it stays
 * the same, the list only grows, so a replayed prefix stays valid.
 */
export type ReplayKey = {
  docKey: string;
  syncGeneration: number;
  hidePresenceEvents: boolean;
};

/**
 * `ReplayProgress` records how far a replayed document has been taken.
 * `applied` counts the original events applied to it. `failedAt` is the
 * original index of the event that threw, absent when none did.
 */
export type ReplayProgress = {
  key: ReplayKey;
  applied: number;
  failedAt?: number;
};

/**
 * `ReplayFailure` describes a replay that stopped before the selected event:
 * `index` is the listed event that could not be applied, and `message` what
 * it threw.
 */
export type ReplayFailure = { index: number; message: string };

/**
 * `ReplayStep` is what the next replay has to do: apply the original events
 * in `[from, to)`, to a new document when `rebuild` is set and to the
 * already-replayed one otherwise.
 */
export type ReplayStep = { rebuild: boolean; from: number; to: number };

/**
 * `replayLength` returns how many original events have to be applied for the
 * replay to show the listed event at `index`. Hidden events are applied too,
 * so the count runs up to and including the original position of that event.
 */
export function replayLength(
  entries: ReadonlyArray<ReplayEntry>,
  index: number,
): number {
  let visible = 0;
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].isFiltered) continue;
    if (visible === index) return i + 1;
    visible++;
  }
  // NOTE(hackerwins): A re-announced document can hand over a list shorter
  // than the held position. Replaying everything there is mirrors the old
  // loop, which stopped at the end of the list instead of walking past it.
  return entries.length;
}

/**
 * `visibleIndex` returns the index in the listed events of the first listed
 * event at or after the original position `originalIndex`.
 */
export function visibleIndex(
  entries: ReadonlyArray<ReplayEntry>,
  originalIndex: number,
): number {
  let visible = 0;
  for (let i = 0; i < originalIndex && i < entries.length; i++) {
    if (!entries[i].isFiltered) visible++;
  }
  return visible;
}

/**
 * `sameKey` returns whether two keys name the same replay source.
 */
function sameKey(a: ReplayKey, b: ReplayKey): boolean {
  return (
    a.docKey === b.docKey &&
    a.syncGeneration === b.syncGeneration &&
    a.hidePresenceEvents === b.hidePresenceEvents
  );
}

/**
 * `planReplay` decides whether the replay can continue the document it has
 * already built or has to start over.
 *
 * It continues when the key is unchanged and the target lies at or past what
 * was applied: following the tail, or stepping forward. It rebuilds when the
 * list was replaced, the document or the presence filter changed, or the
 * target lies before what was applied, since a replayed document cannot be
 * rewound.
 */
export function planReplay(
  prev: ReplayProgress | undefined,
  key: ReplayKey,
  target: number,
): ReplayStep {
  if (!prev || !sameKey(prev.key, key) || target < prev.applied) {
    return { rebuild: true, from: 0, to: target };
  }

  if (prev.failedAt !== undefined) {
    // NOTE(hackerwins): Replaying is deterministic, so the event that threw
    // throws again: a target past it leaves the document where it stopped.
    // A target at it asks for the state before it, which the document no
    // longer is once the failed event has been partly applied.
    if (target > prev.failedAt) {
      return { rebuild: false, from: prev.applied, to: prev.applied };
    }
    return { rebuild: true, from: 0, to: target };
  }

  return { rebuild: false, from: prev.applied, to: target };
}

/**
 * `runReplay` applies the entries in `[from, to)` in order and stops at the
 * first one that throws. `applied` is the index one past the last entry that
 * was applied, which is also the index of the failed entry when there is one.
 */
export function runReplay<T>(
  entries: ReadonlyArray<T>,
  from: number,
  to: number,
  apply: (entry: T, index: number) => void,
): { applied: number; error?: unknown } {
  const end = Math.min(to, entries.length);
  for (let i = from; i < end; i++) {
    try {
      apply(entries[i], i);
    } catch (error) {
      return { applied: i, error };
    }
  }
  return { applied: Math.max(from, end) };
}

/**
 * `createView` returns a new object that reads through to `target`, with its
 * methods bound to it.
 *
 * NOTE(hackerwins): The replay mutates one document in place while it follows
 * the tail, but the tabs re-read it in effects keyed on its identity. Handing
 * them a fresh view of the same document after every step makes them re-read
 * it without rebuilding anything.
 */
export function createView<T extends object>(target: T): T {
  return new Proxy(target, {
    get(obj, prop) {
      const value = Reflect.get(obj, prop, obj);
      return typeof value === 'function' ? value.bind(obj) : value;
    },
  });
}
