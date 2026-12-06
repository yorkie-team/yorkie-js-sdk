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
 * it replays every script of the given sets and writes one record per
 * script, so a run can be compared with the Go runner's cell by cell
 * (result, checks and xml). Skipped unless SPACE_IN and SPACE_OUT are set.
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
 *
 *   pnpm sdk exec vitest run test/conformance/tree_space_test.ts
 */
import { readdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { describe, it } from 'vitest';
import { checksString, parseScript, runScript, setRunEngine } from './runner';
import { spaceRulesOf } from './flat_rules';
import { setFlatEventTap } from '@yorkie-js/sdk/src/document/operation/flat_tree_edit_operation';
import { flatTreeOf } from '@yorkie-js/sdk/src/document/crdt/flat_events';
import {
  FlatIndexStats,
  setFlatViewCheck,
} from '@yorkie-js/sdk/src/document/crdt/flat_view';

const IN = process.env.SPACE_IN;
const OUT = process.env.SPACE_OUT;
const ENGINE = process.env.SPACE_ENGINE || 'tree';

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
    if (eventsOut) {
      setFlatEventTap((before, after, fine, block) => {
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
      let rec: Record<string, unknown>;
      try {
        const s = parseScript(readFileSync(f, 'utf8'), path.basename(f));
        cur = s.id;
        setRunEngine(
          ENGINE === 'flat'
            ? { flat: true, rules: spaceRulesOf(s.id) }
            : { flat: false },
        );
        const r = runScript(s);
        rec = {
          id: s.id,
          file: path.basename(f),
          engine: ENGINE,
          result: r.result,
          checks: checksString(r.checks),
          xml: r.xml,
          err: r.error ?? '',
        };
      } catch (e) {
        rec = {
          id: '',
          file: path.basename(f),
          engine: ENGINE,
          result: 'error',
          checks: '',
          xml: [],
          err: String(e),
        };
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
