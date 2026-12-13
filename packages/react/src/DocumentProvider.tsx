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

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  Document,
  Presence,
  Indexable,
  StreamConnectionStatus,
  Client,
  RevisionSummary,
  SyncMode,
  teardownDevtools,
  isRetryableError,
  Code,
} from '@yorkie-js/sdk';
import { useYorkie } from './YorkieProvider';
import { scheduleRetry } from './retry';
import { createDocumentStore } from './createDocumentStore';
import { useSelector } from './useSelector';
import { Store } from './createStore';
import { shallowEqual } from './shallowEqual';

/**
 * `detachDocument` detaches `doc` from `client` if the client holds its key.
 *
 * `detach` can fail, and the callers have nowhere to put the failure: an
 * unmount cleanup runs while the component is going away, and an attach that
 * lands after its cleanup has no one left to report to. It can also fail
 * *synchronously* — before the detach RPC is ever enqueued — when the client
 * is no longer activated or the document is mid-recovery; `await` inside the
 * `try` covers both. The check and the call run synchronously, before the
 * first `await`, so a cleanup that calls this has started the detach by the
 * time it returns.
 */
async function detachDocument<R, P extends Indexable>(
  client: Client,
  docKey: string,
  doc: Document<R, P>,
): Promise<void> {
  if (!client.has(docKey)) {
    return;
  }
  try {
    await client.detach(doc);
  } catch {
    // The detach failed or could not even be started. Nothing to do.
  }
}

/**
 * `pendingSettles` holds, per client and document key, the attaches and
 * detaches that have not settled yet. An attach of a key waits for them: the
 * client refuses a second attach of a key it is still attaching or holding
 * (`ErrAlreadyAttached`), an attach still in flight at cleanup is not
 * visible to `client.has` until it lands, and a detach takes a round trip.
 *
 * It is kept per key rather than for the last run, so that a key that comes
 * back before its detach settled (K, then K2, then K) still waits, and it is
 * shared by every provider on the client, so that a provider remounted for
 * the same key (a route change) waits for the detach of the one it replaces.
 * An entry goes away once everything in it has settled, and the entries of a
 * client go away with the client.
 */
const pendingSettles = new WeakMap<Client, Map<string, Promise<void>>>();

/**
 * `trackSettle` adds `settle` to what the next attach of `docKey` on `client`
 * waits for.
 */
function trackSettle(
  client: Client,
  docKey: string,
  settle: Promise<void>,
): void {
  let byKey = pendingSettles.get(client);
  if (!byKey) {
    byKey = new Map();
    pendingSettles.set(client, byKey);
  }
  const prev = byKey.get(docKey);
  const tail = Promise.allSettled(prev ? [prev, settle] : [settle]).then(
    () => undefined,
  );
  byKey.set(docKey, tail);
  const entries = byKey;
  void tail.then(() => {
    if (entries.get(docKey) === tail) {
      entries.delete(docKey);
    }
  });
}

/**
 * `isClientGone` reports whether `err` is the client refusing an attach
 * because it was deactivated on this side — before the attach was called, or
 * while the attach waited in its queue — rather than an answer from the
 * server. This is what a provider that replaces its client leaves behind
 * when the old client goes away in the same render as the document key.
 */
function isClientGone(client: Client, err: unknown): boolean {
  return (
    !client.isActive() &&
    (err as { code?: unknown } | undefined)?.code === Code.ErrClientNotActivated
  );
}

/**
 * `ClientGoneGraceMs` is how long a document whose client went away waits for
 * the provider to hand it a new client before it reports the error. The
 * provider's next render, which replaces the client or marks it loading,
 * comes well within it.
 */
const ClientGoneGraceMs = 1000;

/**
 * `useYorkieDocument` is a custom hook that initializes a Yorkie document.
 *
 * It attaches a new `Document` for `docKey` once the client is ready. When the
 * attach fails with an error `isRetryableError` accepts (the network, the
 * server or the auth token endpoint being briefly unavailable), it keeps the
 * error in the store and attaches again with a growing backoff, for as long as
 * the hook is mounted. Any other error stops there until the store's `retry`
 * is called. While retrying, `loading` stays false and `error` stays set until
 * an attach succeeds. While the client itself has failed, its error is the
 * document error, and the document attaches as soon as the client recovers.
 * An attach refused because the client was deactivated under it is not
 * retried: the document waits for the provider to hand over the next client,
 * and reports the error only if none comes.
 * @param client
 * @param clientLoading
 * @param clientError
 * @param docKey
 * @param initialRoot
 * @param initialPresence
 * @param enableDevtools
 * @param syncMode
 * @param documentPollInterval
 * @param disableGC
 * @param disablePresence
 * @param docStore
 * @param clientRetry - retries the client; the store's `retry` calls it
 * while `clientError` is set.
 */
