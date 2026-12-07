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
import * as fs from 'fs';
import * as path from 'path';
import { fromBinary, toBinary } from '@bufbuild/protobuf';
import { Document } from '@yorkie-js/sdk/src/document/document';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { ChangePackSchema } from '@yorkie-js/sdk/src/api/yorkie/v1/resources_pb';
import { ChangePack } from '@yorkie-js/sdk/src/document/change/change_pack';
import { Checkpoint } from '@yorkie-js/sdk/src/document/change/checkpoint';
import { InitialVersionVector } from '@yorkie-js/sdk/src/document/time/version_vector';
import { CRDTRoot } from '@yorkie-js/sdk/src/document/crdt/root';
import { CRDTFlatTree } from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import { FlatTree } from '@yorkie-js/sdk/src/yorkie';
import type { FlatTreeRule } from '@yorkie-js/sdk/src/document/crdt/flat_rules';
import { maxVectorOf } from '@yorkie-js/sdk/test/helper/helper';
import { SetOperation } from '@yorkie-js/sdk/src/document/operation/set_operation';

// The fixtures are written by a yorkie program (at the commit this port
// follows) that runs the scenarios below on Go replicas, sends every pack
// through the wire to the other replicas and to an observer, and records
// the packs, the states of the replicas and of the observer (before and
// after it collects garbage), and their snapshots.

type Size = { Data: number; Meta: number };
type GoState = {
  xml: string;
  json: string;
  dataSize: Size;
  docSize: { Live: Size; GC: Size };
  snapshot: string;
  readDocSize: { Live: Size; GC: Size };
  features: Record<string, number>;
};
type GoFixture = {
  name: string;
  packs: Array<{ from: string; pack: string }>;
  replicas: Record<string, GoState>;
  observer: GoState;
  observerGC: GoState;
  collected: number;
};

const fixtures = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'testdata/flat_tree_go.json'), 'utf8'),
) as Array<GoFixture>;

const b64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
const toB64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const docSizeOf = (s: { Live: Size; GC: Size }) => ({
  live: { data: s.Live.Data, meta: s.Live.Meta },
  gc: { data: s.GC.Data, meta: s.GC.Meta },
});

type Doc = { t: FlatTree };

/**
 * `normalized` re-encodes a pack so that packs equal in meaning are equal
 * in bytes. It drops the moved-at time of the elements set operations
 * carry: the JS SDK sets an element before it copies it into the operation
 * and yorkie copies it first, so the JS copy carries the time the element
 * was set at (for every element type, not only FlatTree). And it sorts the
 * version vectors, maps that yorkie writes in no fixed order.
 */
function normalized(b64Pack: string): string {
  const pack = converter.fromChangePack(
    fromBinary(ChangePackSchema, b64(b64Pack)),
  );
  for (const c of pack.getChanges()) {
    for (const op of c.getOperations()) {
      if (op instanceof SetOperation) {
        (op.getValue() as unknown as { movedAt?: unknown }).movedAt = undefined;
      }
    }
  }
  const pb = converter.toChangePack(pack);
  const sortVector = (v?: { vector: Record<string, bigint> }) => {
    if (v) {
      v.vector = Object.fromEntries(
        Object.entries(v.vector).sort(([a], [b]) => (a < b ? -1 : 1)),
      );
    }
  };
  sortVector(pb.versionVector);
  for (const c of pb.changes) {
    sortVector(c.id?.versionVector);
  }
  return toB64(toBinary(ChangePackSchema, pb));
}

/**
 * `Run` runs a scenario on JS replicas as the yorkie program runs it.
 */
class Run {
  public docs = new Map<string, Document<Doc>>();
  public order: Array<string> = [];
  public obs = new Document<Doc>('fx');
  public packs: Array<{ from: string; pack: string }> = [];

  constructor(...names: Array<string>) {
    names.forEach((n, i) => {
      const d = new Document<Doc>('fx');
      d.setActor(`00000000000000000000000${i + 1}`);
      this.docs.set(n, d);
      this.order.push(n);
    });
    this.obs.setActor('000000000000000000000009');
  }

  public up(name: string, f: (t: FlatTree) => void, message?: string) {
    this.docs.get(name)!.update((r) => f(r.t), message);
  }

