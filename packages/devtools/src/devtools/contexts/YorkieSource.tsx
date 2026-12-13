/*
 * Copyright 2024 The Yorkie Authors. All rights reserved.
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

import type { Dispatch, ReactNode, SetStateAction } from 'react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';

import { Devtools, type SDKToPanelMessage } from '@yorkie-js/sdk';
import { connectPort, sendToSDK } from '../../port';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';
import {
  appendToLists,
  buildLists,
  toCheckpoint,
  type Checkpoint,
  type TimelineEntry,
  type TimelineLists,
} from '../timeline';
import { isDocNotification, isReplayEventList } from '../guards';
import { MaxReplayBatches } from '../recording';

export { DocEventScope, getDocEventsScope } from '../timeline';
// NOTE(hackerwins): The guards live in a module without the port, so code that
// validates a recording can be tested without mocking it.
export { isDocNotification, isReplayEventList } from '../guards';

const DocKeyContext = createContext<string>(null);
const DocListContext = createContext<{
  docKeys: Array<string>;
  selectDocument: (docKey: string) => void;
}>(null);
const YorkieDocContext = createContext(null);
/**
 * `DocEventsForReplay` is the recorded list of the current document as every
 * consumer reads it.
 */
type DocEventsForReplay = {
  /** Every recorded batch, in order, with its scope. */
  originalEvents: ReadonlyArray<TimelineEntry>;
  /** The batches the slider lists: `originalEvents` while presence shows. */
  presenceFilteredEvents: ReadonlyArray<TimelineEntry>;
  // `syncGeneration` counts the times the event list was REPLACED rather than
  // appended to. Consumers that cache something derived from the whole list
  // watch this instead of the list itself, so a partial sync does not make
  // them recompute.
  syncGeneration: number;
  hidePresenceEvents: boolean;
  setHidePresenceEvents: Dispatch<SetStateAction<boolean>>;
};
const DocEventsForReplayContext = createContext<DocEventsForReplay>(null);

/**
 * `ReplayListState` is the recorded list with the filter it was built for.
 */
type ReplayListState = TimelineLists & {
  syncGeneration: number;
  hidePresenceEvents: boolean;
};

type ReplayListAction =
  | { type: 'reset' }
  | { type: 'full'; events: Array<Devtools.DocEventsForReplay> }
  | { type: 'append'; event: Devtools.DocEventsForReplay }
  | { type: 'hide-presence'; next: SetStateAction<boolean> };

/**
 * `reduceReplayList` keeps the recorded list and both of its listed forms.
 *
 * NOTE(hackerwins): The scope of a batch and whether the filter hides it used
 * to be looked up in each consumer over the whole list, so every partial sync
 * re-ran it for every batch, once in the panel and once in History. The list
 * is built here once: a full sync or a filter toggle builds it from scratch,
 * and an append looks up the appended batch only.
 */
function reduceReplayList(
  state: ReplayListState,
  action: ReplayListAction,
): ReplayListState {
  switch (action.type) {
    case 'reset':
      // NOTE(hackerwins): Clearing the list is not a replacement the replay
      // has to rebuild for: the empty list clears the replay on its own, so
      // `syncGeneration` stays as it is.
      return { ...state, ...buildLists([], state.hidePresenceEvents) };
    case 'full':
      return {
        ...state,
        ...buildLists(action.events, state.hidePresenceEvents),
        syncGeneration: state.syncGeneration + 1,
      };
    case 'append':
      return {
        ...state,
        ...appendToLists(state, action.event, state.hidePresenceEvents),
      };
    case 'hide-presence': {
      const hidePresenceEvents =
        typeof action.next === 'function'
          ? action.next(state.hidePresenceEvents)
          : action.next;
      if (hidePresenceEvents === state.hidePresenceEvents) return state;
      return {
        ...state,
        ...buildLists(
          state.entries.map((entry) => entry.event),
          hidePresenceEvents,
        ),
        hidePresenceEvents,
      };
    }
  }
}

