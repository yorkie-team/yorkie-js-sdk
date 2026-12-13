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
import { StrictMode } from 'react';
import type { DocStore } from '@yorkie-js/sdk';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';
import { YorkieProvider, useYorkie } from '../../src/YorkieProvider';

type MockClient = {
  opts: { rpcAddr?: string };
  activate: ReturnType<typeof vi.fn>;
  deactivate: ReturnType<typeof vi.fn>;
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
  // between retryable and fatal errors that apps get.
  const { isRetryableError } = await vi.importActual<{
    isRetryableError: (err: unknown) => boolean;
  }>('@yorkie-js/sdk/src/client/retryable');

  return {
    isRetryableError,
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
    expect(mocks.deactivateSpy).not.toHaveBeenCalled();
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
    expect(mocks.deactivateSpy).not.toHaveBeenCalled();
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
    await flush();

    expect(mocks.clients[0].deactivate).toHaveBeenCalledTimes(1);
    expect(mocks.clients[0].deactivate).toHaveBeenCalledWith({
      keepalive: true,
    });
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
    expect(mocks.clients[1].deactivate).not.toHaveBeenCalled();
    expect(yorkieState?.client).toBe(mocks.clients[1]);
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
    expect(mocks.clients[0].deactivate).toHaveBeenCalledWith({
      keepalive: true,
    });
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
