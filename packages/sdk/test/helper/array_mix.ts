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

// The Array op mixes and the multi-replica seed loop of Go's
// pkg/document/gc_producer_fuzz_test.go, shared by the fuzz and the undo
// oracle so a seed means the same workload in both.

import { Document } from '@yorkie-js/sdk/src/document/document';
import { JSONArray } from '@yorkie-js/sdk/src/document/json/array';
import {
  AdvClient,
  AdvServer,
  mulberry32,
  newAdvClients,
} from '@yorkie-js/sdk/test/helper/adv_sync';

/**
 * `ArrayDoc` is the document every mix edits.
 */
export type ArrayDoc = { arr: JSONArray<any> };
/**
 * `Pick` draws an integer in [0, n).
 */
export type Pick = (n: number) => number;

/**
 * `Mix` is one workload configuration. See gc_producer_fuzz_test.ts for the
 * environment knobs.
 */
export type Mix = {
  nested: boolean;
  late: boolean;
  inflight: boolean;
  undoPct: number;
  noSet: boolean;
  clients: number;
  rounds: number;
};

/**
 * `env` reads a numeric knob from the environment. It throws on anything but an
 * integer of at least `min`: a typo would become NaN, run no step and report no
 * failure.
 */
export function env(key: string, def: number, min = 0): number {
  const value = Number(process.env[key] ?? def);
  if (!Number.isSafeInteger(value) || value < min) {
    throw new Error(
      `${key}=${process.env[key]} is not an integer of at least ${min}`,
    );
  }
  return value;
}

/**
 * `mixFromEnv` reads a mix from the environment.
 */
export function mixFromEnv(nested: boolean): Mix {
  return {
    nested,
    late: env('ADV_LATE', 1) === 1,
    inflight: env('ADV_INFLIGHT', 1) === 1,
    undoPct: env('ADV_UNDO', 0),
    noSet: env('ADV_NOSET', 0) === 1,
    clients: env('ADV_CLIENTS', 3),
    rounds: env('ADV_ROUNDS', 20),
  };
}

/**
 * `flatOp` covers every Array position API: insert at any index, append at any
 * length, delete, move by index, moveFront, moveLast, moveBefore, set. With
 * `noSet` the set draw does nothing, so the other draws stay paired.
 */
function flatOp(arr: JSONArray<any>, pick: Pick, tag: string, noSet: boolean) {
  const n = arr.length;
  const id = (i: number) => arr.getElementByIndex!(i)!.getID!();
  switch (pick(8)) {
    case 0:
      if (n === 0) {
        arr.push(tag);
        return;
      }
      arr.insertAfter!(id(pick(n)), tag);
      return;
    case 1:
      arr.push(tag);
      return;
    case 2:
      if (n > 0) {
        arr.delete!(pick(n));
      }
      return;
    case 3:
      if (n >= 2) {
        arr.moveAfterByIndex!(pick(n), pick(n));
      }
      return;
    case 4:
      if (n > 0) {
        arr.moveFront!(id(pick(n)));
      }
      return;
    case 5:
      if (n > 0) {
        arr.moveLast!(id(pick(n)));
      }
      return;
    case 6:
      if (n >= 2) {
        const i = pick(n);
        const j = pick(n);
        if (i !== j) {
          arr.moveBefore!(id(i), id(j));
        }
      }
      return;
    case 7:
      if (n > 0 && !noSet) {
        arr[pick(n)] = tag;
      }
      return;
  }
}

/**
 * `nestedOp` edits an array of arrays: the outer array gains, loses and
 * reorders inner arrays while the inner arrays are edited.
 */
function nestedOp(
  outer: JSONArray<any>,
  pick: Pick,
  tag: string,
  noSet: boolean,
) {
  const n = outer.length;
  const k = pick(8);
  switch (k) {
    case 0:
      outer.push([]);
      outer[n].push(tag);
      return;
    case 1:
      if (n > 0) {
        outer.delete!(pick(n));
      }
      return;
    case 2:
      if (n >= 2) {
        outer.moveAfterByIndex!(pick(n), pick(n));
      }
      return;
  }
  if (n === 0) {
    return;
  }
  const inner = outer[pick(n)] as JSONArray<any>;
  const m = inner.length;
  switch (k) {
    case 3:
    case 4:
      inner.push(tag);
      return;
    case 5:
      if (m > 0) {
        inner.delete!(pick(m));
      }
      return;
    case 6:
      if (m > 0 && !noSet) {
        inner[pick(m)] = tag;
      }
      return;
    case 7:
      if (m >= 2) {
        inner.moveAfterByIndex!(pick(m), pick(m));
      }
      return;
  }
}

/**
 * `arrayOp` runs one edit of the given mix on the array.
 */
export function arrayOp(
  arr: JSONArray<any>,
  pick: Pick,
  tag: string,
  m: { nested: boolean; noSet: boolean },
): void {
  if (m.nested) {
    nestedOp(arr, pick, tag, m.noSet);
  } else {
    flatOp(arr, pick, tag, m.noSet);
  }
}

/**
 * `initArray` writes the initial content of a mix.
 */
export function initArray(doc: Document<ArrayDoc>, nested: boolean): void {
  doc.update((r) => {
    r.arr = (nested
      ? [
          ['a', 'b'],
          ['c', 'd'],
        ]
      : ['a', 'b', 'c']) as unknown as JSONArray<any>;
  });
  // Undo must not remove the root array itself.
  doc.clearHistory();
}

function mixOp(c: AdvClient<ArrayDoc>, pick: Pick, m: Mix): void {
  if (m.undoPct > 0 && pick(100) < m.undoPct) {
    try {
      if (pick(2) === 0) {
        c.doc.history.undo();
      } else {
        c.doc.history.redo();
      }
    } catch (err) {
      throw new Error(`undo/redo: ${(err as Error).message}`);
    }
    return;
  }
  const tag = `${c.id.slice(22)}${pick(100)}`;
  c.doc.update((r) => arrayOp(r.arr, pick, tag, m));
}

/**
 * `runMixSeed` runs one seed on an `AdvServer` and returns every replica's
 * final state. It throws when an edit, an undo or a sync fails.
 */
export function runMixSeed(seed: number, gc: boolean, m: Mix): Array<string> {
  const rnd = mulberry32(seed);
  const pick = (n: number) => Math.floor(rnd() * n);
  const srv = new AdvServer();
  const cs = newAdvClients<ArrayDoc>(m.clients);
  // The round each client attaches at, 0 for before the first one.
  const start = cs.map((_, i) => (m.late && i >= 2 ? 1 + pick(m.rounds) : 0));
  const attached = start.map((round) => round === 0);

  initArray(cs[0].doc, m.nested);
  for (const [i, c] of cs.entries()) {
    if (attached[i]) {
      srv.sync(c, gc);
    }
  }

  for (let round = 0; round < m.rounds; round++) {
    for (const [i, c] of cs.entries()) {
      if (attached[i] && pick(100) < 70) {
        mixOp(c, pick, m);
      }
    }
    for (const [i, c] of cs.entries()) {
      if (!attached[i]) {
        if (round + 1 >= start[i]) {
          srv.sync(c, gc);
          attached[i] = true;
        }
      } else if (pick(100) < 55) {
        if (m.inflight && pick(100) < 40) {
          const r = srv.request(c);
          mixOp(c, pick, m);
          srv.reply(r, gc);
        } else {
          srv.sync(c, gc);
        }
      }
    }
  }
  for (let i = 0; i < 6; i++) {
    for (const c of cs) {
      srv.sync(c, gc);
    }
  }

  return cs.map((c) => c.doc.toSortedJSON());
}
