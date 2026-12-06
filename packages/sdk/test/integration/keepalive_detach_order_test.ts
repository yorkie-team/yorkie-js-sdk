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

// How a page that leaves with `deactivate({ keepalive: true })` keeps its last
// local change.
//
// `DeactivateClient` carries no changes, and the server refuses a
// `DetachDocument` that lands after it. So when a document holds operations
// the server has not acknowledged, the client detaches every document with
// `keepalive` first, carrying those operations, and sends `DeactivateClient`
// once the detaches are answered. Local teardown never waits.
//
// Each case: c1 makes a change it has not pushed yet (Manual sync mode), then
// leaves the way the case describes. A fresh client then attaches the same
// document and reads what the server kept.

import { describe, it, expect } from 'vitest';
import { ConnectError, Code as ConnectCode } from '@connectrpc/connect';
import yorkie, { SyncMode } from '@yorkie-js/sdk/src/yorkie';
import { Client } from '@yorkie-js/sdk/src/client/client';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { PresenceChangeType } from '@yorkie-js/sdk/src/document/presence/change';
import {
  testRPCAddr,
  toDocKey,
} from '@yorkie-js/sdk/test/integration/integration_helper';

type Root = { input?: string; list?: Array<string> };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const never = () => new Promise<never>(() => {});

/**
 * `waitUntil` polls `cond` until it holds, failing after `timeout` ms.
 */
async function waitUntil(cond: () => boolean, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('waitUntil: timed out');
    await sleep(20);
  }
}

/**
 * `eventually` reads with `read` until it returns `expected`, and returns the
 * last value read. Server-side deactivation runs after its response, so what
 * it clears shows up a little later.
 */
async function eventually<T>(
  read: () => Promise<T>,
  expected: T,
  timeout = 5000,
): Promise<T> {
  const deadline = Date.now() + timeout;
  let value = await read();
  while (value !== expected && Date.now() < deadline) {
    await sleep(50);
    value = await read();
  }
  return value;
}

/**
 * `countRPC` wraps `rpcClient` methods so a case can see which RPCs the client
 * issued, in order, and when each was answered. `docs` lists the document
 * IDs of the detaches in the order they left.
 */
function countRPC(client: Client) {
  const rpc = (client as any).rpcClient;
  const calls: Array<string> = [];
  const docs: Array<string> = [];
  for (const name of [
    'detachDocument',
    'deactivateClient',
    'pushPullChanges',
  ]) {
    const orig = rpc[name].bind(rpc);
    rpc[name] = (...args: Array<any>) => {
      calls.push(name);
      if (name === 'detachDocument') docs.push(args[0].documentId);
      const res = orig(...args);
      res.then(
        () => calls.push(`${name}:done`),
        () => calls.push(`${name}:failed`),
      );
      return res;
    };
  }
  return { calls, docs };
}

/**
 * `setup` activates c1, attaches `key`, and makes one change it has not
 * pushed yet — the "typed just before leaving" state. `stub` can replace RPCs
 * before they are counted.
 */
async function setup(key: string, stub?: (rpc: any) => void) {
  const c1 = new yorkie.Client({ rpcAddr: testRPCAddr });
  await c1.activate();
  const d1 = new yorkie.Document<Root>(key);
  await c1.attach(d1, { syncMode: SyncMode.Manual });
  d1.update((r) => (r.input = 'typed-before-leaving'));
  stub?.((c1 as any).rpcClient);
  const { calls, docs } = countRPC(c1);
  return { c1, d1, calls, docs };
}

/**
 * `readFromServer` attaches `key` with a fresh client and returns what the
 * server kept.
 */
async function readFromServer(key: string): Promise<string | undefined> {
  const c2 = new yorkie.Client({ rpcAddr: testRPCAddr });
  await c2.activate();
  const d2 = new yorkie.Document<Root>(key);
  await c2.attach(d2, { syncMode: SyncMode.Manual });
  const value = d2.getRoot().input;
  await c2.deactivate();
  return value;
}

/**
 * `readRootFromServer` attaches `key` with a fresh client and returns the whole
 * root the server kept, for a case that has to see how many times a change was
 * applied rather than only its final value.
 */
