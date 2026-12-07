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
 * The bulk snapshot cross check with yorkie (Go's
 * test/conformance/flat_snap_cross_test.go). Skipped unless its variables
 * are set.
 *
 *   SNAP_GO=<file.jsonl>       snapshots Go's TestSpaceSnapExport wrote: each
 *                              is decoded, its view compared with the XML Go
 *                              showed and re-encoded to the same bytes
 *   SNAP_IN=<dir>[,<dir>...]   scripts to replay with the space schema, and
 *   SNAP_OUT=<file.jsonl>      where to write their final snapshots and
 *                              views, for Go's TestSpaceSnapImport
 */
import { readdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { CRDTFlatTree } from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import { parseScript, replay, setRunEngine } from './runner';
import { spaceRules } from './flat_rules';

type SnapRec = { id: string; snap: string; xml: string };

const GO = process.env.SNAP_GO;
const IN = process.env.SNAP_IN;
const OUT = process.env.SNAP_OUT;

const toB64 = (b: Uint8Array) => Buffer.from(b).toString('base64');

describe('flat snapshot cross', () => {
  it.runIf(GO)(
    "reads yorkie's snapshots",
    () => {
      let n = 0;
      const bad: Record<string, Array<string>> = {
        decode: [],
        xml: [],
        bytes: [],
      };
      for (const line of readFileSync(GO!, 'utf8').split('\n')) {
        if (!line) continue;
        const r = JSON.parse(line) as SnapRec;
        n++;
        let tree: CRDTFlatTree;
        let again: string;
        try {
          const { root } = converter.bytesToSnapshot(
            Buffer.from(r.snap, 'base64'),
          );
          again = toB64(converter.snapshotToBytes(root, new Map()));
          tree = root.get('t') as unknown as CRDTFlatTree;
          if (!tree.getRules()) tree.setRules(spaceRules());
        } catch (e) {
          bad.decode.push(`${r.id}: ${e}`);
          continue;
        }
        if (tree.toXML() !== r.xml) {
          bad.xml.push(`${r.id}\n  go ${r.xml}\n  js ${tree.toXML()}`);
        }
        if (again !== r.snap) bad.bytes.push(r.id);
      }
      // The console is muted in the suite's config, so the summary goes to
      // stderr.
      process.stderr.write(
        `Go snapshots read by JS: ${n}, decode ${bad.decode.length}, ` +
          `xml ${bad.xml.length}, bytes ${bad.bytes.length}\n`,
      );
      for (const [k, v] of Object.entries(bad)) {
        for (const m of v.slice(0, 5)) process.stderr.write(`${k} ${m}\n`);
      }
      expect(bad).toEqual({ decode: [], xml: [], bytes: [] });
    },
    3_600_000,
  );

  it.runIf(IN && OUT)(
    'writes snapshots for yorkie',
    () => {
      const files: Array<string> = [];
      for (const dir of IN!.split(',')) {
        for (const f of readdirSync(dir)) {
          if (f.endsWith('.json')) files.push(path.join(dir, f));
        }
      }
      files.sort();
      setRunEngine({ flat: true, rules: spaceRules() });
      const lines: Array<string> = [];
      try {
        for (const f of files) {
          let s;
          try {
            s = parseScript(readFileSync(f, 'utf8'), path.basename(f));
          } catch {
            continue;
          }
          const [rn, err] = replay(s, 'off');
          if (err !== undefined) continue;
          const d = rn.docs[0];
          const tree = d.getRootObject().get('t') as unknown as CRDTFlatTree;
          const rec: SnapRec = {
            id: s.id,
            snap: toB64(
              converter.snapshotToBytes(d.getRootObject(), new Map()),
            ),
            xml: tree.toXML(),
          };
          lines.push(JSON.stringify(rec));
        }
      } finally {
        setRunEngine({ flat: false });
      }
      writeFileSync(OUT!, lines.join('\n') + '\n');
      process.stderr.write(
        `JS snapshots written: ${lines.length}/${files.length}\n`,
      );
    },
    3_600_000,
  );
});