export function useYorkieDocument<R, P extends Indexable = Indexable>(
  client: Client | undefined,
  clientLoading: boolean,
  clientError: Error | undefined,
  docKey: string,
  initialRoot: R,
  initialPresence: P,
  enableDevtools: boolean,
  syncMode: SyncMode | undefined,
  documentPollInterval: number | undefined,
  disableGC: boolean | undefined,
  disablePresence: boolean | undefined,
  docStore: Store<DocumentContextType<R, P>>,
  clientRetry?: () => void,
) {
  const initialRootRef = useRef(initialRoot);
  const initialPresenceRef = useRef(initialPresence);
  const [didMount, setDidMount] = useState(false);

  // `attempt` re-runs the attach effect for a retry. `failures` counts the
  // failed attaches in a row for the backoff; any other re-run (a new key, a
  // new client) starts from zero.
  const [attempt, setAttempt] = useState(0);
  const lastAttemptRef = useRef(attempt);
  // The attach configuration of the previous run. A run is a retry only when
  // `attempt` alone changed: `retry()` batched with a key change, in one
  // event handler, is a fresh attach of the new key.
  const lastConfigRef = useRef<ReadonlyArray<unknown>>([]);
  const failuresRef = useRef(0);

  // What `retry` does right now: re-run the attach after it failed, retry the
  // client while the client is what failed, or nothing while an attach is in
  // flight or the document is attached.
  const recoverRef = useRef<(() => void) | undefined>(undefined);
  const clientRetryRef = useRef(clientRetry);

  const retry = useCallback(() => {
    recoverRef.current?.();
  }, []);

  // NOTE(hackerwins): In StrictMode, the component will call twice
  // useEffect in development mode. To prevent attaching a document
  // twice, attach a document after the mounting.
  useEffect(() => {
    setDidMount(true);
  }, []);

  useEffect(() => {
    clientRetryRef.current = clientRetry;
  }, [clientRetry]);

  useEffect(() => {
    docStore.setState((state) =>
      state.retry === retry ? state : { ...state, retry },
    );
  }, [docStore, retry]);

  useEffect(() => {
    const config = [
      client,
      clientLoading,
      clientError,
      docKey,
      docStore,
      didMount,
      syncMode,
      documentPollInterval,
      disableGC,
      disablePresence,
    ];
    const sameConfig =
      config.length === lastConfigRef.current.length &&
      config.every((value, i) => Object.is(value, lastConfigRef.current[i]));
    const isRetry = attempt !== lastAttemptRef.current && sameConfig;
    lastAttemptRef.current = attempt;
    lastConfigRef.current = config;
    if (!isRetry) {
      failuresRef.current = 0;
    }

    if (clientError) {
      recoverRef.current = () => clientRetryRef.current?.();
      docStore.setState((state) => ({
        ...state,
        loading: false,
        error: clientError,
      }));
      return () => {
        recoverRef.current = undefined;
      };
    }

    if (!client || clientLoading || !didMount) {
      // A new client or key starts clean, as below: an attach error belongs
      // to the client or key it was for, and must not outlive it while the
      // next client is loading. A retry keeps it, as below.
      docStore.setState((state) => ({
        ...state,
        loading: true,
        error: isRetry ? state.error : undefined,
      }));
      return;
    }

    // A retry leaves `loading` false and the previous error set until it
    // succeeds, as `useYorkieClient` does, so the UI does not flicker between
    // the error and a spinner on every attempt. Anything else starts clean.
    if (!isRetry) {
      docStore.setState((state) => ({
        ...state,
        loading: true,
        error: undefined,
      }));
    }

    const currentClient = client;
    const newDoc = new Document<R, P>(docKey, {
      enableDevtools,
      disablePresence,
    });
    const unsubs: Array<() => void> = [];

    unsubs.push(
      newDoc.subscribe(() => {
        docStore.setState((state) => ({
          ...state,
          root: newDoc.getRoot(),
        }));
      }),
    );

    unsubs.push(
      newDoc.subscribe('presence', () => {
        docStore.setState((state) => ({
          ...state,
          presences: newDoc.getPresences(),
        }));
      }),
    );

    unsubs.push(
      newDoc.subscribe('connection', (event) => {
        docStore.setState((state) => ({
          ...state,
          connection: event.value,
        }));
      }),
    );

    // Nothing below writes to the store or schedules a retry once `cancelled`
    // is set: the cleanup has run, and a newer run (or nobody) owns the store.
    let cancelled = false;
    let phase: 'waiting' | 'attaching' | 'settled' = 'waiting';
    let cancelRetry: (() => void) | undefined;

    const waitFor = pendingSettles.get(currentClient)?.get(docKey);

    /**
     * `attachDocument` attaches the new document to the client, after every
     * earlier run for the same client and key has let go of it.
     */
    async function attachDocument() {
      if (waitFor) {
        await waitFor;
      }
      if (cancelled) {
        return;
      }

      phase = 'attaching';
      let failed = false;
      let failure: unknown;
      try {
        await currentClient.attach(newDoc, {
          initialRoot: initialRootRef.current,
          initialPresence: initialPresenceRef.current,
          syncMode,
          documentPollInterval,
          disableGC,
          disablePresence,
        });
      } catch (err) {
        failed = true;
        failure = err;
      }
      phase = 'settled';

      if (cancelled) {
        // The cleanup ran while the attach was in flight, when `client.has`
        // could not see it yet. Let go of it now, or the client would keep
        // syncing it and refuse the next attach of this key.
        await detachDocument(currentClient, docKey, newDoc);
        return;
      }

      if (failed) {
        failuresRef.current += 1;
        recoverRef.current = () => {
          recoverRef.current = undefined;
          failuresRef.current = 0;
          setAttempt((n) => n + 1);
        };
        const report = () => {
          docStore.setState((state) => ({
            ...state,
            loading: false,
            error:
              failure instanceof Error
                ? failure
                : new Error('Failed to attach document'),
          }));
        };

        if (isClientGone(currentClient, failure)) {
          // The client was deactivated under this run. When the provider did
          // it to replace the client, its next render hands over a new
          // client or marks this one loading, which cleans this run up; the
          // error is the old client's, not the document's, and attaching to
          // it again cannot succeed. Report it only if no such render comes.
          const timer = setTimeout(report, ClientGoneGraceMs);
          cancelRetry = () => clearTimeout(timer);
          return;
        }

        if (isRetryableError(failure)) {
          cancelRetry = scheduleRetry(failuresRef.current, () => {
            setAttempt((n) => n + 1);
          });
        }
        report();
        return;
      }

      const update = (callback: (root: R, presence: Presence<P>) => void) => {
        try {
          newDoc.update(callback);
        } catch (err) {
          docStore.setState((state) => ({
            ...state,
            error:
              err instanceof Error
                ? err
                : new Error('Failed to update document'),
          }));
        }
      };

      failuresRef.current = 0;
      docStore.setState((state) => ({
        ...state,
        doc: newDoc,
        root: newDoc.getRoot(),
        presences: newDoc.getPresences(),
        update,
        loading: false,
        error: undefined,
      }));
    }

    trackSettle(currentClient, docKey, attachDocument());

    return () => {
      cancelled = true;
      cancelRetry?.();
      recoverRef.current = undefined;

      // An attach still waiting for an earlier run never starts, and one in
      // flight detaches itself when it lands (see `attachDocument`). A settled
      // one is detached here, and the next attach of this key waits for it.
      if (phase === 'settled') {
        trackSettle(
          currentClient,
          docKey,
          detachDocument(currentClient, docKey, newDoc),
        );
      }

      for (const unsub of unsubs) {
        unsub();
      }

      // NOTE(chacha912): This effect builds a new Document every time it
      // re-runs — StrictMode's double render, a remount, a `syncMode` change —
      // and the one it leaves behind is unreachable from here on. The devtools
      // bridge holds a window listener, a subscription and a growing recording
      // per Document, none of them reachable from the Document itself, so they
      // are given back here instead of accumulating once per re-run.
      teardownDevtools(newDoc);
    };
  }, [
    client,
    clientLoading,
    clientError,
    docKey,
    docStore,
    didMount,
    syncMode,
    documentPollInterval,
    disableGC,
    disablePresence,
    attempt,
  ]);
}