  public send(from: string) {
    const d = this.docs.get(from)!;
    const pack = d.createChangePack();
    const bytes = toBinary(ChangePackSchema, converter.toChangePack(pack));
    this.packs.push({ from, pack: toB64(bytes) });
    const apply = (to: Document<Doc>) =>
      to.applyChangePack(
        ChangePack.create(
          pack.getDocumentKey(),
          Checkpoint.of(0n, 0),
          false,
          converter
            .fromChangePack(fromBinary(ChangePackSchema, bytes))
            .getChanges(),
          InitialVersionVector,
        ),
      );
    for (const n of this.order) {
      if (n !== from) apply(this.docs.get(n)!);
    }
    apply(this.obs);
    d.applyChangePack(
      ChangePack.create(
        pack.getDocumentKey(),
        pack.getCheckpoint(),
        false,
        [],
        InitialVersionVector,
      ),
    );
  }
}

/**
 * `stateOf` is what the yorkie program records of a document.
 */
function stateOf(d: Document<Doc>) {
  const tree = d.getRootObject().get('t') as unknown as CRDTFlatTree;
  return {
    xml: tree.toXML(),
    json: d.getRoot().t.toJSON(),
    dataSize: tree.getDataSize(),
    docSize: d.getDocSize(),
    snapshot: toB64(converter.snapshotToBytes(d.getRootObject(), new Map())),
  };
}

const text = (value: string): any => ({ type: 'text', value });