async function readRootFromServer(key: string): Promise<Root> {
  const c2 = new yorkie.Client({ rpcAddr: testRPCAddr });
  await c2.activate();
  const d2 = new yorkie.Document<Root>(key);
  await c2.attach(d2, { syncMode: SyncMode.Manual });
  const root = d2.getRoot();
  const value = {
    input: root.input,
    list: root.list ? [...root.list] : undefined,
  };
  await c2.deactivate();
  return value;
}

/**
 * `storedPresenceOf` attaches `key` with a fresh client and returns the
 * presence the document itself holds for `actor`, online or not.
 */
async function storedPresenceOf(key: string, actor: string) {
  const c = new yorkie.Client({ rpcAddr: testRPCAddr });
  await c.activate();
  const d = new yorkie.Document<Root>(key);
  await c.attach(d, { syncMode: SyncMode.Manual });
  const p = d.getPresenceForTest(actor);
  await c.deactivate();
  return p;
}

const leftInOrder = [
  'detachDocument',
  'detachDocument:done',
  'deactivateClient',
  'deactivateClient:done',
];

describe('keepalive deactivate flushes the last change', () => {
  it('deactivate alone: detaches the dirty document first, then deactivates', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const { c1, calls } = await setup(key);

    await c1.deactivate({ keepalive: true });
    // Local teardown does not wait for any response.
    expect(c1.isActive()).toBe(false);

    await waitUntil(() => calls.includes('deactivateClient:done'));
    expect(calls).toEqual(leftInOrder);
    expect(await readFromServer(key)).toBe('typed-before-leaving');
  });

  it('deactivate alone, 30 times in a row: no change is lost', async ({
    task,
  }) => {
    let kept = 0;
    for (let i = 0; i < 30; i++) {
      const key = toDocKey(`${Date.now()}-${i}-${task.name}`);
      const { c1, calls } = await setup(key);
      await c1.deactivate({ keepalive: true });
      await waitUntil(() => calls.includes('deactivateClient:done'));
      if ((await readFromServer(key)) === 'typed-before-leaving') kept++;
    }
    expect(kept).toBe(30);
  }, 60_000);

  it('nothing unpushed: only DeactivateClient, sent at once', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const { c1, d1, calls } = await setup(key);
    await c1.sync(d1);
    calls.length = 0;

    await c1.deactivate({ keepalive: true });
    expect(calls).toEqual(['deactivateClient']);
  });

  it('same-turn detach + deactivate: one detach, deactivate after it', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const { c1, d1, calls } = await setup(key);

    void c1.detach(d1, { keepalive: true }).catch(() => {});
    void c1.deactivate({ keepalive: true });

    await waitUntil(() => calls.includes('deactivateClient:done'));
    await sleep(100);
    expect(calls).toEqual(leftInOrder);
    expect(await readFromServer(key)).toBe('typed-before-leaving');
  });

  it('chained detach then deactivate still works', async ({ task }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const { c1, d1, calls } = await setup(key);

    void c1
      .detach(d1, { keepalive: true })
      .catch(() => {})
      .finally(() => void c1.deactivate({ keepalive: true }));

    await waitUntil(() => calls.includes('deactivateClient:done'));
    expect(calls).toEqual(leftInOrder);
    expect(await readFromServer(key)).toBe('typed-before-leaving');
  });

  it('React-style: queued detach + keepalive deactivate in one commit', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const { c1, d1, calls } = await setup(key);

    // DocumentProvider cleanup, then YorkieProvider cleanup.
    void c1.detach(d1).catch(() => {});
    void c1.deactivate({ keepalive: true });

    await waitUntil(() => calls.includes('deactivateClient:done'));
    await sleep(100);
    expect(calls).toEqual(leftInOrder);
    expect(await readFromServer(key)).toBe('typed-before-leaving');
  });

  it('a PushPull that never answers does not hold the detach back', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const { c1, d1, calls } = await setup(key, (rpc) => {
      rpc.pushPullChanges = never;
    });

    void c1.sync(d1).catch(() => {});
    await waitUntil(() => calls.includes('pushPullChanges'));
    await c1.deactivate({ keepalive: true });

    await waitUntil(() => calls.includes('deactivateClient:done'));
    expect(calls).toEqual(['pushPullChanges', ...leftInOrder]);
    expect(await readFromServer(key)).toBe('typed-before-leaving');
  });

  it('a PushPull the server took but never answered: no double apply', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const c1 = new yorkie.Client({ rpcAddr: testRPCAddr });
    await c1.activate();
    const d1 = new yorkie.Document<Root>(key);
    await c1.attach(d1, { syncMode: SyncMode.Manual });
    // A base the unpushed change appends to, acknowledged by the server.
    d1.update((r) => (r.list = []));
    await c1.sync(d1);

    // An append, not a set: a set written twice leaves the same value, so it
    // cannot tell a second apply from the first. Two entries can.
    d1.update((r) => {
      r.input = 'typed-before-leaving';
      r.list!.push('a');
    });

    let taken = false;
    const rpc = (c1 as any).rpcClient;
    const orig = rpc.pushPullChanges.bind(rpc);
    rpc.pushPullChanges = (...args: Array<any>) => {
      void orig(...args).then(() => (taken = true));
      return never();
    };
    const { calls } = countRPC(c1);

    void c1.sync(d1).catch(() => {});
    await waitUntil(() => taken);
    await c1.deactivate({ keepalive: true });

    await waitUntil(() => calls.includes('deactivateClient:done'));
    expect(calls).toEqual(['pushPullChanges', ...leftInOrder]);
    const root = await readRootFromServer(key);
    expect(root.input).toBe('typed-before-leaving');
    expect(root.list).toEqual(['a']);
  });

  it('a detach whose response never comes (bfcache, page close): teardown at once, DeactivateClient left to housekeeping', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const server: Array<string> = [];
    const { c1, calls } = await setup(key, (rpc) => {
      const orig = rpc.detachDocument.bind(rpc);
      rpc.detachDocument = (...args: Array<any>) => {
        orig(...args).then(
          () => server.push('done'),
          () => server.push('failed'),
        );
        return never();
      };
    });

    await c1.deactivate({ keepalive: true });
    expect(c1.isActive()).toBe(false);

    await waitUntil(() => server.length === 1);
    await sleep(100);
    expect(server).toEqual(['done']);
    expect(calls).toEqual(['detachDocument']);
    expect(await readFromServer(key)).toBe('typed-before-leaving');

    // The page comes back: the same client object activates and attaches again.
    await c1.activate();
    const again = new yorkie.Document<Root>(key);
    await c1.attach(again, { syncMode: SyncMode.Manual });
    expect(again.getRoot().input).toBe('typed-before-leaving');
    await c1.deactivate();
  });

  it('a keepalive detach carries its presence in full, so a lost presence base cannot refuse it', async ({
    task,
  }) => {
    for (const how of ['deactivate', 'detach'] as const) {
      const key = toDocKey(`${Date.now()}-${how}-${task.name}`);
      const c1 = new yorkie.Client({ rpcAddr: testRPCAddr });
      await c1.activate();
      const d1 = new yorkie.Document<Root, { cursor: number }>(key);
      await c1.attach(d1, {
        syncMode: SyncMode.Manual,
        initialPresence: { cursor: 0 },
      });
      // Once the server holds a base, the next presence update is a patch.
      d1.update((_, p) => p.set({ cursor: 1 }));
      await c1.sync(d1);
      d1.update((r, p) => {
        r.input = 'typed-before-leaving';
        p.set({ cursor: 2 });
      });
      expect((d1 as any).hasPendingPresencePatch()).toBe(true);

      const rpc = (c1 as any).rpcClient;
      const orig = rpc.detachDocument.bind(rpc);
      const sent: Array<Promise<unknown>> = [];
      const packs: Array<any> = [];
      rpc.detachDocument = (...args: Array<any>) => {
        packs.push(args[0].changePack);
        const res = orig(...args);
        sent.push(res);
        return res;
      };

      if (how === 'deactivate') {
        await c1.deactivate({ keepalive: true });
      } else {
        await c1.detach(d1, { keepalive: true });
      }
      await Promise.all(sent);

      const types = converter
        .fromChangePack(packs[0])
        .getChanges()
        .map((c) => c.getPresenceChange()?.type);
      expect(types).not.toContain(PresenceChangeType.Patch);
      expect(await readFromServer(key)).toBe('typed-before-leaving');
      if (how === 'detach') await c1.deactivate();
    }
  });
});