export type DocumentContextType<R, P extends Indexable = Indexable> = {
  doc: Document<R, P> | undefined;
  root: R;
  presences: Array<{ clientID: string; presence: P }>;
  connection: StreamConnectionStatus;
  update: (callback: (root: R, presence: Presence<P>) => void) => void;
  loading: boolean;
  error: Error | undefined;
  /**
   * `retry` attaches the document again now, after an attach failed, without
   * waiting for the next scheduled retry and whether or not the error looked
   * transient. While the client is what failed, it retries the client
   * instead, and the document attaches once the client is ready. It does
   * nothing while an attach is in flight or the document is attached.
   */
  retry: () => void;
};

const DocumentContext = createContext<
  Store<DocumentContextType<any, any>> | undefined
>(undefined);

/**
 * `DocumentProvider` is a component that provides a document to its children.
 * This component must be under a `YorkieProvider` component to initialize the
 * Yorkie client properly.
 */
export const DocumentProvider = <R, P extends Indexable = Indexable>({
  docKey,
  initialRoot = {} as R,
  initialPresence = {} as P,
  enableDevtools = false,
  syncMode,
  documentPollInterval,
  disableGC,
  disablePresence,
  children,
}: {
  docKey: string;
  initialRoot?: R;
  initialPresence?: P;
  /**
   * `enableDevtools` lets the Yorkie Devtools extension inspect the document.
   * Defaults to false. While it is on, the document records up to 1,000
   * change batches and 500 notifications even with no Devtools panel open,
   * and, while a panel is connected, posts its contents to the page with
   * `window.postMessage`, where any script on the page can read them. Keep it
   * off in production, for example with `enableDevtools={import.meta.env.DEV}`
   * or `enableDevtools={process.env.NODE_ENV === 'development'}`.
   * See `DocumentOptions.enableDevtools`.
   */
  enableDevtools?: boolean;
  /**
   * `syncMode` defines the synchronization mode of the document.
   * Defaults to `SyncMode.Realtime`.
   */
  syncMode?: SyncMode;
  /**
   * `documentPollInterval` (ms) — only used when `syncMode` is `Polling`.
   * Default: 3000. Applied at attach time.
   */
  documentPollInterval?: number;
  /**
   * `disableGC` declares that this attachment will not produce or consume
   * tombstones. Use only with Counter or primitive workloads; misuse on a
   * document that uses Tree, Text, or Array deletions leads to undefined
   * GC behavior on this client.
   */
  disableGC?: boolean;
  /**
   * `disablePresence` declares that this document does not use presence.
   * Forwarded to both `new Document(...)` and `client.attach(...)`. The
   * server fixates the value on first attach — subsequent attaches
   * inherit the server's value regardless of what this prop carries.
   * Useful for counter-only documents where the per-client presence
   * map would otherwise leak memory.
   */
  disablePresence?: boolean;
  children?: React.ReactNode;
}) => {
  const {
    client,
    loading: clientLoading,
    error: clientError,
    retry: clientRetry,
  } = useYorkie();

  /**
   * Initialize the document store only once per component instance.
   * It prevents creating a new store on every render without using `useMemo`.
   */
  const documentStoreRef = useRef<
    ReturnType<typeof createDocumentStore<R, P>> | undefined
  >(undefined);

  if (!documentStoreRef.current) {
    documentStoreRef.current = createDocumentStore<R, P>({
      doc: undefined,
      root: initialRoot,
      presences: [],
      connection: StreamConnectionStatus.Disconnected,
      update: () => {},
      loading: true,
      error: undefined,
      // Replaced by `useYorkieDocument` once it mounts.
      retry: () => {},
    });
  }

  const documentStore = documentStoreRef.current;

  useYorkieDocument<R, P>(
    client,
    clientLoading,
    clientError,
    docKey,
    initialRoot,
    initialPresence,
    enableDevtools,
    syncMode,
    documentPollInterval,
    disableGC,
    disablePresence,
    documentStore,
    clientRetry,
  );

  return (
    <DocumentContext.Provider value={documentStore}>
      {children}
    </DocumentContext.Provider>
  );
};

