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
// The gate is 0 in every cell, with and without undo. The PRNG is not Go's, so
// seed-for-seed results differ from Go's.

import { appendFileSync } from 'fs';
import { describe, it, expect } from 'vitest';
import { LogLevel, setLogLevel } from '@yorkie-js/sdk/src/util/logger';
import {
  Mix,
  env,
  mixFromEnv,
  runMixSeed,
} from '@yorkie-js/sdk/test/helper/array_mix';

/**
 * `runSeed` runs one seed and returns '' when every replica converged, or the
 * failure.
 */
function runSeed(seed: number, gc: boolean, m: Mix): string {
  let states: Array<string>;
  try {
    states = runMixSeed(seed, gc, m);
  } catch (err) {
    return (err as Error).message;
  }
  const i = states.findIndex((state) => state !== states[0]);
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
        expect(counts, summary).toEqual({ onlyGC: 0, onlyControl: 0, both: 0 });
      },
      3600000,
    );
  }
});
