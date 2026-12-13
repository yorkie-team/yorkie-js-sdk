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

// How `DocumentProvider` recovers from a failed attach (yorkie-js-sdk#1594):
// transient failures are retried with backoff, other failures wait for
// `retry()`, and an attach never outlives the effect run that started it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Mock } from 'vitest';
import { act, render } from '@testing-library/react';
import { Code, SyncMode, YorkieError } from '@yorkie-js/sdk';
import { YorkieProvider } from '../../src/YorkieProvider';
import { DocumentProvider, useDocument } from '../../src/DocumentProvider';

type MockDoc = {
  key: string;
  subscribe: ReturnType<typeof vi.fn>;
  getRoot: ReturnType<typeof vi.fn>;
  getPresences: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
};

type MockClient = {
  activate: Mock<() => Promise<void>>;
  deactivate: Mock<() => Promise<void>>;
  isActive: () => boolean;
  attach: Mock<(doc: MockDoc) => Promise<void>>;
  detach: Mock<(doc: MockDoc) => Promise<void>>;
  has: Mock<(key: string) => boolean>;
};

type YorkieState = {
  client: MockClient | undefined;
  loading: boolean;
  error: Error | undefined;
  retry: () => void;
};

const mocks = vi.hoisted(() => ({
  docs: [] as Array<MockDoc>,
  clients: [] as Array<MockClient>,
  // How many upcoming `activate()` calls of a `Client` the SDK mock builds
  // reject before the calls start succeeding.
  activateFailures: 0,
  // Likewise for `attach()`, across every client.
  attachFailures: 0,
  // When set, `useYorkie` returns this instead of reading `YorkieProvider`.
  yorkie: undefined as YorkieState | undefined,
}));

/**
 * `makeClient` builds a client mock whose `has` reflects what it attached.
 * Like the real client, it refuses an attach while it is not active and a
 * second attach of a key it holds, and deactivating it lets go of every key.
 */
function makeClient(active = false): MockClient {
  const attached = new Set<string>();
  return {
    activate: vi.fn(async () => {
      if (mocks.activateFailures > 0) {
        mocks.activateFailures--;
        throw new Error('transient activate failure');
      }
      active = true;
    }),
    deactivate: vi.fn(async () => {
      active = false;
      attached.clear();
    }),
    isActive: () => active,
    attach: vi.fn(async (doc: MockDoc) => {
      if (!active) {
        throw new YorkieError(Code.ErrClientNotActivated, 'not active');
      }
      if (attached.has(doc.key)) {
        throw new YorkieError(
          Code.ErrAlreadyAttached,
          `${doc.key} is already attached`,
        );
      }
      if (mocks.attachFailures > 0) {
        mocks.attachFailures--;
        throw new Error('transient attach failure');
      }
      attached.add(doc.key);
    }),
    detach: vi.fn(async (doc: MockDoc) => {
      attached.delete(doc.key);
    }),
    has: vi.fn((key: string) => attached.has(key)),
  };
}

vi.mock('@yorkie-js/sdk', async () => {
  const actual =
    await vi.importActual<typeof import('@yorkie-js/sdk')>('@yorkie-js/sdk');
  return {
    isRetryableError: actual.isRetryableError,
    YorkieError: actual.YorkieError,
    Code: actual.Code,
    SyncMode: actual.SyncMode,
    teardownDevtools: vi.fn(),
    StreamConnectionStatus: {
      Connected: 'connected',
      Disconnected: 'disconnected',
    },
    Document: vi.fn(
      class {
        constructor(key: string) {
          const doc: MockDoc = {
            key,
            subscribe: vi.fn(() => () => {}),
            getRoot: vi.fn(() => ({})),
            getPresences: vi.fn(() => []),
            update: vi.fn(),
          };
          mocks.docs.push(doc);
          return doc;
        }
      },
    ),
    Client: vi.fn(function MockClient() {
      const client = makeClient();
      mocks.clients.push(client);
      return client;
    }),
  };
});

vi.mock('../../src/YorkieProvider', async () => {
  const actual = await vi.importActual<
    typeof import('../../src/YorkieProvider')
  >('../../src/YorkieProvider');
  return {
    ...actual,
    // A test either sets `mocks.yorkie` for its whole run or never, so the
    // hook below is called on every render or on none.
    useYorkie: () => mocks.yorkie ?? actual.useYorkie(),
  };
});

/**
 * `deferred` returns a promise with its `resolve` and `reject` exposed.
 */
