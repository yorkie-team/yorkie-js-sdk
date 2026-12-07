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

import { describe, it, assert } from 'vitest';
import yorkie, { FlatTree, Tree, SyncMode } from '@yorkie-js/sdk/src/yorkie';
import type { FlatTreeRule } from '@yorkie-js/sdk/src/document/crdt/flat_rules';
import {
  testRPCAddr,
  withTwoClientsAndDocuments,
} from '@yorkie-js/sdk/test/integration/integration_helper';
import { DefaultSnapshotThreshold } from '@yorkie-js/sdk/test/helper/helper';
import { Client } from '@yorkie-js/sdk/src/client/client';
import { Document, DocEventType } from '@yorkie-js/sdk/src/document/document';

type FlatDoc = { f: FlatTree };

/**
 * `paras` is a root of paragraphs holding the given texts.
 */
function paras(...texts: Array<string>): any {
  return {
    type: 'doc',
    children: texts.map((s) => ({
      type: 'p',
      children: s ? [{ type: 'text', value: s }] : [],
    })),
  };
}

/**
 * `syncAll` syncs the clients until every one has seen every change.
 */
async function syncAll(...clients: Array<Client>) {
  for (const c of clients) {
    await c.sync();
  }
  for (const c of clients.slice(0, -1)) {
    await c.sync();
  }
}

/**
 * `assertConverged` checks that the FlatTrees of the documents are equal.
 */
function assertConverged(...docs: Array<Document<FlatDoc>>) {
  const [first, ...rest] = docs;
  for (const d of rest) {
    assert.equal(d.getRoot().f.toXML(), first.getRoot().f.toXML());
    assert.equal(d.getRoot().f.toJSON(), first.getRoot().f.toJSON());
    assert.equal(d.toSortedJSON(), first.toSortedJSON());
  }
}

/**
 * `countRemote` counts the remote changes to the FlatTree of the document.
 */
function countRemote(d: Document<FlatDoc>): { n: number } {
  const counter = { n: 0 };
  d.subscribe('$.f', (e) => {
    if (e.type === 'remote-change') {
      counter.n += e.value.operations.length;
    }
  });
  return counter;
}

/**
 * `withFlat` attaches two clients to a document holding a FlatTree of the
 * given root, synced on both, and passes them with remote event counters.
 */
async function withFlat(
  title: string,
  root: any,
  fn: (
    c1: Client,
    d1: Document<FlatDoc>,
    c2: Client,
    d2: Document<FlatDoc>,
    r1: { n: number },
    r2: { n: number },
  ) => Promise<void>,
  rules?: Array<FlatTreeRule>,
) {
  await withTwoClientsAndDocuments<FlatDoc>(async (c1, d1, c2, d2) => {
    d1.update((r) => {
      r.f = new FlatTree(root, rules ? { rules } : undefined);
    });
    await syncAll(c1, c2);
    assertConverged(d1, d2);
    const r1 = countRemote(d1);
    const r2 = countRemote(d2);
    await fn(c1, d1, c2, d2, r1, r2);
  }, title);
}