/**
 * `useDocument` is a custom hook that returns the complete document context.
 * This hook must be used within a `DocumentProvider`.
 * @returns The complete document context.
 */
export function useDocument<
  R,
  P extends Indexable = Indexable,
>(): DocumentContextType<R, P> {
  const documentStore = useContext(DocumentContext);
  if (!documentStore) {
    throw new Error('useDocument must be used within a DocumentProvider');
  }

  return useSelector(documentStore);
}

/**
 * `createDocumentSelector` is a factory function that provides a selector-based `useDocument` hook.
 * By currying this function, type T can be inferred from the selector function.
 */
export const createDocumentSelector = <
  R,
  P extends Indexable = Indexable,
>() => {
  return <T = DocumentContextType<R, P>,>(
    selector: (state: DocumentContextType<R, P>) => T,
    equalityFn: (a: T, b: T) => boolean = shallowEqual,
  ): T => {
    const documentStore = useContext(DocumentContext);
    if (!documentStore) {
      throw new Error('useDocument must be used within a DocumentProvider');
    }

    return useSelector(documentStore, selector, equalityFn);
  };
};

/**
 * `useRoot` is a custom hook that returns the root object of the document.
 * This hook must be used within a `DocumentProvider`.
 */
export const useRoot = <R,>() => {
  const documentStore = useDocumentStore('useRoot');
  const root = useSelector(documentStore, (store) => store.root);
  return { root: root as R };
};

