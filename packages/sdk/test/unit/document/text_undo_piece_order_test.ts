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

// Which side of its neighbours a purged piece of text comes back on. A port
// of Go's pkg/document/text_undo_piece_order_test.go.

import { describe, it, assert } from 'vitest';
import { Text } from '@yorkie-js/sdk/src/yorkie';
import {
  AdvClient,
  AdvServer,
  newAdvClients,
} from '@yorkie-js/sdk/test/helper/adv_sync';
import { maxVectorOf } from '@yorkie-js/sdk/test/helper/helper';

type Root = { t: Text };

const textOf = (c: AdvClient<Root>) => c.doc.getRoot().t.toString();

const edit = (c: AdvClient<Root>, from: number, to: number, s: string) =>
  c.doc.update((root) => root.t.edit(from, to, s));

/**
 * `syncAll` syncs every client `rounds` times. Nothing is collected unless a
 * test calls `collect`, so it decides which replica purged what.
 */
function syncAll(
  server: AdvServer,
  clients: Array<AdvClient<Root>>,
  rounds = 2,
): void {
  for (let i = 0; i < rounds; i++) {
    for (const c of clients) {
      server.sync(c, false);
    }
  }
}

const collect = (c: AdvClient<Root>, clients: Array<AdvClient<Root>>) =>
  c.doc.garbageCollect(maxVectorOf(clients.map(({ id }) => id)));

/**
 * `textPair` returns two replicas that hold `text` and no history.
 */
function textPair(text: string): [AdvServer, AdvClient<Root>, AdvClient<Root>] {
  const server = new AdvServer();
  const [a, b] = newAdvClients<Root>(2);
  a.doc.update((root) => {
    root.t = new Text();
    root.t.edit(0, 0, text);
  });
  syncAll(server, [a, b]);
  a.doc.clearHistory();
  return [server, a, b];
}

