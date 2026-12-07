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

// @vitest-environment jsdom

import { describe, it, expect, vi, afterEach } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { ConnectError, Code as ConnectCode } from '@connectrpc/connect';
import { ErrorInfoSchema } from '@buf/googleapis_googleapis.bufbuild_es/google/rpc/error_details_pb';
import yorkie from '@yorkie-js/sdk/src/yorkie';
import { ClientStatus, SyncMode } from '@yorkie-js/sdk/src/client/client';
import { ChannelStatus } from '@yorkie-js/sdk/src/channel/channel';
import { Document, DocStatus } from '@yorkie-js/sdk/src/document/document';
import {
  ChangePack as PbChangePack,
  ChangePackSchema,
  CheckpointSchema,
} from '@yorkie-js/sdk/src/api/yorkie/v1/resources_pb';
import { AttachDocumentResponseSchema } from '@yorkie-js/sdk/src/api/yorkie/v1/yorkie_pb';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { MemoryDocStore } from '@yorkie-js/sdk/src/client/doc-store';
import { PresenceChangeType } from '@yorkie-js/sdk/src/document/presence/change';

/**
 * `deferred` returns a promise whose settlement the test controls. It stands
 * in for a `DeactivateClient` response that the page never gets to process,
 * as when the page is frozen in the back/forward cache.
 */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const apiKey = 'test-api-key';
const clientKey = 'keepalive-client';

function makeClient(
  deactivateClient: () => Promise<unknown>,
  rpc: Record<string, unknown> = {},
  opts: Record<string, unknown> = {},
) {
  const client = new yorkie.Client({
    rpcAddr: 'http://localhost',
    apiKey,
    key: clientKey,
    deactivateOnUnload: false,
    ...opts,
  });
  let n = 0;
  (client as any).rpcClient = {
    activateClient: vi
      .fn()
      .mockImplementation(async () => ({ clientId: `id-${++n}` })),
    deactivateClient: vi.fn().mockImplementation(deactivateClient),
    ...rpc,
  };
  (client as any).runSyncLoop = vi.fn();
  return client;
}

/**
 * `attachResponse` builds a minimal AttachDocumentResponse acknowledging the
 * pushed pack, so the attach path runs to the point where it would register
 * the attachment.
 */
function attachResponse(docKey: string, pushed: PbChangePack) {
  return create(AttachDocumentResponseSchema, {
    documentId: `${docKey}-id`,
    changePack: create(ChangePackSchema, {
      documentKey: docKey,
      checkpoint: create(CheckpointSchema, {
        serverSeq: BigInt(pushed.changes.length),
        clientSeq: pushed.checkpoint!.clientSeq,
      }),
    }),
    disablePresence: false,
    schemaRules: [],
  });
}

/**
 * `reactivateOutsideQueue` brings the client back up under a new session id
 * without going through the task queue, the way the channel heartbeat's first
 * `RefreshChannel` response does from the sync loop. The queue runs one task
 * at a time, so this is how a task that is already awaiting a round trip comes
 * back to a client that is active again under a different `clientId` — the
 * case the session guards check with `this.id !== sessionID` rather than with
 * the client status alone.
 */
function reactivateOutsideQueue(client: any, id: string) {
  client.id = id;
  client.actorID = id;
  client.status = ClientStatus.Activated;
  client.deactivating = false;
}

/**
 * `clientNotFoundError` builds the ConnectError the server answers with when
 * the `clientId` on a request no longer exists — what an RPC issued under a
 * session a `keepalive` deactivate closed comes back with.
 */
function clientNotFoundError(): ConnectError {
  const info = create(ErrorInfoSchema, {
    metadata: { code: Code.ErrClientNotFound },
  });
  return new ConnectError('client not found', ConnectCode.NotFound, undefined, [
    { desc: ErrorInfoSchema, value: info },
  ]);
}

/**
 * `attachLocally` registers an attachment without a round trip, so a test can
 * drive `remove`/`detach` without also standing up the attach path.
 */
function attachLocally(client: any, doc: Document<any>) {
  doc.setActor(client.getID()!);
  doc.applyStatus(DocStatus.Attached);
  client.attachmentMap.set(doc.getKey(), {
    resource: doc,
    resourceID: `${doc.getKey()}-id`,
    syncMode: SyncMode.Manual,
    needRealtimeSync: () => false,
    waitForSyncComplete: async () => undefined,
    markDetaching: () => undefined,
    isDetaching: () => false,
    resetDetaching: () => undefined,
    isWriteRejected: () => false,
    isPushRefused: () => false,
    cancelWatchStream: () => undefined,
  });
}

/**
 * `emptyPack` is the smallest pack `attachResponse` can acknowledge: no
 * changes, and a checkpoint at zero.
 */
function emptyPack(): PbChangePack {
  return create(ChangePackSchema, { checkpoint: create(CheckpointSchema) });
}

/**
 * `waitFor` polls `cond` until it holds, failing after `timeout` ms. The
 * deferred `DeactivateClient` is sent from a `then` on the detaches, so it
 * lands a few microtasks after the response the test resolves.
 */
