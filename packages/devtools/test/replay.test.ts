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
import {
  advanceReplay,
  createView,
  planReplay,
  replayLength,
  runReplay,
  visibleIndex,
  type ReplayKey,
  type ReplayState,
} from '../src/devtools/replay';

const entries = (flags: string) =>
  [...flags].map((c) => ({ isFiltered: c === 'p' }));

const key: ReplayKey = {
  docKey: 'doc',
  syncGeneration: 1,
  hidePresenceEvents: false,
};

describe('replayLength', () => {
  it('counts one event per listed event without a filter', () => {
    expect(replayLength(entries('rrr'), 0)).toBe(1);
    expect(replayLength(entries('rrr'), 2)).toBe(3);
  });

  it('applies the hidden events before the listed one', () => {
    // r p p r p r: listed events sit at original positions 0, 3 and 5.
    const list = entries('rpprpr');
    expect(replayLength(list, 0)).toBe(1);
    expect(replayLength(list, 1)).toBe(4);
    expect(replayLength(list, 2)).toBe(6);
  });

  it('stops at the end of a list shorter than the held position', () => {
    expect(replayLength(entries('rr'), 5)).toBe(2);
    expect(replayLength([], 0)).toBe(0);
  });
});

describe('visibleIndex', () => {
  it('maps an original position to the listed event at or after it', () => {
    const list = entries('rpprpr');
    expect(visibleIndex(list, 0)).toBe(0);
    expect(visibleIndex(list, 1)).toBe(1);
    expect(visibleIndex(list, 3)).toBe(1);
    expect(visibleIndex(list, 5)).toBe(2);
  });
});

describe('planReplay', () => {
  it('builds from the start when nothing was replayed', () => {
    expect(planReplay(undefined, key, 3)).toEqual({
      rebuild: true,
      from: 0,
      to: 3,
    });
  });

  it('applies only the appended events while following the tail', () => {
    const prev = { key, applied: 3 };
    expect(planReplay(prev, key, 5)).toEqual({
      rebuild: false,
      from: 3,
      to: 5,
    });
    expect(planReplay(prev, key, 3)).toEqual({
      rebuild: false,
      from: 3,
      to: 3,
    });
  });

  it('rebuilds when the user scrubs backwards', () => {
    const prev = { key, applied: 5 };
    expect(planReplay(prev, key, 2)).toEqual({ rebuild: true, from: 0, to: 2 });
  });

  it('rebuilds when the list, the document or the filter changes', () => {
    const prev = { key, applied: 3 };
    for (const next of [
      { ...key, syncGeneration: 2 },
      { ...key, docKey: 'other' },
      { ...key, hidePresenceEvents: true },
    ]) {
      expect(planReplay(prev, next, 4)).toEqual({
        rebuild: true,
        from: 0,
        to: 4,
      });
    }
  });

  it('applies nothing more to a failed replay at or past the failure', () => {
    // A failed replay holds exactly the events before the failure, so it
    // already shows the state for a target at it.
    const prev = { key, applied: 2, failedAt: 2 };
    expect(planReplay(prev, key, 6)).toEqual({
      rebuild: false,
      from: 2,
      to: 2,
    });
    expect(planReplay(prev, key, 2)).toEqual({
      rebuild: false,
      from: 2,
      to: 2,
    });
  });

  it('rebuilds a failed replay for a target before the failure', () => {
    const prev = { key, applied: 2, failedAt: 2 };
    expect(planReplay(prev, key, 1)).toEqual({ rebuild: true, from: 0, to: 1 });
  });

  it('rebuilds a failed replay when the key changes', () => {
    const prev = { key, applied: 2, failedAt: 2 };
    expect(planReplay(prev, { ...key, syncGeneration: 2 }, 6)).toEqual({
      rebuild: true,
      from: 0,
      to: 6,
    });
  });
});

describe('runReplay', () => {
  it('applies the range in order', () => {
    const seen: Array<number> = [];
    const result = runReplay([10, 11, 12, 13], 1, 3, (e) => seen.push(e));
    expect(seen).toEqual([11, 12]);
    expect(result).toEqual({ applied: 3 });
  });

  it('stops at the first entry that throws', () => {
    const seen: Array<number> = [];
    const error = new Error('bad event');
    const result = runReplay([0, 1, 2, 3], 0, 4, (e) => {
      if (e === 2) throw error;
      seen.push(e);
    });
    expect(seen).toEqual([0, 1]);
    expect(result).toEqual({ applied: 2, error });
  });

  it('does not walk past the end of the list', () => {
    expect(runReplay([0, 1], 0, 5, () => {})).toEqual({ applied: 2 });
  });
});

describe('createView', () => {
  it('returns a new identity that reads the same mutable target', () => {
    const counter = {
      value: 0,
      increase() {
        this.value++;
      },
      get() {
        return this.value;
      },
    };
    const a = createView(counter);
    const b = createView(counter);
    expect(a).not.toBe(b);

    counter.increase();
    expect(a.get()).toBe(1);
    // A method detached from the view keeps its target.
    const { get } = b;
    expect(get()).toBe(1);
  });
});