const scenarios: Record<string, () => Run> = {
  paras: () => {
    const r = new Run('d1', 'd2');
    r.docs.get('d1')!.update((root) => {
      root.t = new FlatTree({
        type: 'root',
        children: [
          { type: 'p', children: [text('abc')] },
          { type: 'p', children: [text('def')] },
        ],
      });
    });
    r.send('d1');
    r.up('d1', (t) => {
      t.edit(2, 2, text('x'));
      t.edit(4, 4, undefined, 1);
    });
    r.up('d1', (t) => t.style(0, 1, { k: 'v' }));
    r.up('d2', (t) => t.style(5, 6, { q: 'one' }));
    r.send('d1');
    r.send('d2');
    r.up('d1', (t) => t.edit(1, 3), 'remove');
    r.up('d2', (t) => t.edit(10, 10, text('yz')));
    r.send('d2');
    r.send('d1');
    r.docs.get('d1')!.history.undo();
    r.send('d1');
    r.docs.get('d1')!.history.redo();
    r.up('d1', (t) => t.removeStyle(0, 1, ['k']));
    r.send('d1');
    return r;
  },
  deepen: () => {
    const r = new Run('d1', 'd2');
    const rules: Array<FlatTreeRule> = [
      { nodeType: 'ul', content: 'li+', marks: '', group: '' },
      { nodeType: 'li', content: '(p | ul)+', marks: '', group: '' },
      { nodeType: 'img', content: '', marks: '', group: '' },
    ];
    const p = () => ({
      type: 'p',
      children: [
        text('y'),
        ...[0, 1, 2].map(() => ({ type: 'img', children: [] })),
      ],
    });
    r.docs.get('d1')!.update((root) => {
      root.t = new FlatTree(
        {
          type: 'root',
          children: [{ type: 'ul', children: [p(), p()] }],
        } as any,
        { rules },
      );
    });
    r.send('d1');
    r.up('d1', (t) => t.style(1, 2, { k: 'v' }));
    r.up('d2', (t) => t.edit(3, 3, text('z')));
    r.send('d1');
    r.send('d2');
    r.up('d2', (t) => t.edit(3, 3, undefined, 2));
    r.send('d2');
    return r;
  },
  grid: () => {
    const r = new Run('d1', 'd2');
    const rules: Array<FlatTreeRule> = [
      { nodeType: 'doc', content: 'block+', marks: '', group: '' },
      { nodeType: 'block', content: '(inline | row)*', marks: '', group: '' },
      { nodeType: 'inline', content: 'text*', marks: '', group: '' },
      {
        nodeType: 'row',
        content: 'cell+',
        marks: '',
        group: '',
        tableRole: 'row',
      },
      {
        nodeType: 'cell',
        content: 'block+',
        marks: '',
        group: '',
        tableRole: 'cell',
      },
    ];
    const cell = (v: string) => ({
      type: 'cell',
      children: [
        { type: 'block', children: [{ type: 'inline', children: [text(v)] }] },
      ],
    });
    const row = (...cells: Array<any>) => ({ type: 'row', children: cells });
    r.docs.get('d1')!.update((root) => {
      root.t = new FlatTree(
        {
          type: 'doc',
          children: [
            {
              type: 'block',
              attributes: { type: 'table' },
              children: [row(cell('a'), cell('b')), row(cell('c'))],
            },
          ],
        } as any,
        { rules },
      );
    });
    r.send('d1');
    const blank = () =>
      ({ type: 'cell', children: [{ type: 'block', children: [] }] }) as any;
    r.up('d1', (t) => {
      t.editByPath([0, 0, 0], [0, 0, 0], blank());
      t.editByPath([0, 1, 0], [0, 1, 0], blank());
    });
    r.up('d2', (t) => t.editByPath([0, 2], [0, 2], row(cell('d'), cell('e'))));
    r.send('d1');
    r.send('d2');
    return r;
  },
  scoped: () => {
    const r = new Run('d1', 'd2');
    const rules: Array<FlatTreeRule> = [
      { nodeType: 'root', content: '(p | table)*', marks: '', group: '' },
      { nodeType: 'p', content: 'text*', marks: '', group: '' },
      {
        nodeType: 'table',
        content: 'tr+',
        marks: '',
        group: '',
        tableRole: 'table',
      },
      {
        nodeType: 'tr',
        content: 'td+',
        marks: '',
        group: '',
        tableRole: 'row',
      },
      {
        nodeType: 'td',
        content: 'p+',
        marks: '',
        group: '',
        tableRole: 'cell',
        scoped: true,
      },
    ];
    const td = (v: string) => ({
      type: 'td',
      children: [{ type: 'p', children: [text(v)] }],
    });
    const tr = (a: string, b: string) => ({
      type: 'tr',
      children: [td(a), td(b)],
    });
    r.docs.get('d1')!.update((root) => {
      root.t = new FlatTree(
        {
          type: 'root',
          children: [
            { type: 'p', children: [text('t')] },
            { type: 'table', children: [tr('a', 'b'), tr('c', 'd')] },
          ],
        } as any,
        { rules },
      );
    });
    r.send('d1');
    r.up('d1', (t) =>
      t.editByPath([1, 0, 0, 0, 1], [1, 0, 0, 0, 1], text('1')),
    );
    r.up('d2', (t) => t.editByPath([1, 1], [1, 2]));
    r.up('d2', (t) => t.editByPath([1, 0, 1, 0, 0], [1, 0, 1, 0, 1]));
    r.send('d1');
    r.send('d2');
    r.up('d1', (t) => t.styleByPath([1, 0, 0], [1, 0, 1], { w: 'two' }));
    r.send('d1');
    return r;
  },
  splitAttrs: () => {
    const r = new Run('d1', 'd2');
    r.docs.get('d1')!.update((root) => {
      root.t = new FlatTree({
        type: 'root',
        children: [
          {
            type: 'p',
            attributes: { id: 'a', align: 'left', k: 'v' },
            children: [text('abcd')],
          },
        ],
      });
    });
    r.send('d1');
    r.up('d1', (t) => t.style(0, 1, { align: 'center' }));
    r.up('d2', (t) => t.edit(3, 3, undefined, 1, { id: 'b', align: 'left' }));
    r.send('d1');
    r.send('d2');
    r.up('d2', (t) => t.splitByPath([1, 1], { id: 'c' }));
    r.send('d2');
    r.docs.get('d2')!.history.undo();
    r.send('d2');
    r.docs.get('d2')!.history.redo();
    r.send('d2');
    return r;
  },
};

