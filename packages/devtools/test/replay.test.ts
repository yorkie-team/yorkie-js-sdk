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
  createView,
  planReplay,
  replayLength,
  runReplay,
  visibleIndex,
  type ReplayKey,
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

  it('stays where a failed replay stopped while the target is past it', () => {
    const prev = { key, applied: 2, failedAt: 2 };
    expect(planReplay(prev, key, 6)).toEqual({
      rebuild: false,
      from: 2,
      to: 2,
    });
  });

  it('rebuilds a failed replay to show the state before the failure', () => {
    const prev = { key, applied: 2, failedAt: 2 };
    expect(planReplay(prev, key, 2)).toEqual({ rebuild: true, from: 0, to: 2 });
    expect(planReplay(prev, key, 1)).toEqual({ rebuild: true, from: 0, to: 1 });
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
