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
import { beforeEach, describe, expect, it } from 'vitest';
import { Client, Counter, Document, SyncMode } from '@yorkie-js/sdk';
import {
  countView,
  readViews,
  resetCountedForTest,
  ViewsRoot,
} from '../../src/views';

const rpcAddr = process.env.TEST_RPC_ADDR || 'http://127.0.0.1:8080';
const sdk = { Counter };

/**
 * `visitors` activates `n` clients and attaches each to its own copy of
 * the document `key`, syncing by hand so the test decides who sees what.
 */
async function visitors(key: string, n: number) {
  const clients: Array<Client> = [];
  const docs: Array<Document<ViewsRoot>> = [];
  for (let i = 0; i < n; i++) {
    const client = new Client({ rpcAddr });
    await client.activate();
    const doc = new Document<ViewsRoot>(key, { disablePresence: true });
    await client.attach(doc, { syncMode: SyncMode.Manual });
    clients.push(client);
    docs.push(doc);
  }
  const syncAll = async () => {
    for (const client of clients) await client.sync();
    for (const client of clients) await client.sync();
  };
  const close = () => Promise.all(clients.map((c) => c.deactivate()));
  return { clients, docs, syncAll, close };
}

/**
 * `freshKey` is a document key no other run has used.
 */
function freshKey(id: string): string {
  return `views-${id}-${Date.now()}`.replace(/[^\w.-]/g, '-');
}

describe('page views across clients', () => {
  beforeEach(() => resetCountedForTest());

  it('loses one of two first views made at once on a new page', async ({
    task,
  }) => {
    const { docs, syncAll, close } = await visitors(freshKey(task.id), 2);
    try {
      // Two page loads that both find no counter: each creates one.
      expect(countView(docs[0], sdk, docs[0].getKey())).toBe(true);
      resetCountedForTest();
      expect(countView(docs[1], sdk, docs[1].getKey())).toBe(true);
      await syncAll();

      // The later `views` replaces the earlier, so the documented race
      // keeps one view. Both replicas still agree.
      expect(readViews(docs[0].getRoot())).toBe(1);
      expect(readViews(docs[1].getRoot())).toBe(1);
    } finally {
      await close();
    }
  });

  it('adds up concurrent views once the counter exists', async ({ task }) => {
    const n = 4;
    const { docs, syncAll, close } = await visitors(freshKey(task.id), n);
    try {
      expect(countView(docs[0], sdk, docs[0].getKey())).toBe(true);
      await syncAll();
      expect(readViews(docs[n - 1].getRoot())).toBe(1);

      // Every visitor loads the page at once; none sees the others first.
      for (const doc of docs) {
        resetCountedForTest();
        expect(countView(doc, sdk, doc.getKey())).toBe(true);
      }
      await syncAll();
      for (const doc of docs) expect(readViews(doc.getRoot())).toBe(1 + n);

      // A second count in the same page load is skipped.
      expect(countView(docs[0], sdk, docs[0].getKey())).toBe(false);
      await syncAll();
      expect(readViews(docs[1].getRoot())).toBe(1 + n);
    } finally {
      await close();
    }
  });

  it('leaves a views that is not a Counter untouched', async ({ task }) => {
    const { docs, syncAll, close } = await visitors(freshKey(task.id), 2);
    try {
      docs[0].update((root) => {
        (root as Record<string, unknown>).views = { hijacked: true };
      });
      await syncAll();
      expect(countView(docs[1], sdk, docs[1].getKey())).toBe(false);
      await syncAll();
      for (const doc of docs) {
        expect(readViews(doc.getRoot())).toBeUndefined();
        expect(doc.toSortedJSON()).toBe('{"views":{"hijacked":true}}');
      }
    } finally {
      await close();
    }
  });
});