describe('Text undo order of a recreated piece', () => {
  // Pieces of one insertion never swap. "x" and "d" are one insertion with "c"
  // typed in front of it. A replica that purged "d" puts it back after "x",
  // although the piece restored just before it, "b", sits in front of "c".
  it('keeps the pieces of one insertion in order', () => {
    const [server, a, b] = textPair('ab');
    const both = [a, b];
    edit(a, 2, 2, 'xd');
    edit(a, 2, 2, 'c');
    syncAll(server, both);
    assert.equal(textOf(b), 'abcxd');

    edit(a, 2, 4, ''); // "cx"
    syncAll(server, both);
    edit(b, 1, 3, ''); // "bd"
    syncAll(server, both);
    a.doc.history.undo();
    syncAll(server, both);
    assert.equal(textOf(a), 'acx');

    assert.equal(collect(a, both), 2);
    b.doc.history.undo();
    syncAll(server, both);
    assert.deepEqual(both.map(textOf), ['abcxd', 'abcxd']);
  });

  // "X" was typed right before or right after "b", and is removed when "b"
  // comes back. A replica that purged "b" but still holds "X" cannot tell the
  // two apart from its own nodes, so the undo has to name "X" when "X" comes
  // first. It shows once "X" comes back too.
  for (const { name, at, from, want } of [
    { name: 'before', at: 1, from: 2, want: 'aXbc' },
    { name: 'after', at: 2, from: 1, want: 'abXc' },
  ]) {
    it(`keeps its side of a removed neighbour ${name} it`, () => {
      const [server, a, b] = textPair('abc');
      const both = [a, b];
      edit(a, at, at, 'X');
      syncAll(server, both);
      edit(b, from, from + 1, ''); // "b"
      syncAll(server, both);
      assert.equal(textOf(a), 'aXc');
      assert.equal(collect(a, both), 1);

      edit(a, 1, 2, ''); // "X"
      syncAll(server, both, 1);
      b.doc.history.undo();
      syncAll(server, both);
      assert.deepEqual(both.map(textOf), ['abc', 'abc']);

      a.doc.history.undo();
      syncAll(server, both);
      assert.deepEqual(both.map(textOf), [want, want]);
    });
  }

  // The vector of a client attached with `disableGC` names only that client, so
  // it says nothing about which nodes of others the undo had seen. "P" comes
  // back in front of "N", which was typed after it, and not behind it as if "N"
  // were concurrent with the undo.
  it('keeps its side of a live neighbour under disableGC', () => {
    const [server, a, b] = textPair('L');
    const both = [a, b];
    server.detach(a);
    a.noRow = true;
    a.doc.setDisableGC(true);
    edit(a, 1, 1, 'P');
    syncAll(server, both);
    edit(b, 2, 2, 'N');
    syncAll(server, both);
    assert.equal(textOf(a), 'LPN');

    edit(a, 1, 2, ''); // "P"
    syncAll(server, both);
    assert.equal(collect(b, both), 1);

    a.doc.history.undo();
    syncAll(server, both);
    assert.deepEqual(both.map(textOf), ['LPN', 'LPN']);
  });

  // A node that is not older than the undo by the clock cannot have been seen
  // by it, whatever the vector says. "N" was typed after "L" while the undo was
  // under way, and goes in front of "P" where "P" is still held, so it does
  // where "P" was purged.
  it('goes behind a later insert under disableGC', () => {
    const [server, a, b] = textPair('L');
    server.detach(a);
    a.noRow = true;
    a.doc.setDisableGC(true);
    edit(a, 1, 1, 'P');
    edit(a, 1, 2, ''); // "P"
    syncAll(server, [a, b]);
    assert.equal(collect(b, [a, b]), 1);

    a.doc.history.undo();
    for (let i = 0; i < 5; i++) {
      edit(b, 0, 0, 'x'); // moves b's clock past the undo
    }
    edit(b, 6, 6, 'N');
    syncAll(server, [b, a]);
    assert.deepEqual([a, b].map(textOf), ['xxxxxLNP', 'xxxxxLNP']);
  });

  // A peer that purged an insertion of many pieces recreates them one by one.
  // Each one used to walk the same dead nodes behind the run, so applying the
  // undo cost pieces x dead nodes. The cost is measured against the same undo
  // without dead nodes, so the speed of the machine cancels out.
  for (const { name, tail } of [
    { name: 'a whole insertion', tail: '' },
    { name: 'an insertion whose end survives', tail: 'z' },
  ]) {
    it(`does not walk dead nodes once per piece of ${name}`, () => {
      const pieces = 500;
      const run = (dead: number) => {
        const [server, issuer, peer] = textPair('ab');
        const both = [issuer, peer];
        issuer.doc.update((root) => {
          root.t.edit(1, 1, 'x'.repeat(pieces) + tail);
          for (let i = 0; i < pieces; i++) {
            root.t.setStyle(1 + i, 2 + i, { k: String(i) });
          }
        });
        issuer.doc.update((root) => {
          for (let i = 0; i < dead; i++) {
            root.t.edit(1 + pieces, 1 + pieces, 'y');
          }
        });
        edit(issuer, 1, 1 + pieces, '');
        syncAll(server, both);
        assert.equal(collect(peer, both), pieces);
        if (dead) {
          edit(peer, 1, 1 + dead, '');
          syncAll(server, [peer, issuer], 1);
        }
        issuer.doc.history.undo();
        server.sync(issuer, false);

        const start = performance.now();
        server.sync(peer, false);
        const elapsed = performance.now() - start;
        assert.equal(textOf(peer), textOf(issuer));
        assert.equal(textOf(peer).length, pieces + 2 + tail.length);
        return elapsed;
      };
      const best = (dead: number) => Math.min(run(dead), run(dead), run(dead));

      run(0); // warm up
      const control = best(0);
      const withDead = best(4000);
      assert.isBelow(withDead, 10 * control);
      // Mostly setup, which a loaded CI runner can take seconds for.
    }, 20000);
  }
});
