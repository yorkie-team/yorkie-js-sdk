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
 * The JS runner of the tree test space (Go's test/conformance/space_test.go):
 * it replays every script of the given sets and writes one judged record
 * per script, with the fields of Go's SpaceRecord, so a run can be
 * compared with the Go runner's cell by cell (judgments, xml, vis). The
 * judges are in space_judges.ts. Skipped unless SPACE_IN and SPACE_OUT are
 * set.
 *
 *   SPACE_IN=<dir>[,<dir>...]  scripts to run (every *.json, not recursive)
 *   SPACE_OUT=<file.jsonl>     one JSON line per script
 *   SPACE_ENGINE=tree|flat     engine under test: Tree, or FlatTree (v3)
 *   SPACE_CHECK=1              check every incremental FlatTree view and
 *                              event against a full build; the counts go
 *                              to <SPACE_OUT>.check.json
 *   SPACE_SCHEMA=none|zero|zero-marked
 *                              the flat runs' rules: none, or the given
 *                              schema; unset, each script's own (C5: the
 *                              Zero editor's, other a/ and fz/: plain,
 *                              else the space schema), as Go's runner
 *   SPACE_NO_L4=1, SPACE_NO_L5=1
 *                              skip the snapshot (L4) or the events (L5)
 *                              judgment, as Go's runner
 *
 * The record has no mat, clash and moved (the JS FlatTree has no
 * materialize hook), and its internal is the JS runner's digest, whose
 * FlatTree shapes are not written as Go's.
 *
 *   pnpm sdk exec vitest run test/conformance/tree_space_test.ts
 */
import { readdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { describe, it } from 'vitest';
import { createHash } from 'crypto';
import {
  checksString,
  parseScript,
  runScript,
  Script,
  setRunEngine,
} from './runner';
import { spaceRulesOf } from './flat_rules';
import {
  contextSchema,
  eventsJudge,
  hasHistory,
  judgeSchema,
  preservedScript,
  snapContinues,
  usesCellOps,
  xmlShapeOf,
} from './space_judges';
import type { FlatTreeRule } from '@yorkie-js/sdk/src/document/crdt/flat_rules';
import { setFlatEventTap } from '@yorkie-js/sdk/src/document/operation/flat_tree_edit_operation';
import { flatTreeOf } from '@yorkie-js/sdk/src/document/crdt/flat_events';
import {
  FlatIndexStats,
  setFlatViewCheck,
} from '@yorkie-js/sdk/src/document/crdt/flat_view';

const IN = process.env.SPACE_IN;
const OUT = process.env.SPACE_OUT;
const ENGINE = process.env.SPACE_ENGINE || 'tree';

/**
 * `spaceRecord` is a record in the field order and with the empty fields
 * left out as Go's SpaceRecord marshals them.
 */
function spaceRecord(f: {
  id: string;
  file: string;
  result: string;
  checks?: string;
  L0?: boolean;
  shapeOnly?: boolean;
  L1?: boolean;
  L2?: [boolean, string];
  L3?: ReturnType<typeof xmlShapeOf>;
  L3s?: ReturnType<typeof judgeSchema>;
  L4?: [boolean, string];
  L5?: [boolean, string];
  xml?: Array<string>;
  vis?: string;
  internal?: string;
  err?: string;
}): Record<string, unknown> {
  const rec: Record<string, unknown> = {
    id: f.id,
    file: f.file,
    engine: ENGINE,
    result: f.result,
    checks: f.checks ?? '',
    L0: f.L0 ?? false,
  };
  if (f.shapeOnly) rec.shapeOnly = true;
  rec.L1 = f.L1 ?? false;
  rec.L2 = f.L2 ? f.L2[0] : null;
  if (f.L2?.[1]) rec.L2detail = f.L2[1];
  rec.L3 = f.L3 ?? { empty: 0, textAtRoot: 0, mixed: 0 };
  if (f.L3s) rec.L3s = f.L3s;
  if (f.L4) rec.L4 = f.L4[0];
  if (f.L4?.[1]) rec.L4detail = f.L4[1];
  if (f.L5) rec.L5 = f.L5[0];
  if (f.L5?.[1]) rec.L5detail = f.L5[1];
  rec.xml = f.xml ?? null;
  rec.vis = f.vis ?? '';
  rec.internal = f.internal ?? '';
  if (f.err) rec.err = f.err;
  return rec;
}

/**
 * `runSpace` runs one script and judges it, as Go's runSpace. `onMain`
 * brackets the plain run, the one SPACE_EVENTS records.
 */
function runSpace(
  s: Script,
  file: string,
  rules: Array<FlatTreeRule> | undefined,
  onMain: (on: boolean) => void,
): Record<string, unknown> {
  onMain(true);
  const r = runScript(s);
  onMain(false);
  const xml = r.xml;
  const xmlSame = xml.length > 0 && xml.every((x) => x === xml[0]);
  const f: Parameters<typeof spaceRecord>[0] = {
    id: s.id,
    file,
    result: r.result,
    checks: checksString(r.checks),
    L0: xmlSame && r.checks.I4,
    shapeOnly: xmlSame && !r.checks.I1,
    L1: r.checks.I2,
    xml,
    internal: r.digest,
    err: r.error,
  };
  if (xml.length) {
    f.L3 = xmlShapeOf(xml[0]);
    f.L2 = preservedScript(s, xml[0]);
    const sc = contextSchema(s.id);
    if (sc) f.L3s = judgeSchema(sc, xml[0]);
    if (r.result !== 'error' && !hasHistory(s) && !process.env.SPACE_NO_L4) {
      f.L4 = snapContinues(s, xml);
    }
    if (ENGINE === 'flat' && !process.env.SPACE_NO_L5) {
      f.L5 = eventsJudge(s, rules);
    }
  }
  const h = createHash('sha256');
  for (const x of xml) h.update(x + '\n');
  h.update(r.result);
  f.vis = h.digest('hex').slice(0, 16);
  return spaceRecord(f);
}

describe.runIf(IN && OUT)('tree space', () => {
  it('runs the sets', () => {
    if (ENGINE !== 'tree' && ENGINE !== 'flat') {
      throw new Error(`unknown SPACE_ENGINE ${ENGINE}`);
    }
    const check = !!process.env.SPACE_CHECK;
    setFlatViewCheck(check);
    // SPACE_EVENTS=<file>: every event computation as jsonl (script id, the
    // views as trees and the changes), for yorkie to compute its own from
    const eventsOut = process.env.SPACE_EVENTS;
    const events: Array<string> = [];
    let cur = '';
    // only the plain run of a script is recorded, not the judges' reruns
    let main = false;
    if (eventsOut) {
      setFlatEventTap((before, after, fine, block) => {
        if (!main) return;
        events.push(
          JSON.stringify({
            id: cur,
            before: flatTreeOf(before),
            after: flatTreeOf(after),
            fine,
            block,
          }),
        );
      });
    }
    const files: Array<string> = [];
    for (const dir of IN!.split(',')) {
      for (const f of readdirSync(dir)) {
        if (f.endsWith('.json')) files.push(path.join(dir, f));
      }
    }
    files.sort();
    const lines: Array<string> = [];
    for (const f of files) {
      const file = path.basename(f);
      let rec: Record<string, unknown>;
      try {
        const text = readFileSync(f, 'utf8');
        // parseScript does not know the cell ops: read them first
        const raw = JSON.parse(text) as { id?: unknown; steps?: unknown };
        if (usesCellOps(raw.steps)) {
          rec = spaceRecord({
            id: typeof raw.id === 'string' ? raw.id : '',
            file,
            result: 'unsupported',
            err: 'cell ops are not supported',
          });
        } else {
          const s = parseScript(text, file);
          cur = s.id;
          const rules = ENGINE === 'flat' ? spaceRulesOf(s.id) : undefined;
          setRunEngine(
            ENGINE === 'flat' ? { flat: true, rules } : { flat: false },
          );
          rec = runSpace(s, file, rules, (on) => (main = on));
        }
      } catch (e) {
        rec = spaceRecord({ id: '', file, result: 'error', err: String(e) });
      }
      lines.push(JSON.stringify(rec));
    }
    setRunEngine({ flat: false });
    setFlatViewCheck(false);
    setFlatEventTap(undefined);
    if (eventsOut) {
      writeFileSync(eventsOut, events.join('\n') + '\n');
    }
    if (check) {
      writeFileSync(`${OUT}.check.json`, JSON.stringify(FlatIndexStats));
    }
    writeFileSync(OUT!, lines.join('\n') + '\n');
  }, 3_600_000);
});
