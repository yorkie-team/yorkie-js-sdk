/*
 * Copyright 2025 The Yorkie Authors. All rights reserved.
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

import {
  createContext,
  PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Client, ClientOptions, isRetryableError } from '@yorkie-js/sdk';
import pkg from '../package.json';
import { scheduleRetry } from './retry';

type YorkieContextType = {
  client: Client | undefined;
  loading: boolean;
  error: Error | undefined;

  /**
   * `retry` activates the client again right away after `error` was set,
   * whether or not the error is one the provider retries on its own. It does
   * nothing while there is no error or an attempt is already running.
   */
  retry: () => void;
};

const YorkieContext = createContext<YorkieContextType>({
  client: undefined,
  loading: true,
  error: undefined,
  retry: () => {},
});

/**
 * `deactivateNow` deactivates `client` without `keepalive` and logs a
 * failure instead of leaving it unhandled.
 *
 * A plain `deactivate()` is queued behind the detaches already in the
 * client's task queue, so they push the documents' unsynced changes first.
 * The page is still alive when the provider lets a client go, so `keepalive`
 * is not needed; the SDK keeps it for `beforeunload`.
 */
function deactivateNow(client: Client) {
  client.deactivate().catch((err) => {
    console.error('Failed to deactivate client:', err);
  });
}

/**
 * `deactivateLater` deactivates `client` one task from now, as
 * `deactivateNow` does.
 *
 * React runs the effect cleanups of an unmounted tree parent first, so this
 * provider's cleanup runs before the cleanups of the `DocumentProvider`s
 * under it. Deactivating right away would take the client down before their
 * detaches are queued, and the documents' unsynced changes would ride on a
 * keepalive request, which the browser caps at 64 KiB and which fails
 * offline. Waiting one task lets those cleanups run first. Nothing cancels
 * the timer: each run of the effect creates its own client, so no later run
 * can reuse this one.
 */
function deactivateLater(client: Client) {
  setTimeout(() => deactivateNow(client), 0);
}

/**
 * `useYorkieClient` is a custom hook that initializes a Yorkie client.
 *
 * When `activate` is true (default) the client is activated against the
 * server on mount and deactivated on unmount — required for Document use
 * cases. Set `activate` to false for channel-only apps: the SDK now
 * lazy-attaches the client on the first RefreshChannel heartbeat, so
 * skipping the explicit activate/deactivate round trips removes two
 * unused RPCs per page load.
 *
 * A failed activation sets `error`. When `isRetryableError` says calling
 * again may succeed (a network blip, a token endpoint failing once, a server
 * that is restarting), the hook activates the same client again with
 * backoff, or as soon as the browser comes back online or the page becomes
 * visible. Any other error stays until `retry` is called. `loading` is true
 * only until the first attempt settles: while retrying, `loading` stays false
 * and `error` stays set, so children keep showing the error instead of
 * flickering, and a success clears `error`.
 *
 * A retryable failure is retried for as long as the hook is mounted, with no
 * cap on attempts: the wait doubles up to 30 seconds, and coming back online
 * or becoming visible retries sooner. That includes `authTokenInjector`
 * rejecting with an error of its own, so a token endpoint that keeps refusing
 * a signed-out user is asked again on every retry. To stop, unmount the
 * provider, or have the injector throw a `YorkieError` with a code other than
 * `Code.ErrUnauthenticated`, such as `Code.ErrPermissionDenied`, which is not
 * retried.
 *
 * On unmount, the client this hook activated is deactivated one task later,
 * after the children's cleanups have queued their detaches, so their
 * unsynced changes are pushed first. When the client options change while
 * the children stay mounted, the old client is deactivated in the next
 * commit that changes `client`, `loading` or `error` (usually `loading`
 * turning true), after the cleanups of the children's effects that depend on
 * them, as those of `DocumentProvider` and `ChannelProvider` do. A client with a
 * `store` and no `deactivateOnUnload` is left activated, as the SDK leaves
 * it on unload by default.
 */