function deferred() {
  let resolve!: () => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * `flush` lets pending promises, React updates and timers up to `ms` run.
 */
async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

// Longer than any backoff: retries cap at 30s.
const RecoveryWindowMs = 60_000;

const transient = () => new Error('network down');
const permanent = () =>
  new YorkieError(Code.ErrPermissionDenied, 'permission denied');

let docState: ReturnType<typeof useDocument> | undefined;
// Every `error` a `DocProbe` rendered, in order.
const errorsSeen: Array<Error | undefined> = [];

/**
 * `DocProbe` records what `useDocument` exposes on each render.
 */
function DocProbe() {
  docState = useDocument();
  errorsSeen.push(docState.error);
  return null;
}

/**
 * `attachedKeys` lists the keys of the documents `client` was asked to attach.
 */
function attachedKeys(client: MockClient) {
  return client.attach.mock.calls.map(([doc]) => (doc as MockDoc).key);
}

let client: MockClient;

/**
 * `provide` makes `useYorkie` return `yorkie` from the next render on.
 */
function provide(yorkie: Partial<YorkieState>) {
  mocks.yorkie = {
    client,
    loading: false,
    error: undefined,
    retry: vi.fn(),
    ...yorkie,
  };
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
  mocks.docs.length = 0;
  mocks.clients.length = 0;
  mocks.activateFailures = 0;
  mocks.attachFailures = 0;
  client = makeClient(true);
  mocks.yorkie = {
    client,
    loading: false,
    error: undefined,
    retry: vi.fn(),
  };
  docState = undefined;
  errorsSeen.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('DocumentProvider attach recovery', () => {
  it('retries a transient attach failure with a new Document', async () => {
    client.attach.mockRejectedValueOnce(transient());
    render(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();

    expect(client.attach).toHaveBeenCalledTimes(1);
    expect(docState?.error?.message).toBe('network down');
    expect(docState?.doc).toBeUndefined();

    // The next attempt is in flight: the error stays and `loading` stays
    // false, so the UI does not flicker back to a spinner.
    const pending = deferred();
    client.attach.mockImplementationOnce(() => pending.promise);
    await flush(RecoveryWindowMs);
    expect(client.attach).toHaveBeenCalledTimes(2);
    expect(docState?.error?.message).toBe('network down');
    expect(docState?.loading).toBe(false);

    pending.resolve();
    await flush();

    expect(client.attach).toHaveBeenCalledTimes(2);
    expect(client.attach.mock.calls[1][0]).not.toBe(
      client.attach.mock.calls[0][0],
    );
    expect(docState?.error).toBeUndefined();
    expect(docState?.loading).toBe(false);
    expect(docState?.doc).toBe(client.attach.mock.calls[1][0]);
  });

  it('stops on a non-retryable error until retry() is called', async () => {
    client.attach.mockRejectedValueOnce(permanent());
    render(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush(RecoveryWindowMs);

    expect(client.attach).toHaveBeenCalledTimes(1);
    expect(docState?.error).toBeInstanceOf(YorkieError);

    const retry = docState!.retry;
    act(() => retry());
    await flush();

    expect(client.attach).toHaveBeenCalledTimes(2);
    expect(docState?.error).toBeUndefined();
    expect(docState?.doc).toBeDefined();
    // `retry` is the same function for the life of the provider.
    expect(docState?.retry).toBe(retry);
  });

  it('starts the new key clean when retry() and a key change batch together', async () => {
    client.attach.mockRejectedValueOnce(permanent());
    const { rerender } = render(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush(RecoveryWindowMs);
    expect(docState?.error).toBeInstanceOf(YorkieError);

    const pending = deferred();
    client.attach.mockImplementationOnce(async () => {
      await pending.promise;
    });
    // One event handler: React batches both into one render.
    act(() => {
      docState!.retry();
      rerender(
        <DocumentProvider docKey="doc-2">
          <DocProbe />
        </DocumentProvider>,
      );
    });
    await flush();

    // doc-2 is attaching: doc-1's error does not belong to it.
    expect(attachedKeys(client)).toEqual(['doc-1', 'doc-2']);
    expect(docState?.loading).toBe(true);
    expect(docState?.error).toBeUndefined();

    pending.resolve();
    await flush();
    expect((docState?.doc as unknown as MockDoc).key).toBe('doc-2');
  });

  it('stops retrying once unmounted during the backoff', async () => {
    client.attach.mockRejectedValue(transient());
    const { unmount } = render(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();
    expect(client.attach).toHaveBeenCalledTimes(1);

    unmount();
    await flush(RecoveryWindowMs);

    expect(client.attach).toHaveBeenCalledTimes(1);
  });

  it('attaches only the new key when docKey changes during the backoff', async () => {
    client.attach.mockRejectedValueOnce(transient());
    const { rerender } = render(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();
    expect(docState?.error).toBeDefined();

    rerender(
      <DocumentProvider docKey="doc-2">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush(RecoveryWindowMs);

    expect(attachedKeys(client)).toEqual(['doc-1', 'doc-2']);
    expect(docState?.error).toBeUndefined();
    expect((docState?.doc as unknown as MockDoc).key).toBe('doc-2');
  });

  it('detaches an attach that lands after unmount', async () => {
    const pending = deferred();
    client.attach.mockImplementationOnce(async (doc: MockDoc) => {
      await pending.promise;
      client.has.mockImplementation((key: string) => key === doc.key);
    });
    const { unmount } = render(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();
    expect(client.attach).toHaveBeenCalledTimes(1);
    const seen = docState;

    unmount();
    expect(client.detach).not.toHaveBeenCalled();

    pending.resolve();
    await flush();

    expect(client.detach).toHaveBeenCalledWith(mocks.docs[0]);
    // The store was not given the document after the provider went away.
    expect(docState).toBe(seen);
    expect(docState?.doc).toBeUndefined();
  });

  it('waits for the previous attach of the same key before attaching again', async () => {
    const pending = deferred();
    client.attach.mockImplementationOnce(async (doc: MockDoc) => {
      await pending.promise;
      client.has.mockImplementation((key: string) => key === doc.key);
    });
    const { rerender } = render(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();

    rerender(
      <DocumentProvider docKey="doc-1" syncMode={SyncMode.RealtimePushOnly}>
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();
    // Attaching again now would be refused with `ErrAlreadyAttached`.
    expect(client.attach).toHaveBeenCalledTimes(1);

    client.detach.mockImplementationOnce(async () => {
      client.has.mockImplementation(() => false);
    });
    pending.resolve();
    await flush();

    expect(client.detach).toHaveBeenCalledWith(mocks.docs[0]);
    expect(client.attach).toHaveBeenCalledTimes(2);
    expect(client.detach.mock.invocationCallOrder[0]).toBeLessThan(
      client.attach.mock.invocationCallOrder[1],
    );
    expect(docState?.doc).toBe(mocks.docs[1]);
    expect(docState?.error).toBeUndefined();
  });

  it('waits for the detach of a key that comes back after another key', async () => {
    const { rerender } = render(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();
    expect(docState?.doc).toBe(mocks.docs[0]);

    // The detach of doc-1 takes a round trip that outlasts two key changes.
    const slow = deferred();
    const detachNow = client.detach.getMockImplementation()!;
    client.detach.mockImplementationOnce(async (doc: MockDoc) => {
      await slow.promise;
      return detachNow(doc);
    });
    rerender(
      <DocumentProvider docKey="doc-2">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();
    rerender(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();
    // Attaching doc-1 now would be refused with `ErrAlreadyAttached`.
    expect(attachedKeys(client)).toEqual(['doc-1', 'doc-2']);

    slow.resolve();
    await flush();

    expect(attachedKeys(client)).toEqual(['doc-1', 'doc-2', 'doc-1']);
    expect(docState?.error).toBeUndefined();
    expect((docState?.doc as unknown as MockDoc).key).toBe('doc-1');
  });

  it('waits for the detach of the provider it replaces for the same key', async () => {
    const slow = deferred();
    const detachNow = client.detach.getMockImplementation()!;
    client.detach.mockImplementationOnce(async (doc: MockDoc) => {
      await slow.promise;
      return detachNow(doc);
    });
    const first = render(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();
    first.unmount();

    render(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();
    expect(client.attach).toHaveBeenCalledTimes(1);

    slow.resolve();
    await flush();

    expect(client.attach).toHaveBeenCalledTimes(2);
    expect(docState?.error).toBeUndefined();
    expect(docState?.doc).toBe(mocks.docs[1]);
  });

  it('stays quiet when the client goes away in the render that changes the key', async () => {
    const { rerender } = render(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();
    const seen: Array<Error | undefined> = [];
    const probe = () => {
      seen.push(docState?.error);
    };

    // One render changes the client and the key. The provider has torn the
    // old client down by the time the document's effect runs, but this
    // render still names it: the provider's own update comes next.
    await client.deactivate();
    rerender(
      <DocumentProvider docKey="doc-2">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();
    probe();
    expect(attachedKeys(client)).toEqual(['doc-1', 'doc-2']);

    provide({ loading: true });
    rerender(
      <DocumentProvider docKey="doc-2">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();
    probe();
    expect(docState?.loading).toBe(true);

    const next = makeClient(true);
    provide({ client: next });
    rerender(
      <DocumentProvider docKey="doc-2">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush(RecoveryWindowMs);
    probe();

    expect(seen).toEqual([undefined, undefined, undefined]);
    expect(attachedKeys(next)).toEqual(['doc-2']);
    // The refused attach was not retried on the old client.
    expect(attachedKeys(client)).toEqual(['doc-1', 'doc-2']);
    expect(docState?.doc).toBe(mocks.docs[2]);
  });

  it('stays quiet when the client goes away while the attach is in flight', async () => {
    const pending = deferred();
    client.attach.mockImplementationOnce(async () => {
      await pending.promise;
      throw new YorkieError(Code.ErrClientNotActivated, 'lost its session');
    });
    const { rerender } = render(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();

    // The provider's deferred deactivate lands before its next render.
    await client.deactivate();
    pending.resolve();
    await flush();
    expect(docState?.error).toBeUndefined();

    const next = makeClient(true);
    provide({ client: next });
    rerender(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush(RecoveryWindowMs);

    expect(docState?.error).toBeUndefined();
    expect(attachedKeys(next)).toEqual(['doc-1']);
    expect(docState?.doc).toBe(mocks.docs[1]);
  });

  it('reports a gone client once no new client comes', async () => {
    await client.deactivate();
    render(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();
    expect(docState?.error).toBeUndefined();
    expect(docState?.loading).toBe(true);

    await flush(RecoveryWindowMs);

    expect(client.attach).toHaveBeenCalledTimes(1);
    expect(docState?.loading).toBe(false);
    expect((docState?.error as YorkieError).code).toBe(
      Code.ErrClientNotActivated,
    );
  });

  it('clears an attach error once the next client is loading', async () => {
    client.attach.mockRejectedValueOnce(permanent());
    const { rerender } = render(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();
    expect(docState?.error).toBeInstanceOf(YorkieError);

    provide({ loading: true });
    rerender(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();

    expect(docState?.loading).toBe(true);
    expect(docState?.error).toBeUndefined();
  });

  it('shows the client error and attaches once the client recovers', async () => {
    const clientError = new Error('activate failed');
    const clientRetry = vi.fn();
    mocks.yorkie = {
      client: undefined,
      loading: false,
      error: clientError,
      retry: clientRetry,
    };
    const { rerender } = render(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();

    expect(docState?.error).toBe(clientError);
    expect(client.attach).not.toHaveBeenCalled();

    // The document's `retry` hands the failure to the client.
    act(() => docState!.retry());
    expect(clientRetry).toHaveBeenCalledTimes(1);

    mocks.yorkie = {
      client,
      loading: false,
      error: undefined,
      retry: clientRetry,
    };
    rerender(
      <DocumentProvider docKey="doc-1">
        <DocProbe />
      </DocumentProvider>,
    );
    await flush();

    expect(client.attach).toHaveBeenCalledTimes(1);
    expect(docState?.error).toBeUndefined();
    expect(docState?.doc).toBeDefined();
  });
});

describe('DocumentProvider under YorkieProvider', () => {
  beforeEach(() => {
    mocks.yorkie = undefined;
  });

  it('attaches once a transient activate failure recovers', async () => {
    mocks.activateFailures = 1;
    render(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost">
        <DocumentProvider docKey="doc-1">
          <DocProbe />
        </DocumentProvider>
      </YorkieProvider>,
    );
    await flush();
    expect(docState?.error?.message).toBe('transient activate failure');

    await flush(RecoveryWindowMs);

    expect(docState?.error).toBeUndefined();
    expect(docState?.doc).toBeDefined();
  });

  it('moves to the next client when it and docKey change in one render', async () => {
    const tree = (clientKey: string, docKey: string) => (
      <YorkieProvider
        apiKey="k"
        rpcAddr="http://localhost"
        clientKey={clientKey}
      >
        <DocumentProvider docKey={docKey}>
          <DocProbe />
        </DocumentProvider>
      </YorkieProvider>
    );
    const { rerender } = render(tree('a', 'doc-1'));
    await flush();
    const [first] = mocks.clients;
    expect(attachedKeys(first)).toEqual(['doc-1']);
    errorsSeen.length = 0;

    rerender(tree('b', 'doc-2'));
    await flush(RecoveryWindowMs);

    const second = mocks.clients[1];
    expect(errorsSeen.filter(Boolean)).toEqual([]);
    expect(first.isActive()).toBe(false);
    expect(attachedKeys(second)).toEqual(['doc-2']);
    expect(docState?.doc).toBe(second.attach.mock.calls[0][0]);
  });

  it('recovers when attach() rejects once', async () => {
    mocks.attachFailures = 1;
    render(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost">
        <DocumentProvider docKey="doc-1">
          <DocProbe />
        </DocumentProvider>
      </YorkieProvider>,
    );
    await flush();
    // Sanity: the client activated and the first attach did fail.
    const [created] = mocks.clients;
    expect(created?.isActive()).toBe(true);
    expect(created.attach).toHaveBeenCalledTimes(1);
    expect(docState?.error?.message).toBe('transient attach failure');

    await flush(RecoveryWindowMs);

    expect(created.attach).toHaveBeenCalledTimes(2);
    expect(docState?.error).toBeUndefined();
    expect(docState?.doc).toBeDefined();
  });
});
