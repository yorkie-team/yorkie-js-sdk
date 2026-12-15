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

// Paired-attribution fuzz for the Array producer rule, ported from Go's
// TestAdvArrayPaired (pkg/document/gc_producer_fuzz_test.go). Every seed runs
// twice on AdvServer, with collection off and on, every change through
// protobuf, and only a seed whose control passes and whose collection-on run
// fails is counted. Like gc_rga_fuzz_test.ts it is opt-in:
//
//   RGA_FUZZ=1 pnpm sdk exec vitest run test/unit/document/gc_producer_fuzz_test.ts
//
// Knobs (environment), as in Go:
//
//   ADV_SEEDS=1000      seeds per mix, starting at ADV_SEED_START=0
//   ADV_CLIENTS=3       clients; ADV_ROUNDS=20 rounds of edit-then-sync
//   ADV_UNDO=0          percent of local steps that are an undo or a redo
//   ADV_MIX=flat,nested which op mixes to run
//   ADV_LATE=1          clients from the third on attach at a random round
//   ADV_INFLIGHT=1      some syncs edit between the request and its reply
//   ADV_NOSET=0         1 drops the set ops
//   RGA_FUZZ_OUT=path   append the summary lines to a file
//
// The gate is 0 without undo. With ADV_UNDO the counts are only reported: an
// undo or a redo still names anchors a peer may have collected. The PRNG is
// not Go's, so seed-for-seed results differ from Go's.

import { appendFileSync } from 'fs';
import { describe, it, expect } from 'vitest';
import { JSONArray } from '@yorkie-js/sdk/src/document/json/array';
import { LogLevel, setLogLevel } from '@yorkie-js/sdk/src/util/logger';
import {
  AdvClient,
  AdvServer,
  mulberry32,
  newAdvClients,
} from '@yorkie-js/sdk/test/helper/adv_sync';

type Doc = { arr: JSONArray<any> };
type Pick = (n: number) => number;

type Mix = {
  nested: boolean;
  late: boolean;
  inflight: boolean;
  undoPct: number;
  noSet: boolean;
  clients: number;
  rounds: number;
};

function env(key: string, def: number): number {
  return Number(process.env[key] ?? def);
}

function mixFromEnv(nested: boolean): Mix {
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

function mixOp(c: AdvClient<Doc>, pick: Pick, m: Mix): void {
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
  c.doc.update((r) =>
    m.nested
      ? nestedOp(r.arr, pick, tag, m.noSet)
      : flatOp(r.arr, pick, tag, m.noSet),
  );
}

/**
 * `runSeed` runs one seed and returns '' when every replica converged, or the
 * failure.
 */
function runSeed(seed: number, gc: boolean, m: Mix): string {
  const rnd = mulberry32(seed);
  const pick = (n: number) => Math.floor(rnd() * n);
  const srv = new AdvServer();
  const cs = newAdvClients<Doc>(m.clients);
  // The round each client attaches at, 0 for before the first one.
  const start = cs.map((_, i) => (m.late && i >= 2 ? 1 + pick(m.rounds) : 0));
  const attached = start.map((round) => round === 0);

  try {
    cs[0].doc.update((r) => {
      r.arr = (m.nested
        ? [
            ['a', 'b'],
            ['c', 'd'],
          ]
        : ['a', 'b', 'c']) as unknown as JSONArray<any>;
    });
    // Undo must not remove the root array itself.
    cs[0].doc.clearHistory();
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
  } catch (err) {
    return (err as Error).message;
  }

  const want = cs[0].doc.toSortedJSON();
  const i = cs.findIndex((c) => c.doc.toSortedJSON() !== want);
  return i < 0 ? '' : `DIVERGED c0 vs c${i}`;
}

function category(failure: string): string {
  if (failure.startsWith('DIVERGED')) {
    return 'diverged';
  }
  return failure.startsWith('undo/redo') ? 'undo' : 'error';
}

describe.skipIf(!process.env.RGA_FUZZ)('Array producer fuzz (opt-in)', () => {
  setLogLevel(LogLevel.Fatal);
  const seeds = env('ADV_SEEDS', 1000);
  const from = env('ADV_SEED_START', 0);

  for (const name of (process.env.ADV_MIX ?? 'flat,nested').split(',')) {
    it(
      name,
      () => {
        const m = mixFromEnv(name === 'nested');
        const counts = { onlyGC: 0, onlyControl: 0, both: 0 };
        const cats: Record<string, number> = {};
        const first: Record<string, string> = {};
        for (let seed = from; seed < from + seeds; seed++) {
          const control = runSeed(seed, false, m);
          const collected = runSeed(seed, true, m);
          if (!control && !collected) {
            continue;
          }
          const kind = !control ? 'onlyGC' : collected ? 'both' : 'onlyControl';
          counts[kind]++;
          const failure = control || collected;
          const key = `${kind} ${category(failure)}`;
          cats[key] = (cats[key] ?? 0) + 1;
          first[key] ??= `seed=${seed} ${failure.slice(0, 200)}`;
        }

        const summary =
          `${JSON.stringify(m)} seeds=${from}..${from + seeds - 1} | ` +
          `${JSON.stringify(counts)} ${JSON.stringify(cats)} ` +
          `first=${JSON.stringify(first)}`;
        if (process.env.RGA_FUZZ_OUT) {
          appendFileSync(process.env.RGA_FUZZ_OUT, summary + '\n');
        }
        if (m.undoPct === 0) {
          expect(counts, summary).toEqual({
            onlyGC: 0,
            onlyControl: 0,
            both: 0,
          });
        }
      },
      3600000,
    );
  }
});