describe('FlatTree encoding across SDKs', () => {
  it('has a fixture for every scenario', () => {
    expect(fixtures.map((f) => f.name).sort()).toEqual(
      Object.keys(scenarios).sort(),
    );
  });

  for (const fx of fixtures) {
    describe(fx.name, () => {
      const states: Array<[string, GoState]> = [
        ...Object.entries(fx.replicas),
        ['observer', fx.observer],
        ['observerGC', fx.observerGC],
      ];

      it("reads yorkie's snapshots and writes the same bytes", () => {
        for (const [who, st] of states) {
          const bytes = b64(st.snapshot);
          const { root } = converter.bytesToSnapshot(bytes);
          const tree = root.get('t') as unknown as CRDTFlatTree;
          expect(tree.toXML(), who).toBe(st.xml);
          expect(tree.toJSON(), who).toBe(st.json);
          expect(tree.getDataSize(), who).toEqual({
            data: st.dataSize.Data,
            meta: st.dataSize.Meta,
          });
          expect(new CRDTRoot(root).getDocSize(), who).toEqual(
            docSizeOf(st.readDocSize),
          );
          expect(toB64(converter.snapshotToBytes(root, new Map())), who).toBe(
            st.snapshot,
          );
        }
      });

      it("reads yorkie's change packs and writes the same bytes", () => {
        for (const p of fx.packs) {
          const pb = fromBinary(ChangePackSchema, b64(p.pack));
          const pack = converter.fromChangePack(pb);
          expect(
            toB64(toBinary(ChangePackSchema, converter.toChangePack(pack))),
          ).toBe(p.pack);
        }
      });

      it("applies yorkie's packs as yorkie's observer did", () => {
        const obs = new Document<Doc>('fx');
        obs.setActor('000000000000000000000009');
        for (const p of fx.packs) {
          const pack = converter.fromChangePack(
            fromBinary(ChangePackSchema, b64(p.pack)),
          );
          obs.applyChangePack(
            ChangePack.create(
              pack.getDocumentKey(),
              Checkpoint.of(0n, 0),
              false,
              pack.getChanges(),
              InitialVersionVector,
            ),
          );
        }
        const st = stateOf(obs);
        expect(st.xml).toBe(fx.observer.xml);
        expect(st.json).toBe(fx.observer.json);
        expect(st.docSize).toEqual(docSizeOf(fx.observer.docSize));
        expect(st.snapshot).toBe(fx.observer.snapshot);

        const actors = [
          ...Object.keys(fx.replicas).map(
            (_, i) => `00000000000000000000000${i + 1}`,
          ),
          '000000000000000000000009',
        ];
        expect(obs.garbageCollect(maxVectorOf(actors))).toBe(fx.collected);
        const gc = stateOf(obs);
        expect(gc.xml).toBe(fx.observerGC.xml);
        expect(gc.docSize).toEqual(docSizeOf(fx.observerGC.docSize));
        expect(gc.snapshot).toBe(fx.observerGC.snapshot);
      });

      it('makes the same packs and states when JS runs the scenario', () => {
        const run = scenarios[fx.name]();
        expect(run.packs.map((p) => p.from)).toEqual(
          fx.packs.map((p) => p.from),
        );
        run.packs.forEach((p, i) => {
          expect(normalized(p.pack), `pack ${i}`).toBe(
            normalized(fx.packs[i].pack),
          );
        });
        for (const [name, want] of Object.entries(fx.replicas)) {
          const got = stateOf(run.docs.get(name)!);
          expect(got.xml, name).toBe(want.xml);
          expect(got.docSize, name).toEqual(docSizeOf(want.docSize));
          expect(got.snapshot, name).toBe(want.snapshot);
        }
      });
    });
  }
});

// FIX_OUT=<file>: write the same fixtures from the JS runs, for yorkie to
// read back.
describe.runIf(process.env.FIX_OUT)('FlatTree fixtures for yorkie', () => {
  it('writes them', () => {
    const out = Object.entries(scenarios).map(([name, scenario]) => {
      const run = scenario();
      const goState = (d: Document<Doc>) => {
        const st = stateOf(d);
        const size = (s: { data: number; meta: number }) => ({
          Data: s.data,
          Meta: s.meta,
        });
        return {
          xml: st.xml,
          json: st.json,
          dataSize: size(st.dataSize),
          docSize: { Live: size(st.docSize.live), GC: size(st.docSize.gc) },
          snapshot: st.snapshot,
        };
      };
      const replicas: Record<string, unknown> = {};
      for (const n of run.order) replicas[n] = goState(run.docs.get(n)!);
      const observer = goState(run.obs);
      const actors = [
        ...run.order.map((_, i) => `00000000000000000000000${i + 1}`),
        '000000000000000000000009',
      ];
      const collected = run.obs.garbageCollect(maxVectorOf(actors));
      return {
        name,
        packs: run.packs,
        replicas,
        observer,
        observerGC: goState(run.obs),
        collected,
      };
    });
    fs.writeFileSync(process.env.FIX_OUT!, JSON.stringify(out, null, 1));
  });
});