const InitialReplayList: ReplayListState = {
  entries: [],
  visible: [],
  syncGeneration: 0,
  hidePresenceEvents: false,
};
/**
 * `MaxNotifications` caps the notifications the panel keeps for the document
 * it shows.
 *
 * NOTE(hackerwins): It matches the cap the SDK records per document
 * (`DefaultMaxRecordedNotifications`), so a full list arrives whole. Partial
 * messages keep arriving while the panel stays open, and without the cap the
 * list grows for as long as the page runs. The oldest go first: notifications
 * are not replayed, so nothing depends on them.
 */
export const MaxNotifications = 500;

/**
 * `keepLatestNotifications` returns the latest `MaxNotifications` of the given
 * list, or the list itself when it is within the cap.
 */
const keepLatestNotifications = (
  notifications: Array<Devtools.DocNotification>,
): Array<Devtools.DocNotification> =>
  notifications.length > MaxNotifications
    ? notifications.slice(-MaxNotifications)
    : notifications;

// NOTE(hackerwins): `MaxReplayBatches` lives with the file format, which
// refuses a longer recording; it is re-exported for the provider's callers.
export { MaxReplayBatches };

/**
 * `Recording` is a recording as the panel exports it and imports it back.
 */
export type Recording = {
  docKey: string;
  events: Array<Devtools.DocEventsForReplay>;
  notifications: Array<Devtools.DocNotification>;
  checkpoint?: Checkpoint;
};

/**
 * `RecordingControl` swaps the live recording for an imported one and back,
 * and hands out the recording the panel shows.
 */
export type RecordingControl = {
  isImported: boolean;
  importedFrom?: string;
  /**
   * `importRecording` shows the given recording in place of the live one.
   * It throws when `events` is not a list of replay batches.
   */
  importRecording(rec: Recording & { source: string }): void;
  /** `leaveImport` goes back to the live document. */
  leaveImport(): void;
  exportCurrent(): Recording & { sdkVersion?: string };
  /**
   * `generation` counts the times a recording was imported or left, so the
   * timeline can move to the latest change of the recording it now shows.
   */
  generation: number;
};

const DocNotificationsContext =
  createContext<Array<Devtools.DocNotification>>(null);
// NOTE(hackerwins): `undefined` is a real value here, meaning the SDK has not
// reported a checkpoint (it predates `doc::checkpoint`), so the context default
// is `null`.
// eslint-disable-next-line @typescript-eslint/no-restricted-types
const CheckpointContext = createContext<Checkpoint | undefined | null>(null);
const RecordingControlContext = createContext<RecordingControl>(null);
// NOTE(hackerwins): `undefined` is a real value here, meaning the SDK on the
// page did not announce its version, so the context default is `null`.
// eslint-disable-next-line @typescript-eslint/no-restricted-types
const SDKVersionContext = createContext<string | undefined | null>(null);

type Props = {
  children?: ReactNode;
};

/**
 * Provides the current document key and events for replay.
 *
 * @param props.children - React elements that consume the document context.
 * @returns A context provider wrapping the given children.
 */
