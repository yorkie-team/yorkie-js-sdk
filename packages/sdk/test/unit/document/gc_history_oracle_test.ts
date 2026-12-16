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

// Oracles for a change to how history replays, ported from Go's
// pkg/document/gc_history_oracle_test.go. Such a change is visible without any
// collection, so gc_producer_fuzz_test.ts cannot see it. Opt-in:
//
//   RGA_FUZZ=1 pnpm sdk exec vitest run test/unit/document/gc_history_oracle_test.ts
//
// `single` drives one replica through random Array edits, undo and redo, and
// checks every undo against the state before the change it reverses and every
// redo against the one after. Each seed runs with collection off and with a
// local collection at random points.
//
// `golden` runs the seed loop of gc_producer_fuzz_test.ts with collection off
// and records every replica's final state.
//
// Neither is at 0 by itself: an Array element is named by identity, not by
// slot, so an undo whose anchor element moved since it was captured does not
// always land where the element was. Record a golden on the commit to compare
// with, then run against it. `regress` counts the seeds that passed there and
// fail now, and the gate is 0.
//
// Knobs (environment), besides those of gc_producer_fuzz_test.ts:
//
//   ADV_ORACLE_STEPS=60 steps per seed; ADV_ORACLE_UNDO=35 percent of them an
//                       undo or a redo; ADV_ORACLE_GC=20 percent followed by a
//                       collection
//   ADV_SINGLE_GOLDEN_WRITE=path, ADV_SINGLE_GOLDEN=path  for `single`
//   ADV_GOLDEN_WRITE=path, ADV_GOLDEN=path                for `golden`

import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'fs';
import { describe, it, expect } from 'vitest';
import { LogLevel, setLogLevel } from '@yorkie-js/sdk/src/util/logger';
import { MaxUndoRedoStackDepth } from '@yorkie-js/sdk/src/document/history';
import { mulberry32, newAdvClients } from '@yorkie-js/sdk/test/helper/adv_sync';
import {
  ArrayDoc,
  arrayOp,
  env,
  initArray,
  mixFromEnv,
  runMixSeed,
} from '@yorkie-js/sdk/test/helper/array_mix';

const mixes = (process.env.ADV_MIX ?? 'flat,nested').split(',');
const seeds = env('ADV_SEEDS', 200);
const from = env('ADV_SEED_START', 0);

/**
 * `Golden` compares the outcome of each seed with the one another commit
 * recorded under the same key.
 */
class Golden {
  public counts = { regress: 0, fixed: 0, changed: 0, missing: 0 };
  public first: Array<string> = [];
  private want?: Map<string, string>;
  private writePath?: string;
  private lines: Array<string> = [];

  constructor(readVar: string, writeVar: string) {
    const path = process.env[readVar];
    if (path) {
      this.want = new Map(
        readFileSync(path, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => {
            const at = line.lastIndexOf('\t');
            return [line.slice(0, at), line.slice(at + 1)] as const;
          }),
      );
    }
    this.writePath = process.env[writeVar];
  }

  /**
   * `add` records the outcome of one seed, `ok <state>` or a failure.
   */
  public add(key: string, outcome: string): void {
    this.lines.push(`${key}\t${outcome}`);
    if (!this.want) {
      return;
    }
    const want = this.want.get(key);
    if (want === undefined) {
      this.counts.missing++;
    } else if (want.startsWith('ok ') && !outcome.startsWith('ok ')) {
      this.counts.regress++;
      this.first.push(`${key}: want ${want}, got ${outcome}`);
    } else if (!want.startsWith('ok ') && outcome.startsWith('ok ')) {
      this.counts.fixed++;
    } else if (want !== outcome) {
      this.counts.changed++;
    }
  }

  /**
   * `finish` writes the recorded outcomes and checks the gate.
   */
  public finish(label: string): void {
    if (this.writePath) {
      if (!existsSync(this.writePath)) {
        writeFileSync(this.writePath, '');
      }
      appendFileSync(this.writePath, this.lines.join('\n') + '\n');
    }
    const summary =
      `ORACLE ${label}` + (this.want ? ` ${JSON.stringify(this.counts)}` : '');
    if (process.env.RGA_FUZZ_OUT) {
      appendFileSync(process.env.RGA_FUZZ_OUT, summary + '\n');
    }
    if (this.want) {
      expect(
        [this.counts.regress, this.counts.missing],
        `${summary} ${this.first.slice(0, 5).join('\n')}`,
      ).toEqual([0, 0]);
    }
  }
}

/**
 * `runOracleSeed` runs one single-replica seed and returns `ok <state>`,
 * `mismatch@<step>`, `drift@<step>` or `error@<step>`.
 *
 * The stacks of the model follow the pushes of the real ones, so the oracle
 * checks the states the history restores, not which edits are undoable.
 */
