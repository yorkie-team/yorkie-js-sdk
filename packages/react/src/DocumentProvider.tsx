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
} from '@yorkie-js/sdk';
import { useYorkie } from './YorkieProvider';
import { createDocumentStore } from './createDocumentStore';
import { useSelector } from './useSelector';
import { Store } from './createStore';
import { shallowEqual } from './shallowEqual';

/**
 * `useYorkieDocument` is a custom hook that initializes a Yorkie document.
 * @param client
 * @param clientLoading
 * @param clientError
 * @param docKey
 * @param initialRoot
 * @param initialPresence
 * @param docStore
 * @param docOpts
 * @returns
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
) {
  const initialRootRef = useRef(initialRoot);
  const initialPresenceRef = useRef(initialPresence);
  const [didMount, setDidMount] = useState(false);

  // NOTE(hackerwins): In StrictMode, the component will call twice
  // useEffect in development mode. To prevent attaching a document
  // twice, attach a document after the mounting.
  useEffect(() => {
    setDidMount(true);
  }, []);

  useEffect(() => {
    if (clientError) {
      docStore.setState((state) => ({
        ...state,
        loading: false,
        error: clientError,
      }));
      return;
    }

    if (!client || clientLoading || !didMount) {
      docStore.setState((state) => ({
        ...state,
        loading: true,
      }));
      return;
    }

    docStore.setState((state) => ({
      ...state,
      loading: true,
      error: undefined,
    }));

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

    /**
     * `attachDocument` attaches a new document to the client.
     */
    async function attachDocument() {
      try {
        await client?.attach(newDoc, {
          initialRoot: initialRootRef.current,
          initialPresence: initialPresenceRef.current,
          syncMode,
          documentPollInterval,
          disableGC,
          disablePresence,
        });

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

        docStore.setState((state) => ({
          ...state,
          doc: newDoc,
          root: newDoc.getRoot(),
          presences: newDoc.getPresences(),
          update,
        }));
      } catch (err) {
        docStore.setState((state) => ({
          ...state,
          error:
            err instanceof Error ? err : new Error('Failed to attach document'),
        }));
      } finally {
        docStore.setState((state) => ({
          ...state,
          loading: false,
        }));
      }
    }

    attachDocument();

    return () => {
      if (client && client.has(docKey)) {
        // `detach` can fail, and an unmount cleanup has nowhere to put the
        // failure: the component is already going away, and an exception
        // thrown here aborts the rest of this cleanup (the subscriptions and
        // the devtools teardown below). It can also fail *synchronously* —
        // before the detach RPC is ever enqueued — when the client is no
        // longer activated or the document is mid-recovery, so both sides of
        // the call are covered.
        try {
          void Promise.resolve(client.detach(newDoc)).catch(() => {});
        } catch {
          // The detach could not even be started. Nothing a cleanup can do.
        }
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
  const { client, loading: clientLoading, error: clientError } = useYorkie();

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