export function YorkieSourceProvider({ children }: Props) {
  const [currentDocKey, setCurrentDocKey] = useState<string>('');
  // NOTE(hackerwins): `handleSDKMessage` is registered once per port, so it
  // cannot read `currentDocKey` from the closure. The ref mirrors the state.
  const currentDocKeyRef = useRef<string>('');
  const [docKeys, setDocKeys] = useState<Array<string>>([]);
  // NOTE(chacha912): `handleSDKMessage` is registered once per port and cannot
  // read the state from its closure, so the list is held here and the state
  // follows it. The ref is written before the state on purpose: two documents
  // leaving one after the other arrive as two messages in the same tick, and a
  // ref that lagged behind would let the second one pick the first one's key,
  // which has already gone.
  const docKeysRef = useRef<Array<string>>([]);
  const setDocKeyList = useCallback((next: Array<string>) => {
    docKeysRef.current = next;
    setDocKeys(next);
  }, []);
  const [doc, setDoc] = useState(null);
  const [replayList, dispatchReplayList] = useReducer(
    reduceReplayList,
    InitialReplayList,
  );
  const [docNotifications, setDocNotifications] = useState<
    Array<Devtools.DocNotification>
  >([]);

  const [sdkVersion, setSDKVersion] = useState<string | undefined>(undefined);
  const [checkpoint, setCheckpoint] = useState<Checkpoint | undefined>();
  // NOTE(hackerwins): While a recording is imported, `handleSDKMessage` keeps
  // the list of documents on the page up to date but drops what would replace
  // the imported lists. The ref holds the live document to return to, and is
  // read by the handler, which cannot read state from its closure.
  const importRef = useRef<{ liveDocKey: string } | undefined>(undefined);
  const [imported, setImported] = useState<{ source: string } | undefined>();
  const [recordingGeneration, setRecordingGeneration] = useState(0);

  // filter out presence events
  const setHidePresenceEvents = useCallback(
    (next: SetStateAction<boolean>) =>
      dispatchReplayList({ type: 'hide-presence', next }),
    [],
  );

  const resetDocument = () => {
    setSDKVersion(undefined);
    docKeysRef.current = [];
    setDocKeys([]);
    // NOTE(hackerwins): A reload of the inspected page takes the live
    // document away, not the recording the user imported.
    if (importRef.current) {
      importRef.current = { liveDocKey: '' };
      return;
    }
    currentDocKeyRef.current = '';
    setCurrentDocKey('');
    dispatchReplayList({ type: 'reset' });
    setDocNotifications([]);
    setCheckpoint(undefined);
    setDoc(null);
  };

  const selectDocument = useCallback((docKey: string) => {
    if (importRef.current) {
      importRef.current = undefined;
      setImported(undefined);
      setRecordingGeneration((n) => n + 1);
    }
    currentDocKeyRef.current = docKey;
    setCurrentDocKey(docKey);
    dispatchReplayList({ type: 'reset' });
    setDocNotifications([]);
    setCheckpoint(undefined);
    setDoc(null);
    sendToSDK({ msg: 'devtools::subscribe', docKey });
  }, []);

  const handleSDKMessage = useCallback(
    (message: SDKToPanelMessage) => {
      switch (message.msg) {
        case 'refresh-devtools':
          resetDocument();
          sendToSDK({ msg: 'devtools::connect' });
          break;
        case 'doc::available':
          // NOTE(hackerwins): Older SDKs do not send `sdkVersion`. Keeping the
          // latest value, missing included, means a page reloaded onto an
          // older SDK does not keep the previous release's version.
          setSDKVersion(
            typeof message.sdkVersion === 'string'
              ? message.sdkVersion
              : undefined,
          );
          if (!docKeysRef.current.includes(message.docKey)) {
            setDocKeyList([...docKeysRef.current, message.docKey]);
          }
          if (importRef.current) {
            // NOTE(hackerwins): Remember where to go back to, but do not
            // subscribe: the answer would replace the imported recording.
            if (!importRef.current.liveDocKey) {
              importRef.current = { liveDocKey: message.docKey };
            }
            break;
          }
          if (!currentDocKeyRef.current) {
            // NOTE(hackerwins): Adopt the first document that announces itself,
            // and keep the user's choice when another one shows up later.
            selectDocument(message.docKey);
          } else if (currentDocKeyRef.current === message.docKey) {
            // NOTE(hackerwins): A document re-announces itself on every
            // `devtools::connect`, which the panel re-issues whenever the
            // inspected tab finishes loading. Resetting here would throw away the
            // history position the user is looking at, so only re-subscribe.
            sendToSDK({
              msg: 'devtools::subscribe',
              docKey: message.docKey,
            });
          }
          break;
        case 'doc::unavailable': {
          const remaining = docKeysRef.current.filter(
            (key) => key !== message.docKey,
          );
          setDocKeyList(remaining);
          if (importRef.current) {
            if (importRef.current.liveDocKey === message.docKey) {
              importRef.current = { liveDocKey: remaining[0] ?? '' };
            }
            break;
          }
          if (currentDocKeyRef.current !== message.docKey) break;
          // NOTE(chacha912): The document the user was watching is gone. The
          // selector only appears for two or more documents, so leaving the
          // choice empty would strand a single-document page with no way back.
          if (remaining.length > 0) {
            selectDocument(remaining[0]);
          } else {
            resetDocument();
          }
          break;
        }
        case 'doc::sync::full':
          if (importRef.current) break;
          // NOTE(hackerwins): An SDK that ignores the subscribed key answers for
          // every document on the page. Drop what the panel did not ask for.
          if (message.docKey !== currentDocKeyRef.current) break;
          // TODO(chacha912): Notify the user that they need to use the latest version of Yorkie-JS-SDK.
          // NOTE(hackerwins): Anything running in the inspected page can post
          // a message the relay forwards verbatim. A malformed list must be
          // dropped here instead of taking the panel to the error boundary.
          // The whole message goes when one entry is malformed: replaying a
          // list with a gap would show a document the page never had.
          if (
            !Array.isArray(message.events) ||
            !message.events.every(isReplayEventList)
          ) {
            break;
          }
          dispatchReplayList({ type: 'full', events: message.events });
          // NOTE(hackerwins): The checkpoint's `since` indexes the list just
          // replaced. The SDK sends a fresh one right after the lists.
          setCheckpoint(undefined);
          break;
        case 'doc::sync::partial':
          if (importRef.current) break;
          if (message.docKey !== currentDocKeyRef.current) break;
          if (!isReplayEventList(message.event)) break;
          dispatchReplayList({ type: 'append', event: message.event });
          break;
        case 'doc::notification::full':
          if (importRef.current) break;
          if (message.docKey !== currentDocKeyRef.current) break;
          // NOTE(hackerwins): Anything running in the inspected page can post
          // a message the relay forwards verbatim, and the panel has no error
          // boundary. The replay path guards the same way one case above.
          if (!Array.isArray(message.notifications)) break;
          setDocNotifications(
            keepLatestNotifications(
              message.notifications.filter(isDocNotification),
            ),
          );
          break;
        case 'doc::notification::partial':
          if (importRef.current) break;
          if (message.docKey !== currentDocKeyRef.current) break;
          if (!isDocNotification(message.notification)) break;
          setDocNotifications((notifications) =>
            keepLatestNotifications([...notifications, message.notification]),
          );
          break;
        case 'doc::checkpoint': {
          if (importRef.current) break;
          if (message.docKey !== currentDocKeyRef.current) break;
          const next = toCheckpoint(message);
          if (next) setCheckpoint(next);
          break;
        }
      }
    },
    [selectDocument],
  );

  const handlePortDisconnect = useCallback(() => {
    resetDocument();
  }, [resetDocument]);

  useEffect(() => {
    connectPort(handleSDKMessage, handlePortDisconnect);

    const tabID = chrome.devtools.inspectedWindow.tabId;
    const handleInspectedTabUpdate = (id, { status }) => {
      // NOTE(chacha912): The inspected window is reloaded, so we should reconnect the port.
      if (status === 'complete' && tabID === id) {
        connectPort(handleSDKMessage, handlePortDisconnect);
      }
    };
    chrome.tabs.onUpdated.addListener(handleInspectedTabUpdate);
    return () => {
      chrome.tabs.onUpdated.removeListener(handleInspectedTabUpdate);
    };
  }, []);

  const docList = useMemo(
    () => ({ docKeys, selectDocument }),
    [docKeys, selectDocument],
  );

  // NOTE(hackerwins): Every provider value below is rebuilt whenever this
  // component renders, and a notification arrives on its own state update. An
  // inline object would therefore repaint History, Document and Presence on
  // every notification, even while the list is collapsed.
  const eventsForReplay = useMemo(
    () => ({
      originalEvents: replayList.entries,
      presenceFilteredEvents: replayList.visible,
      syncGeneration: replayList.syncGeneration,
      hidePresenceEvents: replayList.hidePresenceEvents,
      setHidePresenceEvents,
    }),
    [replayList, setHidePresenceEvents],
  );
  const yorkieDoc = useMemo(() => [doc, setDoc], [doc]);

  // NOTE(hackerwins): `exportCurrent` reads the latest lists through a ref, so
  // the control does not change, and repaint its consumers, on every append.
  const latestRef = useRef<Recording & { sdkVersion?: string }>(undefined);
  latestRef.current = {
    docKey: currentDocKey,
    events: replayList.entries.map((entry) => entry.event),
    notifications: docNotifications,
    checkpoint,
    sdkVersion: imported ? undefined : sdkVersion,
  };

  const importRecording = useCallback((rec: Recording & { source: string }) => {
    // NOTE(hackerwins): A file can hold anything, and the panel has no error
    // boundary around the replay. The whole recording is refused when one
    // batch is malformed, as a full sync is: a list with a gap replays a
    // document the page never had.
    if (
      typeof rec !== 'object' ||
      rec === null ||
      typeof rec.docKey !== 'string' ||
      !Array.isArray(rec.events) ||
      !rec.events.every(isReplayEventList)
    ) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'The recording has no valid list of changes',
      );
    }
    // NOTE(hackerwins): `parseRecording` already refuses a longer file. The
    // slice guards other callers: the replay starts from an empty document,
    // so it keeps the first batches, since dropping the oldest would replay
    // the rest onto a root that never had them.
    const events = rec.events.slice(0, MaxReplayBatches);
    const notifications = Array.isArray(rec.notifications)
      ? keepLatestNotifications(rec.notifications.filter(isDocNotification))
      : [];
    importRef.current = {
      liveDocKey: importRef.current
        ? importRef.current.liveDocKey
        : currentDocKeyRef.current,
    };
    setImported({ source: String(rec.source ?? '') });
    setRecordingGeneration((n) => n + 1);
    currentDocKeyRef.current = rec.docKey;
    setCurrentDocKey(rec.docKey);
    dispatchReplayList({ type: 'full', events });
    setDocNotifications(notifications);
    setCheckpoint(toCheckpoint(rec.checkpoint));
    setDoc(null);
  }, []);

  const leaveImport = useCallback(() => {
    if (!importRef.current) return;
    const { liveDocKey } = importRef.current;
    const next = docKeysRef.current.includes(liveDocKey)
      ? liveDocKey
      : docKeysRef.current[0];
    if (next) {
      // NOTE(hackerwins): Subscribing is how a document switch gets its lists,
      // so the live document comes back with a fresh full sync.
      selectDocument(next);
      return;
    }
    importRef.current = undefined;
    setImported(undefined);
    setRecordingGeneration((n) => n + 1);
    currentDocKeyRef.current = '';
    setCurrentDocKey('');
    dispatchReplayList({ type: 'reset' });
    setDocNotifications([]);
    setCheckpoint(undefined);
    setDoc(null);
  }, [selectDocument]);

  const exportCurrent = useCallback(() => {
    const { checkpoint: cp, sdkVersion: version, ...rest } = latestRef.current;
    return {
      ...rest,
      ...(cp ? { checkpoint: cp } : {}),
      ...(version !== undefined ? { sdkVersion: version } : {}),
    };
  }, []);

  const recordingControl = useMemo<RecordingControl>(
    () => ({
      isImported: !!imported,
      importedFrom: imported?.source,
      importRecording,
      leaveImport,
      exportCurrent,
      generation: recordingGeneration,
    }),
    [
      imported,
      importRecording,
      leaveImport,
      exportCurrent,
      recordingGeneration,
    ],
  );

  return (
    <DocKeyContext.Provider value={currentDocKey}>
      <DocListContext.Provider value={docList}>
        <DocEventsForReplayContext.Provider value={eventsForReplay}>
          <DocNotificationsContext.Provider value={docNotifications}>
            <YorkieDocContext.Provider value={yorkieDoc}>
              <SDKVersionContext.Provider value={sdkVersion}>
                <CheckpointContext.Provider value={checkpoint}>
                  <RecordingControlContext.Provider value={recordingControl}>
                    {children}
                  </RecordingControlContext.Provider>
                </CheckpointContext.Provider>
              </SDKVersionContext.Provider>
            </YorkieDocContext.Provider>
          </DocNotificationsContext.Provider>
        </DocEventsForReplayContext.Provider>
      </DocListContext.Provider>
    </DocKeyContext.Provider>
  );
}

