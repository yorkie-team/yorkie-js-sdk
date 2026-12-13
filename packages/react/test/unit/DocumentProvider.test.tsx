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
  activate: ReturnType<typeof vi.fn>;
  deactivate: ReturnType<typeof vi.fn>;
  isActive: () => boolean;
  attach: ReturnType<typeof vi.fn>;
  detach: ReturnType<typeof vi.fn>;
  has: ReturnType<typeof vi.fn>;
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
 */
function makeClient(): MockClient {
  const attached = new Set<string>();
  let active = false;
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
    }),
    isActive: () => active,
    attach: vi.fn(async (doc: MockDoc) => {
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

/**
 * `DocProbe` records what `useDocument` exposes on each render.
 */
function DocProbe() {
  docState = useDocument();
  return null;
}

/**
 * `attachedKeys` lists the keys of the documents `client` was asked to attach.
 */
function attachedKeys(client: MockClient) {
  return client.attach.mock.calls.map(([doc]) => (doc as MockDoc).key);
}

let client: MockClient;

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
  mocks.docs.length = 0;
  mocks.clients.length = 0;
  mocks.activateFailures = 0;
  mocks.attachFailures = 0;
  client = makeClient();
  mocks.yorkie = {
    client,
    loading: false,
    error: undefined,
    retry: vi.fn(),
  };
  docState = undefined;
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