describe('standalone keepalive detach, page still alive', () => {
  it('waits for an in-flight PushPull, so remote changes are applied once', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const c2 = new yorkie.Client({ rpcAddr: testRPCAddr });
    await c2.activate();
    const d2 = new yorkie.Document<Root>(key);
    await c2.attach(d2, { syncMode: SyncMode.Manual });
    d2.update((r) => (r.list = []));
    await c2.sync(d2);

    const { c1, d1, calls } = await setup(key, (rpc) => {
      const orig = rpc.pushPullChanges.bind(rpc);
      rpc.pushPullChanges = async (...args: Array<any>) => {
        const res = await orig(...args);
        await sleep(300);
        return res;
      };
    });
    // A remote insert that both the PushPull and the detach could pull.
    d2.update((r) => r.list!.push('remote'));
    await c2.sync(d2);

    void c1.sync(d1).catch(() => {});
    await waitUntil(() => calls.includes('pushPullChanges'));
    const detached = c1.detach(d1, { keepalive: true });

    await detached;
    expect(calls).toEqual([
      'pushPullChanges',
      'pushPullChanges:done',
      'detachDocument',
      'detachDocument:done',
    ]);
    expect(JSON.parse(d1.toJSON()).list).toEqual(['remote']);
    await c1.deactivate();
    await c2.deactivate();
  });

  it('a failed keepalive detach does not stop a later deactivate from detaching', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const { c1, d1, calls } = await setup(key, (rpc) => {
      const orig = rpc.detachDocument.bind(rpc);
      let first = true;
      rpc.detachDocument = (...args: Array<any>) => {
        if (first) {
          first = false;
          return Promise.reject(
            new ConnectError('refused', ConnectCode.Unavailable),
          );
        }
        return orig(...args);
      };
    });

    await expect(c1.detach(d1, { keepalive: true })).rejects.toThrow();
    expect(c1.has(key)).toBe(true);

    // The document is still in use, and the user keeps typing.
    d1.update((r) => (r.input = 'typed-after-the-failure'));
    await c1.deactivate({ keepalive: true });

    await waitUntil(() => calls.includes('deactivateClient:done'));
    expect(calls).toEqual([
      'detachDocument',
      'detachDocument:failed',
      ...leftInOrder,
    ]);
    expect(await readFromServer(key)).toBe('typed-after-the-failure');
  });
});