/**
 * Hook to access the current document key.
 *
 * @throws YorkieError if called outside of a YorkieSourceProvider.
 * @returns The current document key.
 */
export function useCurrentDocKey() {
  const value = useContext(DocKeyContext);
  if (value === undefined) {
    throw new YorkieError(
      Code.ErrContextNotProvided,
      'useCurrentDocKey should be used within YorkieSourceProvider',
    );
  }
  return value;
}

/**
 * Hook to access the documents found in the page and to switch between them.
 *
 * @throws YorkieError if called outside of a YorkieSourceProvider.
 * @returns The available document keys and a function to select one of them.
 */
export function useDocList() {
  const value = useContext(DocListContext);
  // NOTE(hackerwins): `createContext` is given a `null` default, so the guard
  // has to test for `null`. Comparing against `undefined` never fires and the
  // caller dies destructuring instead.
  if (value === null) {
    throw new YorkieError(
      Code.ErrContextNotProvided,
      'useDocList should be used within YorkieSourceProvider',
    );
  }
  return value;
}

/**
 * Hook to access the current Yorkie document.
 *
 * @throws YorkieError if called outside of a YorkieSourceProvider.
 * @returns The current Yorkie document.
 */
export function useYorkieDoc() {
  const value = useContext(YorkieDocContext);
  if (value === undefined) {
    throw new YorkieError(
      Code.ErrContextNotProvided,
      'useYorkieDoc should be used within YorkieSourceProvider',
    );
  }
  return value;
}

