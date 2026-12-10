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
// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { Channel, Client, Document, SyncMode } from '@yorkie-js/sdk';
import { channelKeyFor } from '../../src/key';
import {
  addComment,
  CommentsRoot,
  readComments,
  removeComment,
  toggleReaction,
} from '../../src/thread';

const rpcAddr = process.env.TEST_RPC_ADDR || 'http://127.0.0.1:8080';

/**
 * `waitFor` polls until `check` passes.
 */
async function waitFor(check: () => boolean, timeout = 10000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('comments thread across two clients', () => {
  it('shares comments, reactions, deletes and the reader count', async ({
    task,
  }) => {
    const key = `comments-${task.id}-${Date.now()}`.replace(/[^\w.-]/g, '-');
    const c1 = new Client({ rpcAddr });
    const c2 = new Client({ rpcAddr });
    await c1.activate();
    await c2.activate();
    const d1 = new Document<CommentsRoot>(key);
    const d2 = new Document<CommentsRoot>(key);
    const ch1 = new Channel(channelKeyFor(key));
    const ch2 = new Channel(channelKeyFor(key));
    try {
      const opts = { syncMode: SyncMode.Manual };
      await c1.attach(d1, opts);
      await c2.attach(d2, opts);

      d1.update((root) =>
        addComment(root, {
          id: 'c1',
          author: { id: 'ana', name: 'ana.r' },
          body: 'Shared this with my team.',
          createdAt: 1765375320000,
        }),
      );
      await c1.sync();
      await c2.sync();
      let [seen] = readComments(d2.getRoot(), 'jkim');
      expect(seen).toMatchObject({
        id: 'c1',
        authorName: 'ana.r',
        body: 'Shared this with my team.',
        createdAt: 1765375320000,
      });

      // Concurrent first reactions on the same emoji both count.
      d1.update((root) => toggleReaction(root, 'c1', '👍', 'ana'));
      d2.update((root) => toggleReaction(root, 'c1', '👍', 'jkim'));
      await c2.sync();
      await c1.sync();
      await c2.sync();
      [seen] = readComments(d1.getRoot(), 'ana');
      expect(seen.reactions[0]).toEqual({ emoji: '👍', count: 2, mine: true });
      [seen] = readComments(d2.getRoot(), 'jkim');
      expect(seen.reactions[0]).toEqual({ emoji: '👍', count: 2, mine: true });

      d2.update((root) => removeComment(root, 'c1', 'jkim'));
      await c2.sync();
      await c1.sync();
      expect(readComments(d1.getRoot())).toHaveLength(1);
      d1.update((root) => removeComment(root, 'c1', 'ana'));
      await c1.sync();
      await c2.sync();
      expect(readComments(d2.getRoot())).toHaveLength(0);

      await c1.attach(ch1);
      await c2.attach(ch2);
      await waitFor(
        () => ch1.getSessionCount() === 2 && ch2.getSessionCount() === 2,
      );
    } finally {
      await c1.deactivate();
      await c2.deactivate();
    }
  });

  it('keeps both first comments posted at once on a new thread', async ({
    task,
  }) => {
    const key = `comments-${task.id}-${Date.now()}`.replace(/[^\w.-]/g, '-');
    const c1 = new Client({ rpcAddr });
    const c2 = new Client({ rpcAddr });
    await c1.activate();
    await c2.activate();
    const d1 = new Document<CommentsRoot>(key);
    const d2 = new Document<CommentsRoot>(key);
    try {
      const opts = { syncMode: SyncMode.Manual };
      await c1.attach(d1, opts);
      await c2.attach(d2, opts);

      // Neither client has seen the other's write when it posts.
      d1.update((root) =>
        addComment(root, {
          id: 'first-a',
          author: { id: 'ana', name: 'ana' },
          body: 'First!',
          createdAt: 1765375320000,
        }),
      );
      d2.update((root) =>
        addComment(root, {
          id: 'first-b',
          author: { id: 'jkim', name: 'jkim' },
          body: 'Also first.',
          createdAt: 1765375320000,
        }),
      );
      await c1.sync();
      await c2.sync();
      await c1.sync();

      const ids = (doc: Document<CommentsRoot>) =>
        readComments(doc.getRoot()).map((v) => v.id);
      expect(ids(d1)).toEqual(['first-b', 'first-a']);
      expect(ids(d2)).toEqual(['first-b', 'first-a']);
    } finally {
      await c1.deactivate();
      await c2.deactivate();
    }
  });
});