describe('a keepalive detach the app sent earlier', () => {
  it("is not relied on: if it fails in flight, the deactivate's own detach still saves the change", async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    let fail: (err: unknown) => void = () => {};
    const { c1, d1, calls } = await setup(key, (rpc) => {
      const orig = rpc.detachDocument.bind(rpc);
      let first = true;
      rpc.detachDocument = (...args: Array<any>) => {
        if (first) {
          // The app's own detach: it never reaches the server and fails late.
          first = false;
          return new Promise((_, reject) => (fail = reject));
        }
        return orig(...args);
      };
    });

    void c1.detach(d1, { keepalive: true }).catch(() => {});
    await waitUntil(() => calls.includes('detachDocument'));
    await c1.deactivate({ keepalive: true });
    fail(new ConnectError('down', ConnectCode.Unavailable));

    await waitUntil(() => calls.includes('deactivateClient:done'));
    expect(calls.filter((c) => c === 'detachDocument')).toHaveLength(2);
    expect(calls).toContain('detachDocument:done');
    expect(await readFromServer(key)).toBe('typed-before-leaving');
  });
});

describe('teardown is unconditional', () => {
  it('a document that throws while its detach is built does not stop teardown', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const { c1, calls } = await setup(key);
    const broken = new yorkie.Document<Root>(`${key}-broken`);
    await c1.attach(broken, { syncMode: SyncMode.Manual });
    // The presence clear a detach mints throws synchronously.
    (broken as any).update = () => {
      throw new Error('boom');
    };

    await c1.deactivate({ keepalive: true });
    expect(c1.isActive()).toBe(false);

    await waitUntil(() => calls.includes('deactivateClient:done'));
    expect(await readFromServer(key)).toBe('typed-before-leaving');
  });
});