/**
 * Hook to access the notifications of the current document, oldest first.
 *
 * NOTE(hackerwins): The guard checks for `null` because `createContext(null)`
 * hands `null`, not `undefined`, to a consumer rendered outside the provider.
 *
 * @throws YorkieError if called outside of a YorkieSourceProvider.
 * @returns The notifications recorded for the current document.
 */
export function useDocNotifications() {
  const value = useContext(DocNotificationsContext);
  if (value === null) {
    throw new YorkieError(
      Code.ErrContextNotProvided,
      'useDocNotifications should be used within YorkieSourceProvider',
    );
  }
  return value;
}

/**
 * Hook to access the version of `@yorkie-js/sdk` running in the inspected
 * page, as announced on `doc::available`.
 *
 * @throws YorkieError if called outside of a YorkieSourceProvider.
 * @returns The SDK version, or `undefined` when the SDK did not send one.
 */
export function useSDKVersion(): string | undefined {
  const value = useContext(SDKVersionContext);
  if (value === null) {
    throw new YorkieError(
      Code.ErrContextNotProvided,
      'useSDKVersion should be used within YorkieSourceProvider',
    );
  }
  return value;
}

/**
 * Hook to access the recorded events of the current document for replay.
 *
 * @throws YorkieError if called outside of a YorkieSourceProvider.
 * @returns The recorded events with their scope, the ones the slider lists,
 * and the presence filter.
 */