export function useYorkieClient(opts: ClientOptions, activate: boolean = true) {
  const [client, setClient] = useState<Client | undefined>(undefined);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<Error | undefined>(undefined);
  const [didMount, setDidMount] = useState(false);
  // `retryRef` holds the current effect run's manual retry, so that `retry`
  // keeps one identity across renders and never reaches a stale run.
  const retryRef = useRef<() => void>(() => {});
  // `retiredRef` holds the activated clients that a cleanup let go and that
  // are not deactivated yet. See the two effects after the client effect.
  const retiredRef = useRef<Array<Client>>([]);

  // NOTE(hackerwins): In StrictMode, the component will call twice
  // useEffect in development mode. To prevent creating a new client
  // twice, create a client after the mounting.
  useEffect(() => {
    setDidMount(true);
  }, []);

  useEffect(() => {
    setLoading(true);
    setError(undefined);
    if (!didMount) {
      return;
    }

    // Everything below belongs to this run of the effect. The cleanup must
    // deactivate the client this run created, not the `client` state of the
    // render it closed over, which is still `undefined` when the run starts.
    let cancelled = false;
    let newClient: Client | undefined;
    let inFlight = false;
    let failed = false;
    let failures = 0;
    let cancelRetry: (() => void) | undefined;

    // Mirror the SDK's own default: a client with a `store` keeps its
    // attachment across an unload so that a later launch can resume, so it
    // is not deactivated on unmount either unless the app asks for it.
    const deactivateOnUnmount =
      activate && (opts.deactivateOnUnload ?? !opts.store);

    /**
     * `attempt` creates the client if this run has none yet and activates it.
     * A retry reuses the same client: `activate()` can be called again after
     * it failed, and the client carries the key its store is scoped by.
     */
    async function attempt() {
      if (cancelled || inFlight) {
        return;
      }
      inFlight = true;
      cancelRetry?.();
      cancelRetry = undefined;

      try {
        if (!newClient) {
          newClient = new Client(opts);
        }
        if (activate) {
          await newClient.activate();
        }
        if (cancelled) {
          // The effect was cleaned up while `activate()` was running, and the
          // cleanup left the deactivation to the attempt that would land.
          if (deactivateOnUnmount && newClient.isActive()) {
            deactivateLater(newClient);
          }
          return;
        }
        failed = false;
        failures = 0;
        setClient(newClient);
        setError(undefined);
      } catch (e) {
        if (cancelled) {
          return;
        }
        failed = true;
        failures++;
        setError(
          e instanceof Error ? e : new Error('Failed to activate client'),
        );
        if (isRetryableError(e)) {
          cancelRetry = scheduleRetry(failures, attempt);
        }
      } finally {
        inFlight = false;
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    retryRef.current = () => {
      if (cancelled || inFlight || !failed) {
        return;
      }
      failures = 0;
      attempt();
    };

    attempt();

    return () => {
      cancelled = true;
      cancelRetry?.();
      retryRef.current = () => {};
      // While an attempt is running, it deactivates the client once
      // `activate()` lands; deactivating here as well would race with it.
      // Otherwise the children may still hold the client, so it is retired
      // here and deactivated by one of the effects below, whichever runs
      // first.
      if (!inFlight && deactivateOnUnmount && newClient?.isActive()) {
        retiredRef.current.push(newClient);
      }
    };
  }, [opts.apiKey, opts.rpcAddr, opts.key, didMount, activate]);

  // An option change: the next run of the effect above set `loading` (and,
  // once its client lands, `client`; or `error`, when the new client fails
  // before React renders the `loading` update, which batches both away), and
  // the children's effects that depend on them clean up from the retired client in the commit that shows the
  // change. React runs every cleanup of a commit before any effect body, so
  // by the time this body runs their detaches are queued, and a plain
  // `deactivate()` is queued behind them. A timer would not be ordered: it
  // can fire before React renders the `loading` update.
  useEffect(() => {
    const retired = retiredRef.current;
    retiredRef.current = [];
    for (const c of retired) {
      deactivateNow(c);
    }
  }, [client, loading, error]);

  // An unmount: declared after the client effect, so React runs this cleanup
  // after the one that retires the client. Unmounting runs the parent's
  // cleanups before the children's, so the deactivation waits one task.
  useEffect(() => {
    return () => {
      const retired = retiredRef.current;
      retiredRef.current = [];
      for (const c of retired) {
        deactivateLater(c);
      }
    };
  }, []);

  const retry = useCallback(() => retryRef.current(), []);

  return { client, loading, error, retry };
}

/**
 * `YorkieProviderProps` extends `ClientOptions` with provider-level options.
 *
 * - `activate` (default `true`): whether to call `client.activate()` on mount
 *   and `client.deactivate()` on unmount. Set to `false` for apps that only
 *   use Channels — under the RefreshChannel-only lifecycle the SDK
 *   lazy-attaches the client on the first heartbeat, so explicit activate
 *   round trips become unnecessary. Document use cases (`useDocument`,
 *   `useYorkieDoc`) still require activation, so leave this `true` if any
 *   descendant attaches a document.
 */
export type YorkieProviderProps = Omit<ClientOptions, 'key'> & {
  activate?: boolean;

  /**
   * The client key, as `ClientOptions.key`.
   *
   * It is spelled differently here because `key` is reserved by React: React
   * strips it at element creation — as a JSX attribute and through a spread
   * alike — so a `key` prop never reaches this component and could never reach
   * the `Client` constructor. `ClientOptions.key` is therefore unreachable
   * through the provider without an alias, which matters for offline
   * persistence: the SDK's store is keyed by `apiKey/clientKey/docKey`, so a
   * client whose key is random per session resumes nothing.
   *
   * Changing it builds a new client, since the key is what the client carries.
   */
  clientKey?: string;
};

/**
 * `YorkieProvider` is a component that provides the Yorkie client to its children.
 * It initializes the Yorkie client with the given API key and RPC address.
 *
 * A failed activation is retried as `useYorkieClient` describes: a retryable
 * failure, including `authTokenInjector` rejecting, is retried for as long as
 * the provider is mounted, with backoff up to 30 seconds and sooner when the
 * browser comes back online or the page becomes visible. To stop, unmount the
 * provider, or have the injector throw a `YorkieError` with a code other than
 * `Code.ErrUnauthenticated`. On unmount the client is deactivated after the
 * children's detaches, except a client with a `store` and no
 * `deactivateOnUnload`, which the SDK keeps activated on unload as well.
 */
export const YorkieProvider: React.FC<
  PropsWithChildren<YorkieProviderProps>
> = ({ children, activate = true, clientKey, ...opts }) => {
  // NOTE(hackerwins): useMemo is used to prevent re-creating the client
  // when the component re-renders. If the apiKey, rpcAddr or clientKey
  // changes, the client will be re-created.
  const clientOpts = useMemo(() => {
    return {
      userAgent: pkg.name + '/' + pkg.version,
      ...opts,
      // Only when given, so a provider that passes none leaves the SDK to mint
      // its own rather than receiving an explicit `undefined`.
      ...(clientKey !== undefined ? { key: clientKey } : {}),
    };
  }, [opts.apiKey, opts.rpcAddr, clientKey]);
  const { client, loading, error, retry } = useYorkieClient(
    clientOpts,
    activate,
  );

  return (
    <YorkieContext.Provider value={{ client, loading, error, retry }}>
      {children}
    </YorkieContext.Provider>
  );
};

/**
 * `useYorkie` is a custom hook that returns the Yorkie client, its loading
 * and error state, and `retry`, which activates the client again right away
 * after an error.
 *
 * A retryable error, including `authTokenInjector` rejecting, is also retried
 * on its own for as long as the provider is mounted (backoff up to 30
 * seconds, sooner on `online` or when the page becomes visible), so `retry`
 * is for errors that are not, or for a "try again" button. To stop the
 * automatic retries, unmount the provider or have the injector throw a
 * `YorkieError` with a code other than `Code.ErrUnauthenticated`.
 */
export const useYorkie = () => {
  const context = useContext(YorkieContext);
  if (!context) {
    throw new Error('useYorkie must be used under YorkieProvider');
  }

  return {
    client: context.client,
    loading: context.loading,
    error: context.error,
    retry: context.retry,
  };
};