describe('FlatTree', () => {
  it('converges typing in the same paragraph', async ({ task }) => {
    await withFlat(task.name, paras('abcd'), async (c1, d1, c2, d2, r1, r2) => {
      d1.update((r) => r.f.edit(2, 2, { type: 'text', value: 'X' }));
      d1.update((r) => r.f.edit(3, 3, { type: 'text', value: 'Y' }));
      d2.update((r) => r.f.edit(2, 2, { type: 'text', value: '1' }));
      d2.update((r) => r.f.edit(4, 4, { type: 'text', value: '2' }));
      await syncAll(c1, c2);
      assertConverged(d1, d2);
      assert.equal(d1.getRoot().f.toXML().length > 0, true);
      assert.include(d1.getRoot().f.toXML(), 'XY');
      assert.isAbove(r1.n, 0);
      assert.isAbove(r2.n, 0);
    });
  });

  it('converges concurrent Enter at the same spot', async ({ task }) => {
    await withFlat(task.name, paras('abcd'), async (c1, d1, c2, d2, r1, r2) => {
      d1.update((r) => r.f.edit(3, 3, undefined, 1));
      d2.update((r) => r.f.edit(3, 3, undefined, 1));
      await syncAll(c1, c2);
      assertConverged(d1, d2);
      // the text is kept whole whatever the paragraphs
      const xml = d1.getRoot().f.toXML();
      assert.equal(xml.replace(/<[^>]*>/g, ''), 'abcd');
      assert.isAbove(r1.n, 0);
      assert.isAbove(r2.n, 0);

      // and both keep typing in what they see
      d1.update((r) => r.f.edit(1, 1, { type: 'text', value: 'p' }));
      d2.update((r) => r.f.edit(1, 1, { type: 'text', value: 'q' }));
      await syncAll(c1, c2);
      assertConverged(d1, d2);
    });
  });

  it('converges a cross-paragraph delete with typing', async ({ task }) => {
    await withFlat(
      task.name,
      paras('ab', 'cd', 'ef'),
      async (c1, d1, c2, d2, r1, r2) => {
        // <doc><p>ab</p><p>cd</p><p>ef</p></doc>: delete "b</p><p>cd</p><p>e"
        d1.update((r) => r.f.edit(2, 10));
        // type into the middle paragraph and the last
        d2.update((r) => r.f.edit(5, 5, { type: 'text', value: 'X' }));
        d2.update((r) => r.f.edit(10, 10, { type: 'text', value: 'Y' }));
        await syncAll(c1, c2);
        assertConverged(d1, d2);
        assert.isAbove(r1.n, 0);
        assert.isAbove(r2.n, 0);
      },
    );
  });

  it('converges style with a split', async ({ task }) => {
    await withFlat(task.name, paras('abcd'), async (c1, d1, c2, d2, r1, r2) => {
      d1.update((r) => r.f.style(0, 1, { bold: 'true' }));
      d2.update((r) => r.f.edit(3, 3, undefined, 1));
      await syncAll(c1, c2);
      assertConverged(d1, d2);
      assert.include(d1.getRoot().f.toXML(), 'bold="true"');
      assert.isAbove(r1.n, 0);
      assert.isAbove(r2.n, 0);
    });
  });

  it('converges a merge with an edit', async ({ task }) => {
    await withFlat(
      task.name,
      paras('ab', 'cd'),
      async (c1, d1, c2, d2, r1, r2) => {
        // merge the paragraphs: delete the boundary between them
        d1.update((r) => r.f.edit(3, 5));
        // and edit both of them: X before a, then c (now at 6) to Y
        d2.update((r) => r.f.edit(1, 1, { type: 'text', value: 'X' }));
        d2.update((r) => r.f.edit(6, 7, { type: 'text', value: 'Y' }));
        await syncAll(c1, c2);
        assertConverged(d1, d2);
        assert.equal(d1.getRoot().f.toXML(), '<doc><p>XabYd</p></doc>');
        assert.isAbove(r1.n, 0);
        assert.isAbove(r2.n, 0);
      },
    );
  });

  it('converges undo and redo across sync', async ({ task }) => {
    await withFlat(
      task.name,
      paras('abc', 'def'),
      async (c1, d1, c2, d2, r1, r2) => {
        d1.update((r) => r.f.edit(2, 2, undefined, 1), 'enter');
        d1.update((r) => r.f.style(0, 1, { k: 'v' }), 'style');
        d1.update((r) => r.f.edit(8, 10), 'remove');
        await syncAll(c1, c2);
        const after = d1.getRoot().f.toXML();
        d2.update((r) => r.f.edit(1, 1, { type: 'text', value: 'Z' }));

        d1.history.undo();
        d1.history.undo();
        d1.history.undo();
        await syncAll(c1, c2);
        assertConverged(d1, d2);
        assert.equal(
          d1.getRoot().f.toXML(),
          '<doc><p>Zabc</p><p>def</p></doc>',
        );

        d1.history.redo();
        d1.history.redo();
        d1.history.redo();
        await syncAll(c1, c2);
        assertConverged(d1, d2);
        assert.equal(after, '<doc><p k="v">a</p><p>bc</p><p>f</p></doc>');
        assert.equal(
          d1.getRoot().f.toXML(),
          '<doc><p k="v">Za</p><p>bc</p><p>f</p></doc>',
        );
        assert.isAbove(r1.n, 0);
        assert.isAbove(r2.n, 0);
      },
    );
  });

  it('lives beside a Tree in one document', async ({ task }) => {
    type Both = { t: Tree; f: FlatTree };
    await withTwoClientsAndDocuments<Both>(async (c1, d1, c2, d2) => {
      d1.update((r) => {
        r.t = new Tree(paras('ab', 'cd'));
        r.f = new FlatTree(paras('ab', 'cd'));
      });
      await syncAll(c1, c2);
      d1.update((r) => {
        r.t.edit(1, 1, { type: 'text', value: 'X' });
        r.f.edit(1, 1, { type: 'text', value: 'X' });
      });
      d2.update((r) => {
        r.t.edit(5, 5, { type: 'text', value: 'Y' });
        r.f.edit(5, 5, { type: 'text', value: 'Y' });
        r.t.style(0, 1, { a: 'b' });
        r.f.style(0, 1, { a: 'b' });
      });
      await syncAll(c1, c2);
      assert.equal(d1.toSortedJSON(), d2.toSortedJSON());
      assert.equal(d1.getRoot().t.toXML(), d2.getRoot().t.toXML());
      assert.equal(d1.getRoot().f.toXML(), d2.getRoot().f.toXML());
      // the same edits read the same in both kinds of tree
      assert.equal(d1.getRoot().t.toXML(), d1.getRoot().f.toXML());
      assert.equal(
        d1.getRoot().f.toXML(),
        '<doc><p a="b">Xab</p><p>Ycd</p></doc>',
      );
    }, task.name);
  });

  it('carries its rules to the other client', async ({ task }) => {
    const rules: Array<FlatTreeRule> = [
      { nodeType: 'ul', content: 'li+', marks: '', group: '' },
      { nodeType: 'li', content: '(p | ul)+', marks: '', group: '' },
    ];
    // a paragraph in a list without an item: the rules wrap it in one
    const root = {
      type: 'root',
      children: [
        {
          type: 'ul',
          children: [{ type: 'p', children: [{ type: 'text', value: 'x' }] }],
        },
        { type: 'p', children: [{ type: 'text', value: 'y' }] },
      ],
    };
    await withFlat(
      task.name,
      root,
      async (c1, d1, c2, d2) => {
        const want = '<root><ul><li><p>x</p></li></ul><p>y</p></root>';
        assert.equal(d1.getRoot().f.toXML(), want);
        assert.equal(d2.getRoot().f.toXML(), want);
        assert.deepEqual(d2.getRoot().f.getRules(), d1.getRoot().f.getRules());
        assert.deepEqual(d2.getRoot().f.getRules(), rules);

        // edits in the wrapped view stay equal
        d1.update((r) => r.f.edit(4, 4, { type: 'text', value: 'A' }));
        d2.update((r) => r.f.edit(4, 4, undefined, 1));
        await syncAll(c1, c2);
        assertConverged(d1, d2);
      },
      rules,
    );
  });

  it('serves a snapshot to a new client that keeps editing', async ({
    task,
  }) => {
    await withFlat(task.name, paras(''), async (c1, d1, c2, d2) => {
      // more changes than the snapshot threshold
      for (let i = 0; i < DefaultSnapshotThreshold + 10; i++) {
        d1.update((r) => {
          if (i % 50 === 49) {
            r.f.edit(r.f.getSize() - 1, r.f.getSize() - 1, undefined, 1);
          } else {
            const at = r.f.getSize() - 1;
            r.f.edit(at, at, { type: 'text', value: `${i % 10}` });
          }
        });
      }
      d1.update((r) => r.f.style(0, 1, { k: 'v' }));
      d1.update((r) => r.f.edit(3, 8));
      await syncAll(c1, c2);
      assertConverged(d1, d2);

      // a new client attaches and gets the document as a snapshot
      const c3 = new yorkie.Client({ rpcAddr: testRPCAddr });
      await c3.activate();
      const d3 = new yorkie.Document<FlatDoc>(d1.getKey());
      let snapshots = 0;
      d3.subscribe((e) => {
        if (e.type === DocEventType.Snapshot) snapshots++;
      });
      await c3.attach(d3, { syncMode: SyncMode.Manual });
      assert.equal(snapshots, 1);
      assertConverged(d1, d3);

      // all three edit at once and converge
      d1.update((r) => r.f.edit(1, 1, { type: 'text', value: 'A' }));
      d2.update((r) => r.f.edit(2, 2, undefined, 1));
      d3.update((r) => r.f.edit(1, 3, { type: 'text', value: 'C' }));
      d3.update((r) => r.f.style(0, 1, { k: 'w' }));
      await syncAll(c1, c2, c3);
      assertConverged(d1, d2, d3);

      await c3.detach(d3);
      await c3.deactivate();
    });
  });

  it('collects garbage on both clients', async ({ task }) => {
    await withFlat(task.name, paras('abcd', 'efgh'), async (c1, d1, c2, d2) => {
      d1.update((r) => r.f.edit(2, 4));
      d1.update((r) => r.f.edit(3, 6));
      assert.isAbove(d1.getGarbageLen(), 0);
      await syncAll(c1, c2);
      assert.isAbove(d2.getGarbageLen(), 0);
      assertConverged(d1, d2);

      // after every client knows the removals, the min version vector
      // lets both collect them
      await syncAll(c1, c2);
      await syncAll(c1, c2);
      assert.equal(d1.getGarbageLen(), 0);
      assert.equal(d2.getGarbageLen(), 0);
      assertConverged(d1, d2);
      assert.deepEqual(d1.getDocSize(), d2.getDocSize());

      // and both keep editing
      d1.update((r) => r.f.edit(1, 1, { type: 'text', value: 'X' }));
      d2.update((r) => r.f.edit(2, 2, undefined, 1));
      await syncAll(c1, c2);
      assertConverged(d1, d2);
      assert.deepEqual(d1.getDocSize(), d2.getDocSize());
    });
  });

  it('restores a revision as a FlatTree with its rules', async ({ task }) => {
    const rules: Array<FlatTreeRule> = [
      { nodeType: 'ul', content: 'li+', marks: '', group: '' },
      { nodeType: 'li', content: '(p | ul)+', marks: '', group: '' },
    ];
    const root = {
      type: 'root',
      children: [
        {
          type: 'ul',
          children: [{ type: 'p', children: [{ type: 'text', value: 'x' }] }],
        },
        {
          type: 'p',
          attributes: { k: 'v' },
          children: [{ type: 'text', value: 'y' }],
        },
      ],
    };
    await withFlat(
      task.name,
      root,
      async (c1, d1, c2, d2) => {
        const xml = d1.getRoot().f.toXML();
        const rev = await c1.createRevision(d1, 'v1', 'flat');
        const got = await c1.getRevision(d1, rev.id);
        assert.include(got.snapshot ?? '', 'FlatTree(');

        d1.update((r) => r.f.edit(0, r.f.getSize()));
        await syncAll(c1, c2);
        assert.notEqual(d2.getRoot().f.toXML(), xml);

        await c1.restoreRevision(d1, rev.id);
        await syncAll(c1, c2);
        for (const d of [d1, d2]) {
          assert.instanceOf(d.getRoot().f, FlatTree);
          assert.equal(d.getRoot().f.toXML(), xml);
          assert.deepEqual(d.getRoot().f.getRules(), rules);
        }
        assertConverged(d1, d2);

        // the restored tree takes edits as before
        d1.update((r) => r.f.edit(4, 4, { type: 'text', value: 'A' }));
        d2.update((r) => r.f.edit(4, 4, undefined, 1));
        await syncAll(c1, c2);
        assertConverged(d1, d2);
      },
      rules,
    );
  });
});