describe('advanceReplay', () => {
  type Entry = { isFiltered: boolean; bad?: boolean };
  type Doc = { id: number; applied: Array<number> };

  // NOTE(hackerwins): A bad entry changes the document before it throws, the
  // way `applyDocEventsForReplay` can apply part of a batch.
  const setup = () => {
    const made: Array<Doc> = [];
    const makeDoc = () => {
      const doc = { id: made.length, applied: [] as Array<number> };
      made.push(doc);
      return doc;
    };
    const apply = (doc: Doc, entry: Entry, index: number) => {
      doc.applied.push(index);
      if (entry.bad) throw new Error(`bad event ${index}`);
    };
    let state: ReplayState<Doc> | undefined;
    const advance = (
      list: Array<Entry>,
      index: number,
      replayKey: ReplayKey = key,
    ) => {
      const outcome = advanceReplay(
        state,
        replayKey,
        list,
        index,
        makeDoc,
        apply,
      );
      state = outcome.state;
      return outcome;
    };
    return { made, advance };
  };

  const good = (): Entry => ({ isFiltered: false });
  const bad = (): Entry => ({ isFiltered: false, bad: true });
  const range = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => from + i);

  it('carries a failure across appends and clears it once scrubbed back', () => {
    const { made, advance } = setup();
    const list: Array<Entry> = [good(), good(), good()];

    let outcome = advance(list, 2);
    expect(outcome.docChanged).toBe(true);
    expect(outcome.failure).toBeUndefined();
    expect(outcome.state.doc.applied).toEqual([0, 1, 2]);

    // Following the tail applies only the appended event, three times.
    for (let n = 3; n < 6; n++) {
      list.push(good());
      outcome = advance(list, n);
      expect(outcome.docChanged).toBe(true);
      expect(outcome.state.doc).toBe(made[0]);
    }
    expect(made).toHaveLength(1);
    expect(made[0].applied).toEqual(range(0, 6));

    // The event at 6 throws. The document is rebuilt to the events before it,
    // so the partly applied event does not show.
    list.push(bad(), good());
    outcome = advance(list, 7);
    expect(outcome.thrown).toMatchObject({ index: 6 });
    expect(outcome.failure).toEqual({ index: 6, message: 'bad event 6' });
    expect(outcome.docChanged).toBe(true);
    expect(outcome.state.doc.applied).toEqual(range(0, 6));
    expect(outcome.state.progress).toEqual({ key, applied: 6, failedAt: 6 });
    const failure = outcome.failure;
    const failedDoc = outcome.state.doc;

    // An append past the failure applies nothing and keeps the notice.
    list.push(good());
    outcome = advance(list, 8);
    expect(outcome.thrown).toBeUndefined();
    expect(outcome.docChanged).toBe(false);
    expect(outcome.failure).toBe(failure);
    expect(outcome.state.doc).toBe(failedDoc);

    // The event right before the failure is what the document already shows.
    outcome = advance(list, 5);
    expect(outcome.docChanged).toBe(false);
    expect(outcome.failure).toBeUndefined();
    expect(outcome.state.doc).toBe(failedDoc);

    // Stepping past it again shows the kept failure without replaying.
    outcome = advance(list, 8);
    expect(outcome.docChanged).toBe(false);
    expect(outcome.failure).toBe(failure);

    // Scrubbing before the failure rebuilds and clears the notice.
    const count = made.length;
    outcome = advance(list, 3);
    expect(outcome.docChanged).toBe(true);
    expect(outcome.failure).toBeUndefined();
    expect(made).toHaveLength(count + 1);
    expect(outcome.state.doc.applied).toEqual(range(0, 4));
    expect(outcome.state.progress.failedAt).toBeUndefined();

    // Scrubbing forward again reproduces the failure.
    outcome = advance(list, 8);
    expect(outcome.thrown).toMatchObject({ index: 6 });
    expect(outcome.failure).toEqual({ index: 6, message: 'bad event 6' });
    expect(outcome.state.doc.applied).toEqual(range(0, 6));

    // A replaced list rebuilds even while failed.
    const replaced = range(0, 4).map(good);
    outcome = advance(replaced, 3, { ...key, syncGeneration: 2 });
    expect(outcome.docChanged).toBe(true);
    expect(outcome.failure).toBeUndefined();
    expect(outcome.state.doc.applied).toEqual(range(0, 4));
    expect(outcome.state.progress.failedAt).toBeUndefined();
  });

  it('does not hand over the document when nothing was applied', () => {
    const { advance } = setup();
    const list = [good(), good()];
    advance(list, 1);
    const outcome = advance(list, 1);
    expect(outcome.docChanged).toBe(false);
  });

  it('reports a failure at the listed index', () => {
    // r p x r: the bad event sits at original 2, listed 1.
    const { advance } = setup();
    const list = [good(), { isFiltered: true }, bad(), good()];
    const outcome = advance(list, 2);
    expect(outcome.failure).toEqual({ index: 1, message: 'bad event 2' });
    expect(outcome.state.doc.applied).toEqual([0, 1]);
  });
});
