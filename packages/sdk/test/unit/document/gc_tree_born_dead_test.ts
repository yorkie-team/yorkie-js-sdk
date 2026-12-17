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
import { Document, Tree } from '@yorkie-js/sdk/src/yorkie';
import { CRDTTree } from '@yorkie-js/sdk/src/document/crdt/tree';
import {
  AdvClient,
  AdvServer,
  newAdvClients,
} from '@yorkie-js/sdk/test/helper/adv_sync';

type TestDoc = { t: Tree };

/**
 * `tombstones` maps the ID of every node of the tree to its `removedAt`.
 */
function tombstones(doc: Document<TestDoc>): Record<string, string> {
  const tree = doc.getRootObject().get('t') as unknown as CRDTTree;
  const out: Record<string, string> = {};
  tree.getIndexTree().traverseAll((node) => {
    out[node.id.toTestString()] = node.removedAt?.toTestString() ?? 'live';
  });
  return out;
}

/**
 * `setup` returns a server and `n` replicas holding `<r><p>ab</p><p>cd</p></r>`,
 * each with a row that covers it.
 */
function setup(n: number): [AdvServer, Array<AdvClient<TestDoc>>] {
  const server = new AdvServer();
  const clients = newAdvClients<TestDoc>(n);
  clients[0].doc.update((root) => {
    root.t = new Tree({
      type: 'r',
      children: [
        { type: 'p', children: [{ type: 'text', value: 'ab' }] },
        { type: 'p', children: [{ type: 'text', value: 'cd' }] },
      ],
    });
  });
  for (let i = 0; i < 2; i++) {
    clients.forEach((c) => server.sync(c, true));
  }
  return [server, clients];
}

function edit(
  c: AdvClient<TestDoc>,
  from: number,
  to: number,
  ...contents: Array<Parameters<Tree['edit']>[2]>
): void {
  c.doc.update((root) => {
    if (contents.length) {
      root.t.editBulk(from, to, contents as Parameters<Tree['editBulk']>[2]);
    } else {
      root.t.edit(from, to);
    }
  });
}

/**
 * `settle` syncs until every replica has seen everything, then checks that
 * they agree and that nothing is left to collect.
 */
function settle(server: AdvServer, clients: Array<AdvClient<TestDoc>>): void {
  for (let i = 0; i < 4; i++) {
    clients.forEach((c) => server.sync(c, true));
  }
  const [first] = clients;
  for (const { doc } of clients) {
    assert.equal(doc.toSortedJSON(), first.doc.toSortedJSON());
    assert.deepEqual(tombstones(doc), tombstones(first.doc));
    assert.deepEqual(doc.getDocSize(), first.doc.getDocSize());
    assert.deepEqual(doc.getDocSize().gc, { data: 0, meta: 0 });
    assert.equal(doc.getGarbageLen(), 0);
  }
}

const text = { type: 'text', value: 'x' } as const;
const nested = {
  type: 'b',
  children: [{ type: 'i', children: [{ type: 'text', value: 'x' }] }],
} as const;

describe('Tree content inserted under a removed parent', () => {
  for (const [name, content, next] of [
    ['text', text, 3],
    ['nested', nested, 7],
  ] as const) {
    it(`keeps ${name} until its author has seen the removal`, () => {
      const [server, clients] = setup(2);
      const [a, b] = clients;

      // A types into the first paragraph while B removes it.
      edit(a, 2, 2, content as any);
      server.sync(a, true);
      edit(b, 0, 4);

      // B receives the insert, then reports having seen it. The minimum
      // vector now covers the insert, but not the removal: A has not pulled.
      server.sync(b, true);
      server.sync(b, true);

      // A types next to its first insert. B must still hold that node.
      edit(a, next, next, { type: 'text', value: 'y' } as any);
      server.sync(a, true);
      assert.doesNotThrow(() => server.sync(b, true));

      settle(server, clients);
      assert.equal(a.doc.getRoot().t.toXML(), '<r><p>cd</p></r>');
    });

    it(`stamps ${name} alike whichever of the two arrives first`, () => {
      const [server, clients] = setup(3);
      const [a, b, c] = clients;
      edit(a, 2, 2, content as any);
      edit(b, 0, 4);

      server.sync(a, false);
      server.sync(b, false); // removal, then insert
      server.sync(c, false); // insert, then removal
      server.sync(a, false); // insert, then removal

      const want = tombstones(a.doc);
      assert.deepEqual(tombstones(b.doc), want);
      assert.deepEqual(tombstones(c.doc), want);

      settle(server, clients);
    });
  }

  it('follows the later of two concurrent removals', () => {
    const [server, clients] = setup(3);
    const [a, b, c] = clients;
    edit(a, 2, 2, text as any);
    edit(b, 0, 4);
    // A later ticket for the second removal.
    edit(c, 5, 5, { type: 'text', value: 'z' } as any);
    edit(c, 0, 4);

    server.sync(b, false);
    server.sync(a, false); // insert, first removal
    server.sync(b, false); // first removal, insert
    server.sync(c, false); // second removal, first removal, insert
    server.sync(a, false);
    server.sync(b, false);

    assert.deepEqual(tombstones(b.doc), tombstones(a.doc));
    assert.deepEqual(tombstones(c.doc), tombstones(a.doc));
    settle(server, clients);
  });

  it('lets a concurrent removal of the inserted node itself win', () => {
    const [server, clients] = setup(3);
    const [a, b, c] = clients;
    edit(a, 2, 2, text as any);
    server.sync(a, false);
    server.sync(c, false);
    // B removes the paragraph; C, who saw the insert but not the removal,
    // removes the inserted text with a later ticket.
    edit(b, 0, 4);
    edit(c, 2, 3);

    server.sync(c, false);
    server.sync(b, false); // removal, insert, then C's removal of it
    server.sync(a, false); // insert, C's removal, then the paragraph's
    server.sync(c, false);

    assert.deepEqual(tombstones(b.doc), tombstones(a.doc));
    assert.deepEqual(tombstones(c.doc), tombstones(a.doc));
    settle(server, clients);
  });

  it('leaves the live size alone', () => {
    for (const content of [text, nested]) {
      const [server, clients] = setup(2);
      const [a, b] = clients;
      edit(a, 2, 2, content as any);
      server.sync(a, false);
      edit(b, 0, 4);
      const live = { ...b.doc.getDocSize().live };

      // The insert splits "ab", which is already garbage, and adds content
      // that is garbage from the start: live must not move.
      server.sync(b, false);
      assert.deepEqual(b.doc.getDocSize().live, live);

      server.sync(a, false);
      assert.deepEqual(a.doc.getDocSize(), b.doc.getDocSize());
      settle(server, clients);
      assert.deepEqual(b.doc.getDocSize().live, live);
    }
  });
});