function runOracleSeed(
  seed: number,
  nested: boolean,
  gc: boolean,
  purged: { count: number },
): string {
  const steps = env('ADV_ORACLE_STEPS', 60);
  const undoPct = env('ADV_ORACLE_UNDO', 35);
  const gcPct = env('ADV_ORACLE_GC', 20);
  const noSet = env('ADV_NOSET', 0) === 1;

  const rnd = mulberry32(seed);
  const pick = (n: number) => Math.floor(rnd() * n);
  const { doc } = newAdvClients<ArrayDoc>(1)[0];
  initArray(doc, nested);

  type Entry = { before: string; after: string };
  let undo: Array<Entry> = [];
  let redo: Array<Entry> = [];
  const push = (stack: Array<Entry>, entry: Entry) =>
    [...stack, entry].slice(-MaxUndoRedoStackDepth);
  const undoTop = () => doc.getUndoStackForTest().at(-1);
  const redoTop = () => doc.getRedoStackForTest().at(-1);

  for (let step = 0; step < steps; step++) {
    const before = doc.toSortedJSON();
    const [undoWas, redoWas] = [undoTop(), redoTop()];
    try {
      if (pick(100) < undoPct) {
        const isUndo = pick(2) === 0;
        if (isUndo) {
          doc.history.undo();
        } else {
          doc.history.redo();
        }
        const after = doc.toSortedJSON();
        const entry = (isUndo ? undo : redo).pop();
        const want = !entry ? before : isUndo ? entry.before : entry.after;
        if (after !== want) {
          return `mismatch@${step}`;
        }
        // The reverse lands on the other stack only when the replay produced
        // operations.
        if (entry && isUndo && redoTop() !== redoWas) {
          redo = push(redo, entry);
        } else if (entry && !isUndo && undoTop() !== undoWas) {
          undo = push(undo, entry);
        }
      } else {
        doc.update((r) => arrayOp(r.arr, pick, `v${step}`, { nested, noSet }));
        if (undoTop() !== undoWas) {
          undo = push(undo, { before, after: doc.toSortedJSON() });
        }
        if (!redoTop()) {
          redo = [];
        }
      }
    } catch {
      return `error@${step}`;
    }

    if (undo.length !== doc.getUndoStackForTest().length) {
      return `drift@${step}`;
    }
    if (gc && pick(100) < gcPct) {
      purged.count += doc.garbageCollect(doc.getVersionVector());
    }
  }
  return `ok ${doc.toSortedJSON()}`;
}

describe.skipIf(!process.env.RGA_FUZZ)('Array undo oracle (opt-in)', () => {
  setLogLevel(LogLevel.Fatal);

  it('single', () => {
    const golden = new Golden('ADV_SINGLE_GOLDEN', 'ADV_SINGLE_GOLDEN_WRITE');
    const knobs = ['STEPS', 'UNDO', 'GC'].map(
      (knob) => `${knob}=${process.env[`ADV_ORACLE_${knob}`] ?? ''}`,
    );
    const cfg = `${knobs.join(' ')} noSet=${env('ADV_NOSET', 0)}`;
    const labels: Array<string> = [];
    for (const gc of [false, true]) {
      for (const name of mixes) {
        const counts: Record<string, number> = {};
        const purged = { count: 0 };
        for (let seed = from; seed < from + seeds; seed++) {
          const outcome = runOracleSeed(seed, name === 'nested', gc, purged);
          const kind = outcome.split(/[ @]/)[0];
          counts[kind] = (counts[kind] ?? 0) + 1;
          golden.add(`single ${cfg} gc=${gc} ${name}\t${seed}`, outcome);
        }
        if (gc && env('ADV_ORACLE_GC', 20) > 0) {
          expect(purged.count).toBeGreaterThan(0);
        }
        labels.push(`gc=${gc} ${name} ${JSON.stringify(counts)}`);
      }
    }
    golden.finish(`single ${cfg} | ${labels.join(' | ')}`);
  }, 3600000);

  it('golden', () => {
    const golden = new Golden('ADV_GOLDEN', 'ADV_GOLDEN_WRITE');
    const labels: Array<string> = [];
    for (const name of mixes) {
      const m = mixFromEnv(name === 'nested');
      const counts = { ok: 0, diverged: 0, error: 0 };
      for (let seed = from; seed < from + seeds; seed++) {
        let outcome: string;
        try {
          const states = runMixSeed(seed, false, m);
          const converged = states.every((state) => state === states[0]);
          outcome = `${converged ? 'ok' : 'diverged'} ${states.join('|')}`;
          counts[converged ? 'ok' : 'diverged']++;
        } catch {
          outcome = 'error';
          counts.error++;
        }
        golden.add(`${JSON.stringify(m)}\t${seed}`, outcome);
      }
      labels.push(`${JSON.stringify(m)} ${JSON.stringify(counts)}`);
    }
    golden.finish(`golden | ${labels.join(' | ')}`);
  }, 3600000);
});
