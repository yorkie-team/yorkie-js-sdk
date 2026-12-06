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

// A FlatTree next to a Tree on a document of about a million characters in
// 22,700 paragraphs, as yorkie's TestFlatMem: the encoded snapshot, the time
// to load it, the live heap of the loaded document, then with its root read
// and after a local edit, and the median and 95th percentile of a keystroke
// (local and the remote apply) and an Enter. Opt-in: FLAT_PERF=1, with
// --expose-gc for the heap (NODE_OPTIONS=--expose-gc); FLAT_PERF_ONLY=Tree
// or FlatTree runs one kind, which the heap figures need.

import { describe, it, expect } from 'vitest';
import { Document } from '@yorkie-js/sdk/src/document/document';
import { FlatTree, Tree } from '@yorkie-js/sdk/src/yorkie';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { ChangePack } from '@yorkie-js/sdk/src/document/change/change_pack';
import { Checkpoint } from '@yorkie-js/sdk/src/document/change/checkpoint';
import { InitialVersionVector } from '@yorkie-js/sdk/src/document/time/version_vector';
import { plainRules } from '@yorkie-js/sdk/test/conformance/flat_rules';

type Doc = { t: any };

/**
 * `heapNow` returns the live heap after collecting garbage (NaN without
 * --expose-gc).
 */
function heapNow(): number {
  const g = (globalThis as any).gc;
  if (!g) {
    return NaN;
  }
  g();
  g();
  return process.memoryUsage().heapUsed;
}

/**
 * `pcts` is the median and the 95th percentile of the samples in
 * milliseconds, as "p50/p95".
 */
function pcts(ms: Array<number>): string {
  const s = [...ms].sort((a, b) => a - b);
  const at = (p: number) => s[Math.round(p * (s.length - 1))];
  return `${at(0.5).toFixed(2)}/${at(0.95).toFixed(2)}`;
}

const mb = (n: number) => `${(n / 1e6).toFixed(1)}MB`;

describe.skipIf(!process.env.FLAT_PERF)('FlatTree perf', () => {
  it('compares a FlatTree with a Tree of a million characters', () => {
    const text = 'The quick brown fox jumps over the lazy dog.';
    const big = 22_700;
    const root = () => ({
      type: 'root',
      children: Array.from({ length: big }, () => ({
        type: 'p',
        children: [{ type: 'text', value: text }],
      })),
    });
    const at = Math.floor(big / 2) * (text.length + 2) + 1 + 10;
    const kinds: Array<[string, () => any]> = [
      ['Tree', () => new Tree(root() as any)],
      ['FlatTree', () => new FlatTree(root() as any, { rules: plainRules() })],
    ];

    for (const [name, make] of kinds) {
      // one kind per process measures the heap without the other's garbage
      const only = process.env.FLAT_PERF_ONLY;
      if (only && only !== name) {
        continue;
      }
      const a = new Document<Doc>('perf');
      a.update((r) => {
        r.t = make();
      });
      const take = () => {
        const pack = a.createChangePack();
        a.applyChangePack(
          ChangePack.create(
            pack.getDocumentKey(),
            pack.getCheckpoint(),
            false,
            [],
            InitialVersionVector,
          ),
        );
        return pack.getChanges();
      };
      take();
      const bytes = converter.snapshotToBytes(a.getRootObject(), new Map());

      const base = heapNow();
      const t0 = performance.now();
      const b = new Document<Doc>('perf');
      b.applyChangePack(
        ChangePack.create(
          'perf',
          Checkpoint.of(0n, 0),
          false,
          [],
          a.getVersionVector(),
          bytes,
        ),
      );
      const load = performance.now() - t0;
      const loaded = heapNow() - base;
      b.getRoot().t.getSize();
      const read = heapNow() - base;
      b.update((r) => r.t.edit(1, 1, { type: 'text', value: 'y' }));
      b.getRoot().t.getSize();
      const edited = heapNow() - base;

      const keys = 50;
      const enters = 20;
      const local: Array<number> = [];
      const remote: Array<number> = [];
      const enter: Array<number> = [];
      for (let i = 0; i < keys; i++) {
        const t1 = performance.now();
        a.update((r) => r.t.edit(at + i, at + i, { type: 'text', value: 'x' }));
        local.push(performance.now() - t1);
        const changes = take();
        expect(changes.length).toBe(1);
        const t2 = performance.now();
        b.applyChangePack(
          ChangePack.create(
            'perf',
            Checkpoint.of(0n, 0),
            false,
            changes,
            InitialVersionVector,
          ),
        );
        b.getRoot().t.getSize();
        remote.push(performance.now() - t2);
      }
      for (let i = 0; i < enters; i++) {
        const t1 = performance.now();
        a.update((r) =>
          r.t.edit(at + keys + 3 * i, at + keys + 3 * i, undefined, 1),
        );
        enter.push(performance.now() - t1);
      }
      b.applyChangePack(
        ChangePack.create(
          'perf',
          Checkpoint.of(0n, 0),
          false,
          take(),
          InitialVersionVector,
        ),
      );
      expect(b.getRoot().t.toXML()).toBe(
        a.getRoot().t.toXML().replace('<p>The', '<p>yThe'),
      );

      // vitest.config drops console output
      process.stdout.write(
        [
          'PERF',
          name,
          `snapshot ${mb(bytes.length)}`,
          `load ${load.toFixed(0)}ms`,
          `heap loaded ${mb(loaded)}`,
          `+root ${mb(read)}`,
          `+edit ${mb(edited)}`,
          `type ${pcts(local)}`,
          `remote ${pcts(remote)}`,
          `enter ${pcts(enter)}`,
        ].join('\t') + '\n',
      );
    }
  }, 600_000);
});
