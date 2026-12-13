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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import { StrictMode, useEffect } from 'react';
import type { DocStore, Document } from '@yorkie-js/sdk';
import { Code, YorkieError } from '@yorkie-js/sdk';
import { YorkieProvider, useYorkie } from '../../src/YorkieProvider';

type MockClient = {
  opts: { rpcAddr?: string };
  activate: ReturnType<typeof vi.fn>;
  deactivate: ReturnType<typeof vi.fn>;
  detach: ReturnType<typeof vi.fn>;
  isActive: () => boolean;
};

const mocks = vi.hoisted(() => ({
  clients: [] as Array<MockClient>,
  constructorSpy: vi.fn(),
  activateSpy: vi.fn().mockResolvedValue(undefined),
  deactivateSpy: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@yorkie-js/sdk', async () => {
  // The real classifier, so that the tests below exercise the same split
  // between retryable and fatal errors that apps get. Taken from the public
  // entry: a react test that imports the SDK's source files widens tsc's
  // `rootDir` and empties the package's declaration rollup.
  const actual =
    await vi.importActual<typeof import('@yorkie-js/sdk')>('@yorkie-js/sdk');

  return {
    isRetryableError: actual.isRetryableError,
    YorkieError: actual.YorkieError,
    Code: actual.Code,
    Client: vi.fn(function MockClient(opts: { rpcAddr?: string }) {
      mocks.constructorSpy(opts);
      // Each client has its own state, so that a test with two clients can
      // tell which one was deactivated.
      let active = false;
      const client: MockClient = {
        opts,
        activate: vi.fn(async () => {
          await mocks.activateSpy();
          active = true;
        }),
        deactivate: vi.fn(async (deactivateOpts: unknown) => {
          await mocks.deactivateSpy(deactivateOpts);
          active = false;
        }),
        detach: vi.fn(async () => {}),
        isActive: () => active,
      };
      mocks.clients.push(client);
      return client;
    }),
  };
});

beforeEach(() => {
  mocks.clients.length = 0;
  mocks.constructorSpy.mockClear();
  mocks.activateSpy.mockReset();
  mocks.activateSpy.mockResolvedValue(undefined);
  mocks.deactivateSpy.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('YorkieProvider deactivateOnUnload prop', () => {
  it('forwards deactivateOnUnload:false to the Client constructor', async () => {
    render(
      <YorkieProvider
        apiKey="k"
        rpcAddr="http://localhost"
        deactivateOnUnload={false}
      >
        <div data-testid="child" />
      </YorkieProvider>,
    );
    await waitFor(() => expect(mocks.constructorSpy).toHaveBeenCalled());
    expect(mocks.constructorSpy.mock.calls[0][0]).toMatchObject({
      apiKey: 'k',
      rpcAddr: 'http://localhost',
      deactivateOnUnload: false,
    });
  });

  it('forwards deactivateOnUnload:true (explicit) to the Client constructor', async () => {
    render(
      <YorkieProvider
        apiKey="k"
        rpcAddr="http://localhost"
        deactivateOnUnload={true}
      >
        <div />
      </YorkieProvider>,
    );
    await waitFor(() => expect(mocks.constructorSpy).toHaveBeenCalled());
    expect(mocks.constructorSpy.mock.calls[0][0]).toMatchObject({
      deactivateOnUnload: true,
    });
  });

  it('omits deactivateOnUnload from constructor opts when not provided', async () => {
    render(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost">
        <div />
      </YorkieProvider>,
    );
    await waitFor(() => expect(mocks.constructorSpy).toHaveBeenCalled());
    expect(mocks.constructorSpy.mock.calls[0][0]).not.toHaveProperty(
      'deactivateOnUnload',
    );
  });

  it('skips unmount-time deactivate when deactivateOnUnload is false', async () => {
    const { unmount } = render(
      <YorkieProvider
        apiKey="k"
        rpcAddr="http://localhost"
        deactivateOnUnload={false}
      >
        <div />
      </YorkieProvider>,
    );
    await waitFor(() => expect(mocks.activateSpy).toHaveBeenCalled());
    unmount();
    // The deactivation is deferred by a task, so wait past it. Check this
    // test's client: the previous tests' clients, unmounted by the automatic
    // cleanup, are deactivated in the same window.
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(mocks.clients[0].deactivate).not.toHaveBeenCalled();
  });
});

describe('YorkieProvider clientKey prop', () => {
  it('reaches the Client constructor as ClientOptions.key', async () => {
    render(
      <YorkieProvider
        apiKey="k"
        rpcAddr="http://localhost"
        clientKey="wb:u1:note-7"
      >
        <div />
      </YorkieProvider>,
    );
    await waitFor(() => expect(mocks.constructorSpy).toHaveBeenCalled());
    expect(mocks.constructorSpy.mock.calls[0][0]).toMatchObject({
      key: 'wb:u1:note-7',
    });
  });

  it('is the only way to set it, because React reserves `key`', async () => {
    // `ClientOptions.key` collides with React's own reserved prop: React strips
    // `key` at element creation, as a JSX attribute and through a spread alike,
    // so it never reaches this component's props. Without `clientKey` there is
    // no way to give the provider a stable client key at all — which is what
    // offline persistence needs, since the SDK's store is keyed by
    // `apiKey/clientKey/docKey` and a random key resumes nothing.
    render(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost" key="wb:u1:note-7">
        <div />
      </YorkieProvider>,
    );
    await waitFor(() => expect(mocks.constructorSpy).toHaveBeenCalled());
    expect(mocks.constructorSpy.mock.calls[0][0]).not.toHaveProperty('key');
  });

  it('omits key from constructor opts when not provided', async () => {
    render(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost">
        <div />
      </YorkieProvider>,
    );
    await waitFor(() => expect(mocks.constructorSpy).toHaveBeenCalled());
    expect(mocks.constructorSpy.mock.calls[0][0]).not.toHaveProperty('key');
  });

  it('builds a new client when the client key changes', async () => {
    // Navigating from one document to another changes the key, and the client
    // is what carries it. Memoizing on apiKey and rpcAddr alone would keep the
    // first document's client — and with it the first document's store scope —
    // for the second document.
    const { rerender } = render(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost" clientKey="wb:u1:a">
        <div />
      </YorkieProvider>,
    );
    await waitFor(() => expect(mocks.constructorSpy).toHaveBeenCalledTimes(1));

    rerender(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost" clientKey="wb:u1:b">
        <div />
      </YorkieProvider>,
    );
    await waitFor(() => expect(mocks.constructorSpy).toHaveBeenCalledTimes(2));
    expect(mocks.constructorSpy.mock.calls[1][0]).toMatchObject({
      key: 'wb:u1:b',
    });
  });
});

let yorkieState: ReturnType<typeof useYorkie> | undefined;

/**
 * `YorkieProbe` records what `useYorkie` exposes on each render.
 */
function YorkieProbe() {
  yorkieState = useYorkie();
  return null;
}

/**
 * `flush` lets pending promises, React updates and timers up to `ms` run.
 */
async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

// Longer than any backoff `scheduleRetry` waits (it caps at 30s).
const RecoveryWindowMs = 60_000;

describe('YorkieProvider activation failures', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    yorkieState = undefined;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries the same client after a retryable failure and clears the error', async () => {
    mocks.activateSpy.mockRejectedValueOnce(new Error('network blip'));
    render(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost">
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush();
    expect(mocks.activateSpy).toHaveBeenCalledTimes(1);
    expect(yorkieState?.error?.message).toBe('network blip');
    expect(yorkieState?.loading).toBe(false);
    expect(yorkieState?.client).toBeUndefined();

    await flush(RecoveryWindowMs);

    expect(mocks.activateSpy).toHaveBeenCalledTimes(2);
    expect(mocks.clients).toHaveLength(1);
    expect(yorkieState?.error).toBeUndefined();
    expect(yorkieState?.client?.isActive()).toBe(true);
  });

  it('stops on a non-retryable error until retry() is called', async () => {
    mocks.activateSpy.mockRejectedValueOnce(
      new YorkieError(Code.ErrInvalidArgument, 'bad request'),
    );
    render(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost">
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush(RecoveryWindowMs);
    expect(mocks.activateSpy).toHaveBeenCalledTimes(1);
    expect(yorkieState?.error?.message).toBe('bad request');

    const retry = yorkieState!.retry;
    act(() => retry());
    await flush();

    expect(mocks.activateSpy).toHaveBeenCalledTimes(2);
    expect(yorkieState?.error).toBeUndefined();
    expect(yorkieState?.client?.isActive()).toBe(true);
    // `retry` keeps its identity, so it is safe in dependency arrays.
    expect(yorkieState?.retry).toBe(retry);

    // With no error left, retry() does nothing.
    act(() => yorkieState!.retry());
    await flush();
    expect(mocks.activateSpy).toHaveBeenCalledTimes(2);
  });

  it('retries right away when the browser comes back online', async () => {
    mocks.activateSpy.mockRejectedValueOnce(new Error('offline'));
    render(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost">
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush();
    expect(mocks.activateSpy).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await flush();

    expect(mocks.activateSpy).toHaveBeenCalledTimes(2);
    expect(yorkieState?.error).toBeUndefined();
  });

  it('makes no more attempts once unmounted during the backoff', async () => {
    mocks.activateSpy.mockRejectedValue(new Error('server down'));
    const { unmount } = render(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost">
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush();
    expect(mocks.activateSpy).toHaveBeenCalledTimes(1);

    unmount();
    // The backoff timer is cleared, not just ignored when it fires.
    expect(vi.getTimerCount()).toBe(0);
    await flush(RecoveryWindowMs);
    window.dispatchEvent(new Event('online'));
    await flush();

    expect(mocks.activateSpy).toHaveBeenCalledTimes(1);
    expect(mocks.clients[0].deactivate).not.toHaveBeenCalled();
  });

  it('deactivates the client it activated, once, on unmount', async () => {
    const { unmount } = render(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost">
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush();
    expect(mocks.clients).toHaveLength(1);
    expect(yorkieState?.client?.isActive()).toBe(true);

    unmount();
    // Deferred by a task, so that the children's detaches are queued first.
    expect(mocks.clients[0].deactivate).not.toHaveBeenCalled();
    await flush();

    // Not `keepalive`: the page is still alive, and a keepalive request
    // would carry unsynced changes under the browser's 64 KiB cap.
    expect(mocks.clients[0].deactivate).toHaveBeenCalledTimes(1);
    expect(mocks.clients[0].deactivate).toHaveBeenCalledWith();
  });

  it("detaches the children's documents before it deactivates", async () => {
    /**
     * `DetachingChild` detaches a document in its effect cleanup, as
     * `DocumentProvider` does when it unmounts.
     */
    function DetachingChild() {
      const { client } = useYorkie();
      useEffect(() => {
        if (!client) {
          return;
        }
        return () => {
          client.detach({} as Document<unknown>);
        };
      }, [client]);
      return null;
    }

    const { unmount } = render(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost">
        <DetachingChild />
      </YorkieProvider>,
    );
    await flush();
    const client = mocks.clients[0];
    expect(client.isActive()).toBe(true);

    unmount();
    await flush();

    // React runs the provider's cleanup before the child's, so a deactivate
    // that did not wait would come first and leave the detach no client.
    expect(client.detach).toHaveBeenCalledTimes(1);
    expect(client.deactivate).toHaveBeenCalledTimes(1);
    expect(client.detach.mock.invocationCallOrder[0]).toBeLessThan(
      client.deactivate.mock.invocationCallOrder[0],
    );
  });

  it('logs a failed deactivation instead of leaving it unhandled', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    mocks.deactivateSpy.mockRejectedValueOnce(new Error('offline'));
    const { unmount } = render(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost">
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush();

    unmount();
    await flush();

    expect(mocks.clients[0].deactivate).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledWith(
      'Failed to deactivate client:',
      expect.objectContaining({ message: 'offline' }),
    );
  });

  it('creates one client under StrictMode and deactivates it on unmount', async () => {
    const { unmount } = render(
      <StrictMode>
        <YorkieProvider apiKey="k" rpcAddr="http://localhost">
          <YorkieProbe />
        </YorkieProvider>
      </StrictMode>,
    );
    await flush();
    expect(mocks.clients).toHaveLength(1);

    unmount();
    await flush();

    expect(mocks.clients[0].deactivate).toHaveBeenCalledTimes(1);
  });

  it('deactivates the old client when rpcAddr changes', async () => {
    const { rerender } = render(
      <YorkieProvider apiKey="k" rpcAddr="http://a.localhost">
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush();
    expect(mocks.clients).toHaveLength(1);
    expect(mocks.clients[0].isActive()).toBe(true);

    rerender(
      <YorkieProvider apiKey="k" rpcAddr="http://b.localhost">
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush();

    expect(mocks.clients).toHaveLength(2);
    expect(mocks.clients[1].opts.rpcAddr).toBe('http://b.localhost');
    expect(mocks.clients[0].deactivate).toHaveBeenCalledTimes(1);
    expect(mocks.clients[0].deactivate).toHaveBeenCalledWith();
    expect(mocks.clients[1].deactivate).not.toHaveBeenCalled();
    expect(yorkieState?.client).toBe(mocks.clients[1]);
  });

  it("detaches the children's documents before it deactivates the old client when rpcAddr changes", async () => {
    let fireTimersOnLoading = false;

    /**
     * `LoadingDetachingChild` detaches a document in the cleanup of an effect
     * that depends on `client` and `loading`, as `DocumentProvider` does. On
     * an option change only the `loading` render runs that cleanup, one
     * commit after the provider's own cleanup.
     */
    function LoadingDetachingChild() {
      const { client, loading } = useYorkie();
      if (fireTimersOnLoading && loading && client) {
        // The `loading` update is a separate render, and nothing orders it
        // before a timer the provider armed in the commit before: a browser
        // can run that timer first. Run it here, before this render commits.
        fireTimersOnLoading = false;
        vi.runOnlyPendingTimers();
      }
      useEffect(() => {
        if (!client || loading) {
          return;
        }
        return () => {
          client.detach({} as Document<unknown>);
        };
      }, [client, loading]);
      return null;
    }

    const { rerender, unmount } = render(
      <YorkieProvider apiKey="k" rpcAddr="http://a.localhost">
        <LoadingDetachingChild />
      </YorkieProvider>,
    );
    await flush();
    const oldClient = mocks.clients[0];
    expect(oldClient.isActive()).toBe(true);

    fireTimersOnLoading = true;
    rerender(
      <YorkieProvider apiKey="k" rpcAddr="http://b.localhost">
        <LoadingDetachingChild />
      </YorkieProvider>,
    );
    await flush();

    expect(oldClient.detach).toHaveBeenCalledTimes(1);
    expect(oldClient.deactivate).toHaveBeenCalledTimes(1);
    expect(oldClient.deactivate).toHaveBeenCalledWith();
    expect(oldClient.detach.mock.invocationCallOrder[0]).toBeLessThan(
      oldClient.deactivate.mock.invocationCallOrder[0],
    );

    const newClient = mocks.clients[1];
    expect(newClient.isActive()).toBe(true);
    expect(newClient.deactivate).not.toHaveBeenCalled();

    unmount();
    await flush();
    expect(newClient.detach).toHaveBeenCalledTimes(1);
    expect(newClient.deactivate).toHaveBeenCalledTimes(1);
    expect(newClient.detach.mock.invocationCallOrder[0]).toBeLessThan(
      newClient.deactivate.mock.invocationCallOrder[0],
    );
  });

  it('deactivates the old client when activate turns false', async () => {
    const { rerender } = render(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost">
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush();
    const oldClient = mocks.clients[0];
    expect(oldClient.isActive()).toBe(true);

    // The next client is not activated, so it lands in the same batch as
    // `loading` turning true and back to false: only `client` changes.
    rerender(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost" activate={false}>
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush();

    expect(yorkieState?.client).toBe(mocks.clients[1]);
    expect(yorkieState?.loading).toBe(false);
    expect(oldClient.deactivate).toHaveBeenCalledTimes(1);
    expect(mocks.clients[1].activate).not.toHaveBeenCalled();
  });

  it('deactivates the old client when the new one fails to activate', async () => {
    const { rerender } = render(
      <YorkieProvider apiKey="k" rpcAddr="http://a.localhost">
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush();
    const oldClient = mocks.clients[0];

    // A non-retryable failure: if the rejection beats the `loading` render,
    // only `error` changes, and the old client must still be deactivated.
    mocks.activateSpy.mockRejectedValueOnce(
      new YorkieError(Code.ErrPermissionDenied, 'signed out'),
    );
    rerender(
      <YorkieProvider apiKey="k" rpcAddr="http://b.localhost">
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush();

    expect(yorkieState?.error).toBeDefined();
    expect(oldClient.deactivate).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending retry when rpcAddr changes', async () => {
    mocks.activateSpy.mockRejectedValueOnce(new Error('server down'));
    const { rerender } = render(
      <YorkieProvider apiKey="k" rpcAddr="http://a.localhost">
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush();
    expect(yorkieState?.error).toBeDefined();

    rerender(
      <YorkieProvider apiKey="k" rpcAddr="http://b.localhost">
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush(RecoveryWindowMs);

    expect(mocks.clients).toHaveLength(2);
    expect(mocks.clients[0].activate).toHaveBeenCalledTimes(1);
    expect(mocks.clients[1].activate).toHaveBeenCalledTimes(1);
    expect(yorkieState?.error).toBeUndefined();
    expect(yorkieState?.client).toBe(mocks.clients[1]);
  });

  it('deactivates a client whose activation lands after unmount', async () => {
    let resolveActivate: () => void = () => {};
    mocks.activateSpy.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveActivate = resolve;
        }),
    );
    const { unmount } = render(
      <YorkieProvider apiKey="k" rpcAddr="http://localhost">
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush();
    expect(mocks.activateSpy).toHaveBeenCalledTimes(1);

    unmount();
    await flush();
    expect(mocks.clients[0].deactivate).not.toHaveBeenCalled();

    resolveActivate();
    await flush();

    expect(mocks.clients[0].deactivate).toHaveBeenCalledTimes(1);
    expect(mocks.clients[0].deactivate).toHaveBeenCalledWith();
  });

  it('keeps a client with a store activated on unmount, as the SDK does on unload', async () => {
    const { unmount } = render(
      <YorkieProvider
        apiKey="k"
        rpcAddr="http://localhost"
        clientKey="wb:u1:a"
        store={{} as DocStore}
      >
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush();
    expect(mocks.clients[0].isActive()).toBe(true);

    unmount();
    await flush();

    expect(mocks.clients[0].deactivate).not.toHaveBeenCalled();
  });

  it('deactivates a client with a store when deactivateOnUnload is true', async () => {
    const { unmount } = render(
      <YorkieProvider
        apiKey="k"
        rpcAddr="http://localhost"
        clientKey="wb:u1:a"
        store={{} as DocStore}
        deactivateOnUnload={true}
      >
        <YorkieProbe />
      </YorkieProvider>,
    );
    await flush();

    unmount();
    await flush();

    expect(mocks.clients[0].deactivate).toHaveBeenCalledTimes(1);
  });
});
