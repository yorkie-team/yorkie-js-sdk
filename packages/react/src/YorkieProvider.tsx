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
 * visible, for as long as it is mounted. Any other error stays until `retry`
 * is called. `loading` is true only until the first attempt settles: while
 * retrying, `loading` stays false and `error` stays set, so children keep
 * showing the error instead of flickering, and a success clears `error`.
 */
export function useYorkieClient(opts: ClientOptions, activate: boolean = true) {
  const [client, setClient] = useState<Client | undefined>(undefined);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<Error | undefined>(undefined);
  const [didMount, setDidMount] = useState(false);
  // `retryRef` holds the current effect run's manual retry, so that `retry`
  // keeps one identity across renders and never reaches a stale run.
  const retryRef = useRef<() => void>(() => {});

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
            newClient.deactivate({ keepalive: true });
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
      if (!inFlight && deactivateOnUnmount && newClient?.isActive()) {
        newClient.deactivate({ keepalive: true });
      }
    };
  }, [opts.apiKey, opts.rpcAddr, opts.key, didMount, activate]);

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