describe('with a second, clean document attached', () => {
  /**
   * `setupTwo` attaches a clean document, then a dirty one, to c1.
   */
  async function setupTwo(key: string, stub?: (rpc: any) => void) {
    const c1 = new yorkie.Client({ rpcAddr: testRPCAddr });
    await c1.activate();
    const clean = new yorkie.Document<Root>(`${key}-clean`);
    const dirty = new yorkie.Document<Root>(`${key}-dirty`);
    await c1.attach(clean, { syncMode: SyncMode.Manual });
    await c1.attach(dirty, { syncMode: SyncMode.Manual });
    dirty.update((r) => (r.input = 'typed-before-leaving'));
    stub?.((c1 as any).rpcClient);
    const { calls, docs } = countRPC(c1);
    const idOf = (d: { getKey(): string }) =>
      (c1 as any).attachmentMap.get(d.getKey()).resourceID;
    return { c1, dirty, clean, calls, docs, idOf };
  }

  it('detaches both, each exactly once, dirty first, then deactivates', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const { c1, dirty, clean, calls, docs, idOf } = await setupTwo(key);
    const ids = [idOf(dirty), idOf(clean)];

    // The app already detached the dirty one itself in the same turn.
    void c1.detach(dirty, { keepalive: true }).catch(() => {});
    void c1.deactivate({ keepalive: true });

    await waitUntil(() => calls.includes('deactivateClient:done'));
    await sleep(100);
    expect(docs).toEqual(ids);
    expect(calls.filter((c) => c === 'detachDocument:done')).toHaveLength(2);
    expect(calls).not.toContain('detachDocument:failed');
    expect(calls.slice(-2)).toEqual([
      'deactivateClient',
      'deactivateClient:done',
    ]);
    expect(await readFromServer(`${key}-dirty`)).toBe('typed-before-leaving');
  });

  it('page closes before any response: both documents are detached on the server anyway', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const server: Array<string> = [];
    const { c1, calls } = await setupTwo(key, (rpc) => {
      const orig = rpc.detachDocument.bind(rpc);
      rpc.detachDocument = (...args: Array<any>) => {
        orig(...args).then(
          () => server.push('done'),
          () => server.push('failed'),
        );
        return never();
      };
    });

    await c1.deactivate({ keepalive: true });
    await waitUntil(() => server.length === 2);
    await sleep(100);

    // DeactivateClient never leaves, but both detaches reached the server.
    expect(calls).toEqual(['detachDocument', 'detachDocument']);
    expect(server).toEqual(['done', 'done']);
    expect(await readFromServer(`${key}-dirty`)).toBe('typed-before-leaving');
  });

  it('React-style queued detach of the dirty one: no extra request, one presence clear', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const { c1, dirty, calls } = await setupTwo(key);

    void c1.detach(dirty).catch(() => {});
    const queued = (dirty as any).localChanges.length;
    void c1.deactivate({ keepalive: true });
    expect((dirty as any).localChanges.length).toBe(queued);

    await waitUntil(() => calls.includes('deactivateClient:done'));
    await sleep(100);
    expect(calls.filter((c) => c === 'detachDocument')).toHaveLength(2);
    expect(calls).not.toContain('detachDocument:failed');
    expect(await readFromServer(`${key}-dirty`)).toBe('typed-before-leaving');
  });

  it('a document whose writes the server refuses is left to DeactivateClient, which clears its presence', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const { c1, dirty, clean, calls, docs, idOf } = await setupTwo(key);
    const refused = new yorkie.Document<Root, { name: string }>(
      `${key}-refused`,
    );
    await c1.attach(refused, {
      syncMode: SyncMode.Manual,
      initialPresence: { name: 'c1' },
    });
    const actor = refused.getChangeID().getActorID();
    refused.update((r) => (r.input = 'refused-by-the-server'));
    (c1 as any).attachmentMap.get(refused.getKey()).markWriteRejected();
    const ids = [idOf(dirty), idOf(clean)];
    // Control: the presence is stored before leaving.
    expect(await storedPresenceOf(`${key}-refused`, actor)).toEqual({
      name: 'c1',
    });

    await c1.deactivate({ keepalive: true });

    await waitUntil(() => calls.includes('deactivateClient:done'));
    // The client detaches the other two; the refused one is not among them.
    expect(docs).toEqual(ids);
    expect(calls).not.toContain('detachDocument:failed');
    expect(await readFromServer(`${key}-dirty`)).toBe('typed-before-leaving');
    expect(await readFromServer(`${key}-refused`)).toBeUndefined();
    // DeactivateClient detached it on the server, its presence with it.
    expect(
      await eventually(
        () => storedPresenceOf(`${key}-refused`, actor),
        undefined,
      ),
    ).toBeUndefined();
  });

  it('a document whose writes the server refuses does not hold DeactivateClient back', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const { c1, dirty, calls } = await setupTwo(key);
    (c1 as any).attachmentMap.get(dirty.getKey()).markWriteRejected();

    await c1.deactivate({ keepalive: true });
    expect(calls).toEqual(['deactivateClient']);
  });
});

