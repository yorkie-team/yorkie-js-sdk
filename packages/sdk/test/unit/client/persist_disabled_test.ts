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
import { create } from '@bufbuild/protobuf';
import yorkie from '@yorkie-js/sdk/src/yorkie';
import { SyncMode } from '@yorkie-js/sdk/src/client/client';
import { Document } from '@yorkie-js/sdk/src/document/document';
import { MemoryDocStore } from '@yorkie-js/sdk/src/client/doc-store';
import { SessionLock } from '@yorkie-js/sdk/src/client/session-lock';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import {
  ChangePackSchema,
  CheckpointSchema,
} from '@yorkie-js/sdk/src/api/yorkie/v1/resources_pb';
import {
  AttachDocumentResponseSchema,
  PushPullChangesResponseSchema,
} from '@yorkie-js/sdk/src/api/yorkie/v1/yorkie_pb';

const actorHex = '000000000000000000000001';
const clientKey = 'budget-client';
const key = 'budgeted';

function settled(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const attachDocument = async (req: any) => {
  const presented = converter.fromChangePack(req.changePack).getCheckpoint();
  return create(AttachDocumentResponseSchema, {
    documentId: 'doc-id',
    changePack: create(ChangePackSchema, {
      documentKey: key,
      checkpoint: create(CheckpointSchema, {
        serverSeq: presented.getServerSeq(),
        clientSeq: presented.getClientSeq(),
      }),
    }),
    disablePresence: false,
    schemaRules: [],
  });
};
// A no-op session lock. Each test attaches the same document key and never
// detaches, so a real lock taken by one test would still be held in the next:
// Node 24.5+ has the Web Locks API, and its locks span the whole process. The
// multi-tab guard itself is covered by session_lock_test.ts.
const noopLock: SessionLock = {
  acquire: async () => ({ release: () => {} }),
};

function activatedClient(store: MemoryDocStore, opts: Record<string, any>) {
  const client = new yorkie.Client({
    rpcAddr: 'http://localhost',
    key: clientKey,
    store,
    sessionLock: noopLock,
    ...opts,
  });
  (client as any).status = 'activated';
  (client as any).id = actorHex;
  (client as any).actorID = actorHex;
  (client as any).rpcClient = { attachDocument };
  return client;
}

describe('persist budget', () => {
  it('latches persistence off for a document it cannot afford', async () => {
    const store = new MemoryDocStore();
    // Below any real snapshot, so the base write at attach already exceeds it.
    const client = activatedClient(store, { maxPersistBytes: 1 });
    const doc = new Document<{ text?: string }>(key);

    const events: Array<any> = [];
    doc.subscribe('persist-disabled', (event) => {
      events.push(event.value);
    });

    await client.attach(doc, {
      syncMode: SyncMode.Manual,
      disablePresence: true,
    });
    await settled();

    assert.equal(events.length, 1);
    assert.equal(events[0].reason, 'too-large');
  });

  it('stops serializing the document once latched', async () => {
    // The budget bounds the waste to one measurement. If the latch only
    // skipped the write, every later edit would still pay the serialization
    // it was meant to avoid.
    const store = new MemoryDocStore();
    const client = activatedClient(store, { maxPersistBytes: 1 });
    const doc = new Document<{ text?: string }>(key);
    await client.attach(doc, {
      syncMode: SyncMode.Manual,
      disablePresence: true,
    });
    await settled();

    let calls = 0;
    const realToBytes = doc.toBytes.bind(doc);
    (doc as any).toBytes = () => {
      calls += 1;
      return realToBytes();
    };

    for (const v of ['a', 'ab', 'abc']) {
      doc.update((root) => {
        root.text = v;
      });
    }
    await settled();

    assert.equal(calls, 0, 'no further toBytes after the latch');
  });

  it('leaves editing working after latching', async () => {
    const store = new MemoryDocStore();
    const client = activatedClient(store, { maxPersistBytes: 1 });
    const doc = new Document<{ text?: string }>(key);
    await client.attach(doc, {
      syncMode: SyncMode.Manual,
      disablePresence: true,
    });
    await settled();

    doc.update((root) => {
      root.text = 'still works';
    });
    assert.equal(doc.getRoot().text, 'still works');
    assert.isTrue(doc.hasLocalChanges());
  });

  it('stops every write path once latched, not just edits', async () => {
    // The latch tears down the edit subscription, but a sync or a repair does
    // not go through it. Without a sticky flag those keep writing a header
    // over a snapshot that can never be updated again — the same permanent
    // divergence, now with no route back.
    const store = new MemoryDocStore();
    const writes: Array<string> = [];
    const wrapped: any = {
      load: (k: string) => store.load(k),
      saveSnapshot: (k: string, b: Uint8Array) => {
        writes.push('saveSnapshot');
        return store.saveSnapshot(k, b);
      },
      appendChange: (k: string, c: any) => {
        writes.push('appendChange');
        return store.appendChange(k, c);
      },
      saveMeta: (k: string, b: Uint8Array) => {
        writes.push('saveMeta');
        return store.saveMeta(k, b);
      },
      remove: (k: string) => store.remove(k),
    };

    const client = activatedClient(wrapped, { maxPersistBytes: 1 });
    (client as any).rpcClient = {
      attachDocument,
      pushPullChanges: async (req: any) => {
        const presented = converter
          .fromChangePack(req.changePack)
          .getCheckpoint();
        return create(PushPullChangesResponseSchema, {
          changePack: create(ChangePackSchema, {
            documentKey: key,
            checkpoint: create(CheckpointSchema, {
              serverSeq: 1n,
              clientSeq: presented.getClientSeq(),
            }),
          }),
        });
      },
    };
    const doc = new Document<{ text?: string }>(key);
    await client.attach(doc, {
      syncMode: SyncMode.Manual,
      disablePresence: true,
    });
    await settled();
    writes.length = 0;

    doc.update((root) => {
      root.text = 'a';
    });
    await client.sync(doc);
    await settled();

    assert.deepEqual(writes, [], 'a latched document writes nothing');
  });

  it('does not latch a document within budget', async () => {
    const store = new MemoryDocStore();
    const client = activatedClient(store, { maxPersistBytes: 10_000_000 });
    const doc = new Document<{ text?: string }>(key);
    const events: Array<any> = [];
    doc.subscribe('persist-disabled', (event) => {
      events.push(event.value);
    });
    await client.attach(doc, {
      syncMode: SyncMode.Manual,
      disablePresence: true,
    });
    doc.update((root) => {
      root.text = 'fine';
    });
    await settled();

    assert.deepEqual(events, []);
    assert.isNotEmpty((await store.load(`/${clientKey}/${key}`))!.changes);
  });
});