/**
 * `usePresences` is a custom hook that returns the presences of the document.
 */
export const usePresences = <P extends Indexable = Indexable>() => {
  const documentStore = useDocumentStore('usePresences');
  return useSelector(documentStore, (store) => store.presences) as Array<{
    clientID: string;
    presence: P;
  }>;
};

/**
 * `useConnection` is a custom hook that returns the connection status of the document.
 */
export const useConnection = () => {
  const documentStore = useDocumentStore('useConnection');
  return useSelector(documentStore, (store) => store.connection);
};

/**
 * `useRevisions` is a custom hook that provides revision management methods
 * for the current document. It wraps the client's revision API methods
 * and automatically binds the current client and document.
 * This hook must be used within a `DocumentProvider`.
 */
export const useRevisions = <R, P extends Indexable = Indexable>() => {
  const { client } = useYorkie();
  const documentStore = useDocumentStore('useRevisions');
  const doc = useSelector(documentStore, (store) => store.doc) as
    | Document<R, P>
    | undefined;

  const createRevision = useCallback(
    async (label: string, description?: string): Promise<RevisionSummary> => {
      if (!client || !doc) {
        throw new Error('Client or document is not ready');
      }
      return client.createRevision(doc, label, description);
    },
    [client, doc],
  );

  const listRevisions = useCallback(
    async (options?: {
      pageSize?: number;
      offset?: number;
      isForward?: boolean;
    }): Promise<Array<RevisionSummary>> => {
      if (!client || !doc) {
        throw new Error('Client or document is not ready');
      }
      return client.listRevisions(doc, options);
    },
    [client, doc],
  );

  const getRevision = useCallback(
    async (revisionID: string): Promise<RevisionSummary> => {
      if (!client || !doc) {
        throw new Error('Client or document is not ready');
      }
      return client.getRevision(doc, revisionID);
    },
    [client, doc],
  );

  const restoreRevision = useCallback(
    async (revisionID: string): Promise<void> => {
      if (!client || !doc) {
        throw new Error('Client or document is not ready');
      }
      return client.restoreRevision(doc, revisionID);
    },
    [client, doc],
  );

  return { createRevision, listRevisions, getRevision, restoreRevision };
};

/**
 * `useRemoveDocument` returns a function that removes the current document
 * from the server via `client.remove` (as opposed to `client.detach`).
 * After it resolves the document is gone for every client and the key can
 * be reattached as a fresh document. The returned function rejects until
 * the document is attached, and the removal error is propagated to the
 * caller. This hook must be used within a `DocumentProvider`.
 */
export const useRemoveDocument = <R, P extends Indexable = Indexable>() => {
  const { client } = useYorkie();
  const documentStore = useDocumentStore('useRemoveDocument');
  const doc = useSelector(documentStore, (store) => store.doc) as
    | Document<R, P>
    | undefined;

  return useCallback(async (): Promise<void> => {
    if (!client || !doc) {
      throw new Error('Client or document is not ready');
    }
    await client.remove(doc);
  }, [client, doc]);
};

/**
 * `useDocumentStore` is a custom hook that returns the document store.
 * It also ensures that the hook is used within a `DocumentProvider`.
 */
const useDocumentStore = (hookName: string) => {
  const documentStore = useContext(DocumentContext);
  if (!documentStore) {
    throw new Error(`${hookName} must be used within a DocumentProvider`);
  }
  return documentStore;
};
