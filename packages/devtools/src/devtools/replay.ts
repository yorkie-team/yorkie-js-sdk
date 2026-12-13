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
 *
 * NOTE(hackerwins): `hidePresenceEvents` only changes which events the slider
 * lists, not which ones the replay applies, so a filter toggle could keep the
 * replayed document. It is part of the key on purpose: the listed index means
 * a different original position after a toggle, and rebuilding once per
 * toggle is cheaper to reason about than mapping the held position across.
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
    // throws again. `advanceReplay` leaves a failed document at exactly the
    // events before it (`applied === failedAt`), so a target at or past it
    // has nothing left to apply.
    return { rebuild: false, from: prev.applied, to: prev.applied };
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
 * it without rebuilding anything. The view is not the document: pass it only
 * to calls that read it, never to an API keyed on the Document's identity.
 */
export function createView<T extends object>(target: T): T {
  return new Proxy(target, {
    get(obj, prop) {
      const value = Reflect.get(obj, prop, obj);
      return typeof value === 'function' ? value.bind(obj) : value;
    },
  });
}

/**
 * `ReplayState` is what the panel keeps between replays: the replayed
 * document, how far it got, and the failure that stopped it, if one did.
 * `failure` is kept while `progress.failedAt` is set, shown or not.
 */
export type ReplayState<D> = {
  doc: D;
  progress: ReplayProgress;
  failure?: ReplayFailure;
};

/**
 * `ReplayOutcome` is the result of `advanceReplay`. `failure` is the failure
 * to show for the selected event, absent when there is none to show.
 * `docChanged` tells whether `state.doc` is a new document or was mutated.
 * `thrown` is set only when this call ran into the failure.
 */
export type ReplayOutcome<D> = {
  state: ReplayState<D>;
  failure?: ReplayFailure;
  docChanged: boolean;
  thrown?: { index: number; error: unknown };
};

/**
 * `advanceReplay` takes the replayed document from `prev` to the listed event
 * at `listedIndex` of `entries`, building a new one with `makeDoc` when it
 * cannot continue the old one.
 *
 * When an event throws, the document may already be partly changed by it:
 * `apply` hands one recorded batch to the document, which applies its events
 * one by one. The replay is then rebuilt once up to the event before it, so
 * the shown state is really the state before the failed event. Failures are
 * rare, so the second replay costs little in practice.
 */
export function advanceReplay<D, E extends ReplayEntry>(
  prev: ReplayState<D> | undefined,
  key: ReplayKey,
  entries: ReadonlyArray<E>,
  listedIndex: number,
  makeDoc: () => D,
  apply: (doc: D, entry: E, index: number) => void,
): ReplayOutcome<D> {
  const target = replayLength(entries, listedIndex);
  const step = planReplay(prev?.progress, key, target);
  let doc = step.rebuild ? makeDoc() : prev!.doc;
  const run = (from: number, to: number) =>
    runReplay(entries, from, to, (entry, i) => apply(doc, entry, i));

  let result = run(step.from, step.to);
  if ('error' in result) {
    const thrown = { index: result.applied, error: result.error };
    // NOTE(hackerwins): A deterministic replay does not throw before the
    // event that threw last time, but if it does, the earlier event is the
    // one that stops it, so loop until a rebuild runs clean.
    let failedAt = result.applied;
    let error = result.error;
    for (;;) {
      doc = makeDoc();
      result = run(0, failedAt);
      if (!('error' in result)) break;
      failedAt = result.applied;
      error = result.error;
    }
    const failure: ReplayFailure = {
      index: visibleIndex(entries, failedAt),
      message: error instanceof Error ? error.message : String(error),
    };
    return {
      state: { doc, progress: { key, applied: failedAt, failedAt }, failure },
      failure,
      docChanged: true,
      thrown,
    };
  }

  const failedAt = step.rebuild ? undefined : prev!.progress.failedAt;
  const failure = failedAt === undefined ? undefined : prev!.failure;
  return {
    state: {
      doc,
      progress: { key, applied: result.applied, failedAt },
      failure,
    },
    // NOTE(hackerwins): A failed document still holds every event before the
    // failure, so a selection at or before it shows the right state and needs
    // no notice. The kept object is handed back as is, so setting it as state
    // again does not render the panel.
    failure: failedAt !== undefined && target > failedAt ? failure : undefined,
    docChanged: step.rebuild || result.applied > step.from,
  };
}