export function useDocEventsForReplay(): DocEventsForReplay {
  const value = useContext(DocEventsForReplayContext);
  if (value === null) {
    throw new YorkieError(
      Code.ErrContextNotProvided,
      'useDocEventsForReplay should be used within YorkieSourceProvider',
    );
  }
  return value;
}

/**
 * Hook to access the checkpoint of the current document, as the SDK last
 * reported it.
 *
 * @throws YorkieError if called outside of a YorkieSourceProvider.
 * @returns The checkpoint, or `undefined` when the SDK has not reported one:
 * it predates `doc::checkpoint`, or a document switch has not been answered.
 */
export function useCheckpoint(): Checkpoint | undefined {
  const value = useContext(CheckpointContext);
  if (value === null) {
    throw new YorkieError(
      Code.ErrContextNotProvided,
      'useCheckpoint should be used within YorkieSourceProvider',
    );
  }
  return value;
}

/**
 * Hook to import a recording in place of the live document, go back, and
 * export the recording the panel shows.
 *
 * @throws YorkieError if called outside of a YorkieSourceProvider.
 * @returns The recording control.
 */
export function useRecordingControl(): RecordingControl {
  const value = useContext(RecordingControlContext);
  if (value === null) {
    throw new YorkieError(
      Code.ErrContextNotProvided,
      'useRecordingControl should be used within YorkieSourceProvider',
    );
  }
  return value;
}