describe('presence-only changes', () => {
  type Presence = { name: string; cursor?: number };

  /**
   * `storedPresence` attaches `key` with a fresh client and returns the
   * presence the document itself holds for `actor`, online or not.
   */
  async function storedPresence(key: string, actor: string) {
    const c = new yorkie.Client({ rpcAddr: testRPCAddr });
    await c.activate();
    const d = new yorkie.Document<Root, Presence>(key);
    await c.attach(d, { syncMode: SyncMode.Manual });
    const p = d.getPresenceForTest(actor);
    await c.deactivate();
    return p;
  }

  /**
   * `setupPresence` activates c1 and attaches `key` with a presence.
   */
  async function setupPresence(key: string, syncMode = SyncMode.Manual) {
    const c1 = new yorkie.Client({ rpcAddr: testRPCAddr });
    await c1.activate();
    const d1 = new yorkie.Document<Root, Presence>(key);
    await c1.attach(d1, { syncMode, initialPresence: { name: 'c1' } });
    const actor = d1.getChangeID().getActorID();
    const { calls } = countRPC(c1);
    return { c1, d1, actor, calls };
  }

  it('React-style leave with nothing but the presence clear: only DeactivateClient, and the server clears the presence', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const { c1, d1, actor, calls } = await setupPresence(key);
    // Control: the presence is stored before leaving.
    expect(await storedPresence(key, actor)).toEqual({ name: 'c1' });

    // DocumentProvider cleanup mints the presence clear, then YorkieProvider
    // cleanup deactivates.
    void c1.detach(d1).catch(() => {});
    expect(d1.hasLocalChanges()).toBe(true);
    expect(d1.hasLocalOperations()).toBe(false);
    void c1.deactivate({ keepalive: true });

    await waitUntil(() => calls.includes('deactivateClient:done'));
    expect(calls).toEqual(['deactivateClient', 'deactivateClient:done']);
    expect(
      await eventually(() => storedPresence(key, actor), undefined),
    ).toBeUndefined();
  });

  it('an unpushed presence update alone: only DeactivateClient', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const { c1, d1, actor, calls } = await setupPresence(key);

    d1.update((_, p) => p.set({ cursor: 42 }));
    expect(d1.hasLocalChanges()).toBe(true);
    await c1.deactivate({ keepalive: true });

    expect(calls).toEqual(['deactivateClient']);
    expect(
      await eventually(() => storedPresence(key, actor), undefined),
    ).toBeUndefined();
  });

  it('a peer stops seeing the presence', async ({ task }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    // c1 has to watch the document to be online for c2 at all.
    const { c1, d1, actor } = await setupPresence(key, SyncMode.Realtime);

    const c2 = new yorkie.Client({ rpcAddr: testRPCAddr });
    await c2.activate();
    const d2 = new yorkie.Document<Root, Presence>(key);
    await c2.attach(d2, { initialPresence: { name: 'c2' } });
    const sees = () => d2.getPresences().some((p) => p.clientID === actor);
    await waitUntil(sees);

    void c1.detach(d1).catch(() => {});
    void c1.deactivate({ keepalive: true });

    await waitUntil(() => !sees());
    await c2.deactivate();
  });

  it('an operation in another document still detaches every document first', async ({
    task,
  }) => {
    const key = toDocKey(`${Date.now()}-${task.name}`);
    const { c1, actor, calls } = await setupPresence(`${key}-a`);
    const other = new yorkie.Document<Root, Presence>(`${key}-b`);
    await c1.attach(other, {
      syncMode: SyncMode.Manual,
      initialPresence: { name: 'c1' },
    });
    calls.length = 0;

    other.update((r) => (r.input = 'typed-before-leaving'));
    await c1.deactivate({ keepalive: true });

    await waitUntil(() => calls.includes('deactivateClient:done'));
    expect(calls.filter((c) => c === 'detachDocument:done')).toHaveLength(2);
    expect(calls.slice(-2)).toEqual([
      'deactivateClient',
      'deactivateClient:done',
    ]);
    expect(await readFromServer(`${key}-b`)).toBe('typed-before-leaving');
    // The presence-only document was detached with the client's own clear.
    expect(await storedPresence(`${key}-a`, actor)).toBeUndefined();
  });
});