async function waitFor(cond: () => boolean, timeout = 1000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('waitFor: timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/**
 * `waitUntil` is `waitFor` for a condition that has to be read asynchronously,
 * such as a store removal that lands after the detach it is chained to.
 */
async function waitUntil(
  cond: () => Promise<boolean>,
  timeout = 1000,
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!(await cond())) {
    if (Date.now() > deadline) throw new Error('waitUntil: timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function settles(p: Promise<unknown>, ms = 50): Promise<boolean> {
  let done = false;
  p.then(
    () => (done = true),
    () => (done = true),
  );
  await new Promise((r) => setTimeout(r, ms));
  return done;
}

describe('deactivate({ keepalive: true }) without a response', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('deactivates locally without waiting for the response', async () => {
    const res = deferred<unknown>();
    const client = makeClient(() => res.promise);
    await client.activate();

    void client.deactivate({ keepalive: true });

    expect(client.isActive()).toBe(false);
  });

  it('settles the returned promise without waiting for the response', async () => {
    const res = deferred<unknown>();
    const client = makeClient(() => res.promise);
    await client.activate();

    const p = client.deactivate({ keepalive: true });

    expect(await settles(p)).toBe(true);
  });

  it('can be activated again right after a keepalive deactivate', async () => {
    const res = deferred<unknown>();
    const client = makeClient(() => res.promise);
    await client.activate();
    const firstID = client.getID();

    void client.deactivate({ keepalive: true });
    await client.activate();

    expect(client.getID()).not.toBe(firstID);
  });

  it('ignores a late response after the client is activated again', async () => {
    const res = deferred<unknown>();
    const client = makeClient(() => res.promise);
    await client.activate();

    void client.deactivate({ keepalive: true });
    await client.activate();
    expect(client.isActive()).toBe(true);

    // The old response finally arrives (e.g. on bfcache restore).
    res.resolve({});
    await new Promise((r) => setTimeout(r, 0));

    expect(client.isActive()).toBe(true);
  });

  it('ignores a late error after the client is activated again', async () => {
    const res = deferred<unknown>();
    const client = makeClient(() => res.promise);
    await client.activate();

    const unhandled = vi.fn();
    window.addEventListener('unhandledrejection', unhandled);

    void client.deactivate({ keepalive: true });
    await client.activate();

    res.reject(new TypeError('Failed to fetch'));
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    expect(client.isActive()).toBe(true);
    expect(unhandled).not.toHaveBeenCalled();
    window.removeEventListener('unhandledrejection', unhandled);
  });

  it('still sends DeactivateClient with the shard key', async () => {
    const res = deferred<unknown>();
    const client = makeClient(() => res.promise);
    await client.activate();
    const id = client.getID();

    await client.deactivate({ keepalive: true });

    const rpc = (client as any).rpcClient.deactivateClient;
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][0]).toEqual({
      clientId: id,
      synchronous: undefined,
    });
    expect(rpc.mock.calls[0][1].headers['x-shard-key']).toBe(
      `${apiKey}/${clientKey}`,
    );
  });

  it('forwards the synchronous option to DeactivateClient', async () => {
    const res = deferred<unknown>();
    const client = makeClient(() => res.promise);
    await client.activate();

    await client.deactivate({ keepalive: true, synchronous: true });

    const rpc = (client as any).rpcClient.deactivateClient;
    expect(rpc.mock.calls[0][0].synchronous).toBe(true);
  });

  it('marks the request so the transport sets fetch keepalive', async () => {
    const res = deferred<unknown>();
    const client = makeClient(() => res.promise);
    await client.activate();

    await client.deactivate({ keepalive: true });

    const rpc = (client as any).rpcClient.deactivateClient;
    expect(rpc.mock.calls[0][1].headers['x-yorkie-keepalive']).toBe('1');
  });

  it('waits for the flushing detach before sending DeactivateClient', async () => {
    const sent = deferred<void>();
    const response = deferred<any>();
    const client: any = makeClient(async () => ({}), {
      attachDocument: vi.fn(async (req: any) =>
        attachResponse('mid-detach', req.changePack),
      ),
      detachDocument: vi.fn(() => {
        sent.resolve();
        return response.promise;
      }),
    });
    await client.activate();
    const doc = new Document<{ k: string }>('mid-detach');
    await client.attach(doc, { syncMode: SyncMode.Manual });
    doc.update((r) => {
      r.k = 'typed';
    });

    await client.deactivate({ keepalive: true });
    await sent.promise;

    // `DeactivateClient` carries no changes and the server refuses a detach
    // that lands after it, so it waits on the detach that carries them.
    expect(await settles(response.promise, 20)).toBe(false);
    expect(client.rpcClient.deactivateClient).not.toHaveBeenCalled();

    response.resolve(attachResponse('mid-detach', emptyPack()));
    await waitFor(
      () => client.rpcClient.deactivateClient.mock.calls.length > 0,
    );
    expect(client.rpcClient.deactivateClient).toHaveBeenCalledTimes(1);
  });

  it('gives up on a detach that never answers and still deactivates', async () => {
    const sent = deferred<void>();
    const response = deferred<any>();
    const client: any = makeClient(async () => ({}), {
      attachDocument: vi.fn(async (req: any) =>
        attachResponse('stalled-detach', req.changePack),
      ),
      detachDocument: vi.fn(() => {
        sent.resolve();
        return response.promise;
      }),
    });
    await client.activate();
    const doc = new Document<{ k: string }>('stalled-detach');
    await client.attach(doc, { syncMode: SyncMode.Manual });
    doc.update((r) => {
      r.k = 'typed';
    });

    vi.useFakeTimers();
    try {
      await client.deactivate({ keepalive: true });
      await sent.promise;

      // The wait orders the two requests on the server; it is not a condition
      // for sending. A caller still running when it runs out — an SPA
      // unmount, a page back from the bfcache — must not be left activated on
      // the server until its deactivate threshold.
      expect(client.rpcClient.deactivateClient).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(9999);
      expect(client.rpcClient.deactivateClient).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(client.rpcClient.deactivateClient).toHaveBeenCalledTimes(1);
      expect(client.rpcClient.deactivateClient.mock.calls[0][0].clientId).toBe(
        'id-1',
      );

      // The detach answers after all: `DeactivateClient` is not sent twice.
      response.resolve(attachResponse('stalled-detach', emptyPack()));
      await vi.advanceTimersByTimeAsync(10000);
      expect(client.rpcClient.deactivateClient).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends DeactivateClient once when the detach answers before the timer', async () => {
    const sent = deferred<void>();
    const response = deferred<any>();
    const client: any = makeClient(async () => ({}), {
      attachDocument: vi.fn(async (req: any) =>
        attachResponse('answered-detach', req.changePack),
      ),
      detachDocument: vi.fn(() => {
        sent.resolve();
        return response.promise;
      }),
    });
    await client.activate();
    const doc = new Document<{ k: string }>('answered-detach');
    await client.attach(doc, { syncMode: SyncMode.Manual });
    doc.update((r) => {
      r.k = 'typed';
    });

    vi.useFakeTimers();
    try {
      await client.deactivate({ keepalive: true });
      await sent.promise;
      const timers = vi.getTimerCount();

      response.resolve(attachResponse('answered-detach', emptyPack()));
      await vi.advanceTimersByTimeAsync(0);
      expect(client.rpcClient.deactivateClient).toHaveBeenCalledTimes(1);
      // The answer cleared the flush timer, so nothing is left to fire.
      expect(vi.getTimerCount()).toBe(timers - 1);

      await vi.advanceTimersByTimeAsync(10000);
      expect(client.rpcClient.deactivateClient).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('mints the presence clear when the attachment is detaching without one queued', async () => {
    const detachDocument = vi.fn(async (req: any) =>
      attachResponse('no-clear-yet', req.changePack),
    );
    const client: any = makeClient(async () => ({}), {
      attachDocument: vi.fn(async (req: any) =>
        attachResponse('no-clear-yet', req.changePack),
      ),
      detachDocument,
    });
    await client.activate();
    const doc = new Document<{ k: string }>('no-clear-yet');
    await client.attach(doc, { syncMode: SyncMode.Manual });
    doc.update((r) => {
      r.k = 'typed';
    });
    // `resync` marks the attachment detaching before it mints anything, and
    // a client's own detach does not clear presence on the server.
    client.attachmentMap.get('no-clear-yet').markDetaching();
    expect(doc.hasLocalPresenceClear()).toBe(false);

    await client.deactivate({ keepalive: true });
    await waitFor(() => detachDocument.mock.calls.length > 0);

    const types = converter
      .fromChangePack(detachDocument.mock.calls[0][0].changePack)
      .getChanges()
      .map((c) => c.getPresenceChange()?.type);
    expect(types).toContain(PresenceChangeType.Clear);
  });

  it('sends the deferred DeactivateClient with the id of the session it closes', async () => {
    const sent = deferred<void>();
    const response = deferred<any>();
    const client: any = makeClient(async () => ({}), {
      attachDocument: vi.fn(async (req: any) =>
        attachResponse('reactivated-mid-detach', req.changePack),
      ),
      detachDocument: vi.fn(() => {
        sent.resolve();
        return response.promise;
      }),
    });
    await client.activate();
    const firstID = client.getID();
    const doc = new Document<{ k: string }>('reactivated-mid-detach');
    await client.attach(doc, { syncMode: SyncMode.Manual });
    doc.update((r) => {
      r.k = 'typed';
    });

    await client.deactivate({ keepalive: true });
    await sent.promise;

    // The app brings the client back up while the flushing detach is still in
    // flight — the window the deferred `DeactivateClient` opens. The request
    // must close the session it was made for, not the one that replaced it.
    await client.activate();
    const secondID = client.getID();
    expect(secondID).not.toBe(firstID);

    response.resolve(attachResponse('reactivated-mid-detach', emptyPack()));
    await waitFor(
      () => client.rpcClient.deactivateClient.mock.calls.length > 0,
    );

    const rpc = client.rpcClient.deactivateClient;
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][0].clientId).toBe(firstID);
    expect(client.isActive()).toBe(true);
    expect(client.getID()).toBe(secondID);
  });

  it('drops the local changes the flushing detach pushed', async () => {
    const response = deferred<any>();
    const sentPack = deferred<PbChangePack>();
    const client: any = makeClient(async () => ({}), {
      attachDocument: vi.fn(async (req: any) =>
        attachResponse('flushed-doc', req.changePack),
      ),
      detachDocument: vi.fn((req: any) => {
        sentPack.resolve(req.changePack);
        return response.promise;
      }),
    });
    await client.activate();
    const doc = new Document<{ k: string }>('flushed-doc');
    await client.attach(doc, { syncMode: SyncMode.Manual });
    doc.update((r) => {
      r.k = 'typed';
    });
    expect(doc.hasLocalOperations()).toBe(true);

    await client.deactivate({ keepalive: true });
    const pushed = await sentPack.promise;
    response.resolve(attachResponse('flushed-doc', pushed));
    await waitFor(() => !doc.hasLocalChanges());

    // The server took these changes. Left queued, a re-attach — or a restore
    // of the offline envelope — would push them again under a new client,
    // which lands them a second time instead of skipping them.
    expect(doc.hasLocalChanges()).toBe(false);
  });

  it('does not let a late answer ack changes made after a re-anchor', async () => {
    const response = deferred<any>();
    const sentPack = deferred<PbChangePack>();
    const client: any = makeClient(async () => ({}), {
      attachDocument: vi.fn(async (req: any) =>
        attachResponse('reanchored-doc', req.changePack),
      ),
      detachDocument: vi.fn((req: any) => {
        sentPack.resolve(req.changePack);
        return response.promise;
      }),
    });
    await client.activate();
    const doc = new Document<{ k: string }>('reanchored-doc');
    await client.attach(doc, { syncMode: SyncMode.Manual });
    doc.update((r) => {
      r.k = 'typed';
    });

    await client.deactivate({ keepalive: true });
    const pushed = await sentPack.promise;

    // Before the answer lands, the document is re-anchored — which restarts
    // `clientSeq` — and edited again. The old answer's checkpoint now covers
    // a change it never carried.
    doc.resetForReanchor();
    doc.update((r) => {
      r.k = 'after';
    });
    response.resolve(attachResponse('reanchored-doc', pushed));
    await new Promise((r) => setTimeout(r, 20));

    expect(doc.hasLocalOperations()).toBe(true);
  });

  it('leaves a store-backed client to DeactivateClient, keeping its unpushed changes in the store', async () => {
    const store = new MemoryDocStore();
    const detachDocument = vi.fn();
    const client: any = makeClient(
      async () => ({}),
      {
        attachDocument: vi.fn(async (req: any) =>
          attachResponse('stored-doc', req.changePack),
        ),
        detachDocument,
      },
      { store },
    );
    await client.activate();
    const doc = new Document<{ k: string }>('stored-doc');
    await client.attach(doc, { syncMode: SyncMode.Manual });
    doc.update((r) => {
      r.k = 'typed';
    });
    await client.persistQueues.get(client.storeKey('stored-doc'));

    await client.deactivate({ keepalive: true });

    // The store holds the unpushed changes and the next attach resumes them;
    // a flush would push them now and again on that resume.
    expect(detachDocument).not.toHaveBeenCalled();
    expect(client.rpcClient.deactivateClient).toHaveBeenCalledTimes(1);
    expect(doc.hasLocalOperations()).toBe(true);
    expect(await store.load(client.storeKey('stored-doc'))).toBeDefined();
  });

  it('flushes a store-backed document persistence was latched off for', async () => {
    const store = new MemoryDocStore();
    const sentPack = deferred<PbChangePack>();
    const client: any = makeClient(
      async () => ({}),
      {
        attachDocument: vi.fn(async (req: any) =>
          attachResponse('over-budget-doc', req.changePack),
        ),
        detachDocument: vi.fn(async (req: any) => {
          sentPack.resolve(req.changePack);
          return attachResponse('over-budget-doc', req.changePack);
        }),
      },
      // The first snapshot is over budget, so no persist subscription is
      // installed and the store never sees this document's changes.
      { store, maxPersistBytes: 1 },
    );
    await client.activate();
    const doc = new Document<{ k: string }>('over-budget-doc');
    await client.attach(doc, { syncMode: SyncMode.Manual });
    doc.update((r) => {
      r.k = 'typed';
    });
    expect(client.persistStates.has(client.storeKey('over-budget-doc'))).toBe(
      false,
    );

    await client.deactivate({ keepalive: true });

    // Nothing else carries these changes: the store has no entry to resume.
    const pushed = await sentPack.promise;
    expect(pushed.changes.length).toBeGreaterThan(0);
    await waitFor(
      () => client.rpcClient.deactivateClient.mock.calls.length > 0,
    );
    expect(
      await store.load(client.storeKey('over-budget-doc')),
    ).toBeUndefined();
  });

  /**
   * `poisonedClient` stands up a store-backed client holding one attached
   * document whose append log has a hole — the case `deactivateKeepalive`
   * flushes, because the store cannot be replayed past it. `answer` gates the
   * detach's response so a test can look at the store before and after it.
   */
  async function poisonedClient(
    detachAnswer: (req: any) => Promise<unknown>,
    opts: Record<string, unknown> = {},
  ) {
    const store = new MemoryDocStore();
    const sentPack = deferred<PbChangePack>();
    const client: any = makeClient(
      async () => ({}),
      {
        attachDocument: vi.fn(async (req: any) =>
          attachResponse('poisoned-doc', req.changePack),
        ),
        detachDocument: vi.fn(async (req: any) => {
          sentPack.resolve(req.changePack);
          return detachAnswer(req);
        }),
      },
      { store, ...opts },
    );
    await client.activate();
    const doc = new Document<{ k: string }>('poisoned-doc');
    await client.attach(doc, { syncMode: SyncMode.Manual });
    // An append failed, so the log has a hole and cannot be replayed past it.
    client.persistStates.get(client.storeKey('poisoned-doc')).poisoned = true;
    // Snapshot repair is off too, so the hole stays.
    client.persistDisabled.add(client.storeKey('poisoned-doc'));
    doc.update((r) => {
      r.k = 'typed';
    });
    const storeKey = client.storeKey('poisoned-doc');
    await client.persistQueues.get(storeKey);
    expect(await store.load(storeKey)).toBeDefined();
    return { client, store, storeKey, sentPack };
  }

  it('flushes a store-backed document whose append log is poisoned', async () => {
    const answered = deferred<void>();
    const { client, store, storeKey, sentPack } = await poisonedClient(
      async (req: any) => {
        await answered.promise;
        return attachResponse('poisoned-doc', req.changePack);
      },
    );

    await client.deactivate({ keepalive: true });

    const pushed = await sentPack.promise;
    expect(pushed.changes.length).toBeGreaterThan(0);
    // Not while the detach is outstanding: until the server has taken that
    // push, the holed envelope is the only durable copy of these edits.
    expect(await store.load(storeKey)).toBeDefined();

    answered.resolve();
    // Answered: the envelope is superseded by the push and names a row this
    // detach left, so it must not be resumed from.
    await waitUntil(async () => (await store.load(storeKey)) === undefined);
  });

  it('keeps the envelope of a flushed document whose detach fails', async () => {
    const { client, store, storeKey, sentPack } = await poisonedClient(
      async () => {
        throw clientNotFoundError();
      },
    );

    await client.deactivate({ keepalive: true });

    await sentPack.promise;
    await waitFor(
      () => client.rpcClient.deactivateClient.mock.calls.length > 0,
    );
    // The server took nothing, so the envelope — holed as it is — is all that
    // is left of the session. Dropping it would be the data loss.
    expect(await store.load(storeKey)).toBeDefined();
  });

  it('leaves the envelope alone once another session holds the document', async () => {
    const answered = deferred<void>();
    let heldElsewhere = false;
    const sessionLock = {
      acquire: vi.fn(async () =>
        heldElsewhere ? undefined : { release: () => {} },
      ),
    };
    const { client, store, storeKey, sentPack } = await poisonedClient(
      async (req: any) => {
        await answered.promise;
        return attachResponse('poisoned-doc', req.changePack);
      },
      { sessionLock },
    );

    await client.deactivate({ keepalive: true });
    await sentPack.promise;
    // A page frozen in the back/forward cache processes the answer long after
    // another tab has taken the document — and its envelope — over.
    heldElsewhere = true;
    answered.resolve();

    await waitFor(
      () => client.rpcClient.deactivateClient.mock.calls.length > 0,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(await store.load(storeKey)).toBeDefined();
  });

  it('mints a final clear when a later presence change follows a queued clear', async () => {
    const detachDocument = vi.fn(async (req: any) =>
      attachResponse('clear-then-put', req.changePack),
    );
    const client: any = makeClient(async () => ({}), {
      attachDocument: vi.fn(async (req: any) =>
        attachResponse('clear-then-put', req.changePack),
      ),
      detachDocument,
    });
    await client.activate();
    const doc = new Document<{ k: string }, { name: string }>('clear-then-put');
    await client.attach(doc, {
      syncMode: SyncMode.Manual,
      initialPresence: { name: 'a' },
    });
    doc.update((_, p) => p.clear());
    doc.update((r, p) => {
      r.k = 'back';
      p.set({ name: 'back' });
    });
    expect(doc.hasLocalPresenceClear()).toBe(false);

    await client.deactivate({ keepalive: true });
    await waitFor(() => detachDocument.mock.calls.length > 0);

    const types = converter
      .fromChangePack(detachDocument.mock.calls[0][0].changePack)
      .getChanges()
      .map((c) => c.getPresenceChange()?.type)
      .filter((t) => t !== undefined);
    expect(types[types.length - 1]).toBe(PresenceChangeType.Clear);
  });

  it('tears down locally when the request cannot even be sent', async () => {
    const client = makeClient(() => {
      throw new TypeError('Failed to fetch');
    });
    await client.activate();

    await client.deactivate({ keepalive: true });

    expect(client.isActive()).toBe(false);
  });

  it('does not register a document attach that lands after the teardown', async () => {
    const res = deferred<unknown>();
    const sent = deferred<void>();
    const gate = deferred<void>();
    const client = makeClient(() => res.promise, {
      attachDocument: vi.fn().mockImplementation(async (req: any) => {
        sent.resolve();
        await gate.promise;
        return attachResponse('keepalive-attach', req.changePack);
      }),
    });
    await client.activate();

    const doc = new Document<{ k: string }>('keepalive-attach');
    const attached = client.attach(doc, { syncMode: SyncMode.Manual });
    const settled = attached.then(
      () => undefined,
      (err: unknown) => err,
    );
    await sent.promise;

    // The page is going away: teardown runs in this tick, outside the queue.
    void client.deactivate({ keepalive: true });
    expect(client.isActive()).toBe(false);

    // The attach response finally lands on the torn-down client.
    gate.resolve();
    const err = await settled;

    expect(err).toBeInstanceOf(YorkieError);
    expect((err as YorkieError).code).toBe(Code.ErrClientNotActivated);
    expect(client.has('keepalive-attach')).toBe(false);
    expect(doc.getStatus()).toBe(DocStatus.Detached);
    expect(doc.getDocID()).toBe('');
  });

  it('does not send a queued document attach after teardown', async () => {
    const rpc = vi.fn(async (req: any) =>
      attachResponse('queued-document', req.changePack),
    );
    const client: any = makeClient(async () => ({}), { attachDocument: rpc });
    await client.activate();
    const gate = deferred<void>();
    void client.enqueueTask(() => gate.promise);
    const doc = new Document('queued-document');
    const attached = client
      .attach(doc, { syncMode: SyncMode.Manual })
      .catch((err: unknown) => err);
    await client.deactivate({ keepalive: true });
    gate.resolve();
    expect((await attached).code).toBe(Code.ErrClientNotActivated);
    expect(rpc).not.toHaveBeenCalled();
    expect(client.attachingDocs.size).toBe(0);
  });

  it('rejects an attach torn down while opening its watch', async () => {
    const client: any = makeClient(async () => ({}), {
      attachDocument: vi.fn(async (req: any) =>
        attachResponse('watch-document', req.changePack),
      ),
    });
    await client.activate();
    const entered = deferred<void>();
    const gate = deferred<void>();
    vi.spyOn(client, 'runWatchLoop').mockImplementation(async () => {
      entered.resolve();
      await gate.promise;
    });
    const doc = new Document('watch-document');
    const attached = client.attach(doc).catch((err: unknown) => err);
    await entered.promise;
    await client.deactivate({ keepalive: true });
    gate.resolve();
    expect((await attached).code).toBe(Code.ErrClientNotActivated);
    expect(doc.getStatus()).toBe(DocStatus.Detached);
    expect(client.has(doc.getKey())).toBe(false);
  });

  it('does not register a queued channel attach after the teardown', async () => {
    const res = deferred<unknown>();
    const client = makeClient(() => res.promise);
    await client.activate();

    // Hold the task queue so the channel attach is still queued when the
    // keepalive deactivate tears the client down outside the queue.
    const blocker = deferred<void>();
    void (client as any).enqueueTask(() => blocker.promise);

    const channel = new yorkie.Channel('keepalive-channel');
    const settled = client.attachChannel(channel).then(
      () => undefined,
      (err: unknown) => err,
    );

    void client.deactivate({ keepalive: true });
    expect(client.isActive()).toBe(false);

    blocker.resolve();
    const err = await settled;

    expect(err).toBeInstanceOf(YorkieError);
    expect((err as YorkieError).code).toBe(Code.ErrClientNotActivated);
    expect(client.has('keepalive-channel')).toBe(false);
  });

  it('does not register a document attach that lands under a new session', async () => {
    const res = deferred<unknown>();
    const sent = deferred<void>();
    const gate = deferred<void>();
    const client = makeClient(() => res.promise, {
      attachDocument: vi.fn().mockImplementation(async (req: any) => {
        sent.resolve();
        await gate.promise;
        return attachResponse('keepalive-attach', req.changePack);
      }),
    });
    await client.activate();

    const doc = new Document<{ k: string }>('keepalive-attach');
    const attached = client.attach(doc, { syncMode: SyncMode.Manual });
    const settled = attached.then(
      () => undefined,
      (err: unknown) => err,
    );
    await sent.promise;

    // Torn down and then brought back up under a new id while the attach is
    // still in flight: the client is active again, but this attach was made
    // under the id the server has already forgotten.
    void client.deactivate({ keepalive: true });
    reactivateOutsideQueue(client, 'id-next');
    expect(client.isActive()).toBe(true);

    gate.resolve();
    const err = await settled;

    expect(err).toBeInstanceOf(YorkieError);
    expect((err as YorkieError).code).toBe(Code.ErrClientNotActivated);
    expect(client.has('keepalive-attach')).toBe(false);
    expect(doc.getStatus()).toBe(DocStatus.Detached);
    expect(doc.getDocID()).toBe('');
    // The abandoned attach must not take the new session down with it.
    expect(client.isActive()).toBe(true);
    expect(client.getID()).toBe('id-next');
  });

  it('does not register a queued channel attach under a new session', async () => {
    const res = deferred<unknown>();
    const client = makeClient(() => res.promise);
    await client.activate();

    const blocker = deferred<void>();
    void (client as any).enqueueTask(() => blocker.promise);

    const channel = new yorkie.Channel('keepalive-channel');
    const settled = client.attachChannel(channel).then(
      () => undefined,
      (err: unknown) => err,
    );

    void client.deactivate({ keepalive: true });
    reactivateOutsideQueue(client, 'id-next');
    expect(client.isActive()).toBe(true);

    blocker.resolve();
    const err = await settled;

    expect(err).toBeInstanceOf(YorkieError);
    expect((err as YorkieError).code).toBe(Code.ErrClientNotActivated);
    expect(client.has('keepalive-channel')).toBe(false);
    expect(client.isActive()).toBe(true);
    expect(client.getID()).toBe('id-next');
  });

  it('still attaches a channel once the client is deactivated', async () => {
    const res = deferred<unknown>();
    const client = makeClient(() => res.promise);
    await client.activate();
    await client.deactivate({ keepalive: true });

    // Channels attach and heartbeat on an inactive client — the first
    // RefreshChannel lazy-activates it server-side — so a deactivate the
    // attach comes after, rather than races, must not reject it.
    await client.attachChannel(new yorkie.Channel('post-deactivate-channel'));

    expect(client.isActive()).toBe(false);
    expect(client.has('post-deactivate-channel')).toBe(true);
  });

  it('does not let a late task error deactivate the new session', async () => {
    const res = deferred<unknown>();
    const gate = deferred<void>();
    const sent = deferred<void>();
    const client = makeClient(() => res.promise, {
      removeDocument: vi.fn().mockImplementation(async () => {
        sent.resolve();
        await gate.promise;
        throw clientNotFoundError();
      }),
    });
    await client.activate();

    // Attach a document without a round trip, so `remove` has something to
    // work on and the only RPC in play is the one that fails late.
    const doc = new Document<{ k: string }>('keepalive-remove');
    attachLocally(client, doc);

    const settled = client.remove(doc).then(
      () => undefined,
      (err: unknown) => err,
    );
    await sent.promise;

    // Torn down outside the queue, then brought back up: the in-flight
    // `RemoveDocument` still carries the old session's `clientId`.
    void client.deactivate({ keepalive: true });
    reactivateOutsideQueue(client, 'id-next');

    gate.resolve();
    await settled;

    // `ErrClientNotFound` from the dead session must not run
    // `deactivateInternal` against the session that replaced it.
    expect(client.isActive()).toBe(true);
    expect(client.getID()).toBe('id-next');
  });

  it('still deactivates when the error belongs to the live session', async () => {
    const res = deferred<unknown>();
    const client = makeClient(() => res.promise, {
      removeDocument: vi.fn().mockImplementation(async () => {
        throw clientNotFoundError();
      }),
    });
    await client.activate();

    const doc = new Document<{ k: string }>('keepalive-remove');
    attachLocally(client, doc);

    await client.remove(doc).catch(() => undefined);

    expect(client.isActive()).toBe(false);
  });
});

describe('channel refresh ownership', () => {
  it.each([false, true])(
    'restarts real channel heartbeats after deactivate (keepalive: %s)',
    async (keepalive) => {
      vi.useFakeTimers();
      const refreshChannel = vi.fn(async (req: any) => ({
        clientId: req.clientId || 'new-channel-client',
        sessionId: 'new-channel-session',
        sessionCount: 1n,
      }));
      const client: any = makeClient(async () => ({}), { refreshChannel });
      try {
        await client.activate();
        await client.deactivate({ keepalive });
        client.runSyncLoop =
          Object.getPrototypeOf(client).runSyncLoop.bind(client);
        const channel = new yorkie.Channel('resumed-channel');
        await client.attachChannel(channel, { syncMode: SyncMode.Polling });
        await vi.advanceTimersByTimeAsync(0);
        expect(refreshChannel).toHaveBeenCalledTimes(1);
        expect(refreshChannel.mock.calls[0][0].clientId).toBe('');
        expect(client.isActive()).toBe(true);
        expect(client.getID()).toBe('new-channel-client');
        expect(channel.getActorID()).toBe('new-channel-client');
        expect(channel.getSessionID()).toBe('new-channel-session');
        expect(channel.getStatus()).toBe(ChannelStatus.Attached);
      } finally {
        await client.deactivate({ keepalive: true });
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    },
  );

  afterEach(() => vi.restoreAllMocks());

  it('drops a late refresh after another heartbeat releases the task queue', async () => {
    const response = deferred<any>();
    const sent = deferred<void>();
    const client: any = makeClient(() => new Promise(() => {}), {
      refreshChannel: vi.fn((req: any) => {
        if (req.channelKey === 'slow-channel') {
          sent.resolve();
          return response.promise;
        }
        return Promise.reject(
          new ConnectError('invalid heartbeat', ConnectCode.InvalidArgument),
        );
      }),
    });
    await client.activate();
    const channel = new yorkie.Channel('slow-channel');
    await client.attachChannel(channel);
    await client.attachChannel(new yorkie.Channel('failing-channel'));
    const attachment = client.attachmentMap.get(channel.getKey());
    const watch = vi.spyOn(client, 'runWatchLoop').mockResolvedValue(undefined);
    // Promise.all rejects on the other heartbeat while this refresh is still
    // pending, allowing public activate() to run through the real task queue.
    Object.getPrototypeOf(client).runSyncLoop.call(client);
    await sent.promise;
    const pending = attachment.waitForSyncComplete().catch(() => undefined);
    await client.enqueueTask(async () => undefined);
    await client.deactivate({ keepalive: true });
    await client.activate();
    response.resolve({
      clientId: 'id-1',
      sessionId: 'dead-session',
      sessionCount: 42n,
    });
    await pending;
    expect(channel.getStatus()).toBe(ChannelStatus.Detached);
    expect(channel.getSessionID()).toBeUndefined();
    expect(channel.getSessionCount()).toBe(0);
    expect(client.has(channel.getKey())).toBe(false);
    expect(watch).not.toHaveBeenCalled();
    expect(client.isActive()).toBe(true);
    await client.deactivate({ keepalive: true });
  });

  it.each(['success', 'error', 'expired'])(
    'ignores a late first refresh %s after teardown and reactivation',
    async (outcome) => {
      const response = deferred<any>();
      const client: any = makeClient(() => new Promise(() => {}), {
        refreshChannel: vi.fn(() => response.promise),
      });
      await client.activate();
      const channel = new yorkie.Channel('late-refresh');
      await client.attachChannel(channel);
      const attachment = client.attachmentMap.get(channel.getKey());
      const watch = vi
        .spyOn(client, 'runWatchLoop')
        .mockResolvedValue(undefined);
      const refresh = client.syncInternal(attachment).catch(() => undefined);

      await client.deactivate({ keepalive: true });
      await client.activate();
      // Reuse the same Channel object: the old response must not affect its
      // replacement attachment, even though the resource key is unchanged.
      await client.attachChannel(channel);
      channel.setSessionID('replacement-session');
      const publish = vi.spyOn(channel, 'publish');
      if (outcome === 'success') {
        response.resolve({
          clientId: 'old-client',
          sessionId: 'old-session',
          sessionCount: 42n,
        });
      } else if (outcome === 'expired') {
        const info = create(ErrorInfoSchema, {
          metadata: { code: Code.ErrSessionNotFound },
        });
        response.reject(
          new ConnectError('expired', ConnectCode.NotFound, undefined, [
            { desc: ErrorInfoSchema, value: info },
          ]),
        );
      } else {
        response.reject(new Error('late refresh failed'));
      }
      await refresh;

      expect(channel.getStatus()).toBe(ChannelStatus.Detached);
      expect(channel.getSessionID()).toBe('replacement-session');
      expect(channel.getSessionCount()).toBe(0);
      expect(publish).not.toHaveBeenCalled();
      expect(watch).not.toHaveBeenCalled();
      expect(client.getID()).toBe('id-2');
      expect(client.isActive()).toBe(true);
      await client.deactivate({ keepalive: true });
    },
  );

  it('accepts the first refresh before explicit activation', async () => {
    const client: any = makeClient(async () => ({}), {
      refreshChannel: vi.fn(async () => ({
        clientId: 'channel-client',
        sessionId: 'channel-session',
        sessionCount: 1n,
      })),
    });
    const channel = new yorkie.Channel('channel-first');
    await client.attachChannel(channel, { syncMode: SyncMode.Manual });
    await client.syncInternal(client.attachmentMap.get(channel.getKey()));
    expect(client.isActive()).toBe(true);
    expect(channel.getStatus()).toBe(ChannelStatus.Attached);
    expect(channel.getSessionID()).toBe('channel-session');
    await client.deactivate({ keepalive: true });
  });

  it('cleans up a channel-first client when its own refresh cannot find the client', async () => {
    const client: any = makeClient(async () => ({}), {
      refreshChannel: vi.fn(async () => {
        throw clientNotFoundError();
      }),
    });
    const channel = new yorkie.Channel('channel-first-error');
    await client.attachChannel(channel, { syncMode: SyncMode.Manual });
    await expect(client.sync(channel)).rejects.toBeInstanceOf(ConnectError);
    expect(client.has(channel.getKey())).toBe(false);
  });

  it('does not let an old error tear down a reactivated session with the same id', async () => {
    const client: any = makeClient(async () => ({}));
    await client.activate();
    const id = client.getID();
    const ownsSession = client.captureSession();
    await client.deactivate({ keepalive: true });
    client.rpcClient.activateClient.mockResolvedValue({ clientId: id });
    await client.activate();
    await client.handleConnectError(clientNotFoundError(), true, ownsSession);
    expect(client.isActive()).toBe(true);
    await client.deactivate({ keepalive: true });
  });
});

describe('keepalive transport flag', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    [false, 'deactivate', false],
    [false, 'deactivate', true],
    [false, 'detach', true],
    [true, 'deactivate', false],
    [true, 'deactivate', true],
    [true, 'detach', true],
  ] as const)(
    'sets only the requested flag (grpc=%s, method=%s, keepalive=%s)',
    async (useGrpcWebTransport, method, keepalive) => {
      const sent = deferred<RequestInit>();
      const response = deferred<Response>();
      vi.stubGlobal(
        'fetch',
        vi.fn((_input: unknown, init: RequestInit) => {
          sent.resolve(init);
          return response.promise;
        }),
      );
      const client: any = new yorkie.Client({
        rpcAddr: 'http://localhost',
        apiKey,
        key: clientKey,
        deactivateOnUnload: false,
        useGrpcWebTransport,
      });
      client.id = 'id-1';
      client.status = ClientStatus.Activated;
      const doc = new Document('transport-detach');
      if (method === 'detach') attachLocally(client, doc);
      const result = (
        method === 'detach'
          ? client.detach(doc, { keepalive })
          : client.deactivate({ keepalive })
      ).catch(() => undefined);
      const init = await sent.promise;
      expect(init.keepalive).toBe(keepalive);
      const headers = new Headers(init.headers);
      expect(headers.has('x-yorkie-keepalive')).toBe(false);
      expect(headers.get('x-shard-key')).toBe(
        `${apiKey}/${method === 'detach' ? doc.getKey() : clientKey}`,
      );
      // A real asynchronous fetch rejection is consumed as well; the send
      // need not throw synchronously for local keepalive teardown to work.
      response.reject(new TypeError('Failed to fetch'));
      await result;
      if (method === 'deactivate' && keepalive)
        expect(client.isActive()).toBe(false);
      client.deactivateInternal();
    },
  );

  it('survives connect’s async interceptor chain', async () => {
    const seen: Array<{ keepalive?: boolean; marker: string | null }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: unknown, init: RequestInit) => {
        seen.push({
          keepalive: init.keepalive,
          marker: new Headers(init.headers).get('x-yorkie-keepalive'),
        });
        return new Response('{}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    // A real transport, so the request goes through the auth and metric
    // interceptors — both async — before the fetch that reads the flag.
    const client: any = new yorkie.Client({
      rpcAddr: 'http://localhost',
      apiKey,
      key: clientKey,
      deactivateOnUnload: false,
    });
    client.id = 'id-1';
    client.actorID = 'id-1';
    client.status = ClientStatus.Activated;

    await client.deactivate({ keepalive: true });
    // The send is fire-and-forget; let the interceptor chain drain.
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    expect(seen).toHaveLength(1);
    expect(seen[0].keepalive).toBe(true);
    // The marker is stripped before the request leaves.
    expect(seen[0].marker).toBe(null);
  });
});

describe('independent lifecycle review', () => {
  it('late keepalive detach must not detach the replacement attachment', async () => {
    const response = deferred<any>();
    const sent = deferred<any>();
    const client: any = makeClient(async () => ({}), {
      attachDocument: vi.fn(async (req: any) =>
        attachResponse('late-detach', req.changePack),
      ),
      detachDocument: vi.fn((req: any) => {
        sent.resolve(req);
        return response.promise;
      }),
    });
    await client.activate();
    const doc = new Document('late-detach');
    await client.attach(doc, { syncMode: SyncMode.Manual });
    const detaching = client.detach(doc, { keepalive: true });
    const req = await sent.promise;
    await client.deactivate({ keepalive: true });
    await client.activate();
    await client.attach(doc, { syncMode: SyncMode.Manual });
    response.resolve(attachResponse('late-detach', req.changePack));
    await detaching;
    expect(client.isActive()).toBe(true);
    expect(client.has(doc.getKey())).toBe(true);
    expect(doc.getStatus()).toBe(DocStatus.Attached);
  });
  it('late presence-base fallback must not resend an abandoned attach', async () => {
    const response = deferred<any>();
    const sent = deferred<void>();
    const rpc = vi.fn((req: any) => {
      if (rpc.mock.calls.length === 1) {
        sent.resolve();
        return response.promise;
      }
      return Promise.resolve(attachResponse('retry-attach', req.changePack));
    });
    const client: any = makeClient(async () => ({}), { attachDocument: rpc });
    await client.activate();
    const doc = new Document('retry-attach');
    const attaching = client
      .attach(doc, { syncMode: SyncMode.Manual })
      .catch(() => undefined);
    await sent.promise;
    await client.deactivate({ keepalive: true });
    const info = create(ErrorInfoSchema, {
      metadata: { code: Code.ErrPresenceBaseUnavailable },
    });
    response.reject(
      new ConnectError(
        'no presence base',
        ConnectCode.FailedPrecondition,
        undefined,
        [{ desc: ErrorInfoSchema, value: info }],
      ),
    );
    await attaching;
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

it('status subscriber teardown cannot leave an attached document behind', async () => {
  const client: any = makeClient(async () => ({}), {
    attachDocument: vi.fn(async (req: any) =>
      attachResponse('reentrant', req.changePack),
    ),
  });
  await client.activate();
  const doc = new Document('reentrant');
  doc.subscribe('status', (event: any) => {
    if (
      event.type === 'status-changed' &&
      event.value.status === DocStatus.Attached
    ) {
      void client.deactivate({ keepalive: true });
    }
  });
  await client
    .attach(doc, { syncMode: SyncMode.Manual })
    .catch(() => undefined);
  expect(client.isActive()).toBe(false);
  expect(client.has(doc.getKey())).toBe(false);
  expect(doc.getStatus()).toBe(DocStatus.Detached);
});

it('old push-pull success must not remove a reattached document', async () => {
  const response = deferred<any>();
  const sent = deferred<any>();
  const client: any = makeClient(async () => ({}), {
    attachDocument: vi.fn(async (req: any) =>
      attachResponse('slow-doc', req.changePack),
    ),
    pushPullChanges: vi.fn((req: any) => {
      sent.resolve(req);
      return response.promise;
    }),
    refreshChannel: vi.fn(async () => {
      throw new ConnectError('invalid', ConnectCode.InvalidArgument);
    }),
  });
  await client.activate();
  const doc = new Document<{ n: number }>('slow-doc');
  await client.attach(doc, { syncMode: SyncMode.Manual });
  const oldAttachment = client.attachmentMap.get(doc.getKey());
  oldAttachment.syncMode = SyncMode.Realtime;
  doc.update((r) => {
    r.n = 1;
  });
  await client.attachChannel(new yorkie.Channel('failure'));
  Object.getPrototypeOf(client).runSyncLoop.call(client);
  const req = await sent.promise;
  const pending = oldAttachment.waitForSyncComplete().catch(() => undefined);
  await client.enqueueTask(async () => undefined);
  await client.deactivate({ keepalive: true });
  await client.activate();
  await client.attach(doc, { syncMode: SyncMode.Manual });
  const res = attachResponse('slow-doc', req.changePack);
  res.changePack!.isRemoved = true;
  response.resolve(res);
  await pending;
  expect(client.isActive()).toBe(true);
  expect(client.has(doc.getKey())).toBe(true);
  expect(doc.getStatus()).toBe(DocStatus.Attached);
});

describe('review follow-up watch cancellation', () => {
  it.each([true, false])(
    'aborts a pending Watch (transport reacts: %s)',
    async (reacts) => {
      const entered = deferred<void>();
      const stopped = deferred<void>();
      let signal: AbortSignal | undefined;
      const client: any = makeClient(async () => ({}), {
        attachDocument: vi.fn(async (req: any) =>
          attachResponse('pending-watch', req.changePack),
        ),
        watch: (_req: unknown, opts: { signal: AbortSignal }) => {
          signal = opts.signal;
          if (reacts) {
            signal.addEventListener('abort', () => stopped.resolve(), {
              once: true,
            });
          }
          entered.resolve();
          return {
            [Symbol.asyncIterator]() {
              return {
                async next() {
                  await stopped.promise;
                  throw new ConnectError('aborted', ConnectCode.Canceled);
                },
              };
            },
          };
        },
      });
      await client.activate();
      const doc = new Document('pending-watch');
      const attached = client.attach(doc).catch((err: unknown) => err);
      await entered.promise;
      await client.deactivate({ keepalive: true });
      try {
        expect(signal!.aborted).toBe(true);
        expect((await attached).code).toBe(Code.ErrClientNotActivated);
      } finally {
        stopped.resolve();
        await attached;
      }
    },
  );
});

describe('remove lifecycle ownership', () => {
  it('ignores remove success after teardown and permits public reattachment', async () => {
    const sent = deferred<void>();
    const response = deferred<unknown>();
    const client: any = makeClient(async () => ({}), {
      attachDocument: vi.fn(async (req: any) =>
        attachResponse('remove-response', req.changePack),
      ),
      removeDocument: vi.fn(() => {
        sent.resolve();
        return response.promise;
      }),
    });
    await client.activate();
    const doc = new Document('remove-response');
    await client.attach(doc, { syncMode: SyncMode.Manual });
    const removing = client.remove(doc);
    await sent.promise;
    await client.deactivate({ keepalive: true });
    const activating = client.activate();
    response.resolve({
      changePack: create(ChangePackSchema, {
        documentKey: doc.getKey(),
        isRemoved: true,
        checkpoint: create(CheckpointSchema),
      }),
    });
    await removing;
    await activating;
    expect(doc.getStatus()).toBe(DocStatus.Detached);
    await client.attach(doc, { syncMode: SyncMode.Manual });
    expect(doc.getStatus()).toBe(DocStatus.Attached);
    expect(client.has(doc.getKey())).toBe(true);
    await client.deactivate({ keepalive: true });
  });

  it('does not send a queued remove after teardown', async () => {
    const removeDocument = vi.fn();
    const client: any = makeClient(async () => ({}), { removeDocument });
    await client.activate();
    const doc = new Document('queued-remove');
    attachLocally(client, doc);
    const gate = deferred<void>();
    void client.enqueueTask(() => gate.promise);
    const removing = client.remove(doc);
    await client.deactivate({ keepalive: true });
    gate.resolve();
    await removing;
    expect(removeDocument).not.toHaveBeenCalled();
  });
});
