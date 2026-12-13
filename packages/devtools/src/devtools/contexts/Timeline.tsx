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

import type { ReactNode, SetStateAction } from 'react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import yorkie, { type Devtools } from '@yorkie-js/sdk';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';
import {
  useCheckpoint,
  useCurrentDocKey,
  useDocEventsForReplay,
  useRecordingControl,
  useYorkieDoc,
} from './YorkieSource';
import {
  advanceReplay,
  createView,
  type ReplayFailure,
  type ReplayState,
} from '../replay';
import {
  LiveSelection,
  followList,
  selectAt,
  deriveSyncStates,
  stepSelection,
  summarizeEvents,
  type ChangeSummary,
  type Checkpoint,
  type SyncState,
  type SyncStates,
  type TimelineEntry,
  type TimelineSelection,
} from '../timeline';

/**
 * `Timeline` is the position the panel shows in the recorded history of the
 * current document, and the actions that move it.
 */
export type Timeline = {
  /** The batches the slider lists, after the presence filter. */
  events: ReadonlyArray<TimelineEntry>;
  /** `events.length`. */
  total: number;
  /** The listed position shown, `null` while nothing is listed. */
  // eslint-disable-next-line @typescript-eslint/no-restricted-types
  selectedIndex: number | null;
  /** Whether the selection follows the tail as batches arrive. */
  isLive: boolean;
  /** The batch at `selectedIndex`, empty while nothing is listed. */
  selectedEvent: Devtools.DocEventsForReplay;
  /** `selectedEvent` read once for every pane, absent when it is empty. */
  selectedChangeInfo: ChangeSummary | undefined;
  /** The event the replay could not apply before the selection, if any. */
  replayFailure: ReplayFailure | undefined;
  /** Counts list replacements; see `useDocEventsForReplay`. */
  syncGeneration: number;
  /** Selects the listed batch at `index`, clamped; the last one goes live. */
  select: (index: number) => void;
  stepBack: () => void;
  stepForward: () => void;
  first: () => void;
  goLive: () => void;
  hidePresenceEvents: boolean;
  /** Toggles the presence filter and goes back to live. */
  setHidePresenceEvents: (next: SetStateAction<boolean>) => void;
  /**
   * The checkpoint the sync states are read against, or `undefined` when the
   * SDK reports none.
   */
  checkpoint?: Checkpoint;
  /** The sync state of every recorded batch that has one. */
  syncStates?: SyncStates;
  /** The sync state of the selected change, if it has one. */
  selectedSyncState?: SyncState;
};

const TimelineContext = createContext<Timeline>(null);

const NoEvents: Devtools.DocEventsForReplay = [];

/**
 * Provides the selected position in the history of the current document, and
 * keeps the replayed document at it.
 *
 * @param props.children - React elements that consume the timeline.
 * @returns A context provider wrapping the given children.
 */
export function TimelineProvider({ children }: { children?: ReactNode }) {
  const currentDocKey = useCurrentDocKey();
  const {
    originalEvents,
    presenceFilteredEvents,
    syncGeneration,
    hidePresenceEvents,
    setHidePresenceEvents: setHidePresence,
  } = useDocEventsForReplay();
  const [, setDoc] = useYorkieDoc();
  const checkpoint = useCheckpoint();
  const { generation: recordingGeneration } = useRecordingControl();
  const [selectedEventIndexInfo, setSelectedEventIndexInfo] =
    useState<TimelineSelection>(LiveSelection);
  const [selectedEvent, setSelectedEvent] =
    useState<Devtools.DocEventsForReplay>(NoEvents);
  // NOTE(hackerwins): The replayed document and how far it got are kept across
  // renders so that following the tail applies only the appended events. A
  // ref, not state: advancing it must not render the panel again.
  const replayRef =
    useRef<ReplayState<InstanceType<typeof yorkie.Document>>>(undefined);
  const [replayFailure, setReplayFailure] = useState<ReplayFailure>();
  const events = hidePresenceEvents ? presenceFilteredEvents : originalEvents;
  const total = events.length;

  useEffect(() => {
    // NOTE(hackerwins): `followList` follows the tail when the user was on it
    // and keeps a held position the new list still reaches.
    setSelectedEventIndexInfo((prev) => followList(prev, events.length));
    if (events.length === 0) {
      // NOTE(hackerwins): The replay effect below returns early while the index
      // is null, so the detail pane would keep showing the event of the
      // previously selected document. Clear it here.
      setSelectedEvent(NoEvents);
      replayRef.current = undefined;
      setReplayFailure(undefined);
    }
  }, [events]);

  useEffect(() => {
    if (selectedEventIndexInfo.index === null) return;

    // NOTE(hackerwins): While the user follows the tail, every appended event
    // moves the selection, and rebuilding from an empty document each time
    // made one change cost as much as the whole history. `advanceReplay`
    // keeps the replayed document and applies only what lies past it, and
    // rebuilds when it cannot: the list was replaced (`syncGeneration`), the
    // document or the presence filter changed, or the target lies before what
    // was applied.
    //
    // The replay assumes the log is a complete history from the document's
    // start, and a log that is not one makes it throw: an operation whose
    // target this replay never created, a position no node of its root
    // resolves. The SDK avoids that by seeding a dropped recording with a
    // snapshot of the document it restarts from (`resetDevtoolsRecording`),
    // but the panel cannot verify that a log it was handed is complete, and
    // the alternative to stopping is the error boundary replacing the whole
    // panel. `advanceReplay` shows the state before the event that could not
    // be applied instead, and it is reported in the console and the History
    // toolbar.
    const outcome = advanceReplay(
      replayRef.current,
      { docKey: currentDocKey, syncGeneration, hidePresenceEvents },
      originalEvents,
      selectedEventIndexInfo.index,
      () => new yorkie.Document(currentDocKey),
      (doc, entry) => doc.applyDocEventsForReplay(entry.event),
    );
    if (outcome.thrown) {
      console.error(
        `[YD] Failed to replay event ${outcome.thrown.index} of ` +
          `${currentDocKey}. Showing the document as of the previous event.`,
        outcome.thrown.error,
      );
    }
    replayRef.current = outcome.state;
    setReplayFailure(outcome.failure);

    // NOTE(hackerwins): The document is mutated in place while following the
    // tail, and the Document and Presence tabs re-read it in effects keyed on
    // its identity, so each step that changed it hands them a fresh view.
    if (outcome.docChanged) {
      setDoc(createView(outcome.state.doc));
    }
    setSelectedEvent(events[selectedEventIndexInfo.index]?.event || NoEvents);
    // NOTE(hackerwins): `syncGeneration` belongs in the dependencies. When a
    // re-announced document answers with a new list and the held index stays
    // valid, this effect is the only thing that rebuilds the replayed document;
    // without it the panel keeps rendering the previous instance's tree. It
    // counts replacements rather than watching the list, so an appended event
    // does not re-run a full replay while the user is holding a past position.
  }, [selectedEventIndexInfo, syncGeneration]);

  // NOTE(hackerwins): History rendered the selected batch by decoding every
  // change in it (`Change.fromStruct`, `toTestString` per operation) on each
  // of its renders, which while following the tail is every partial sync. It
  // is read here once per selected batch and shared by every pane.
  // NOTE(hackerwins): An imported recording, or the live one it gave way to,
  // is another history, so the position held in the previous one means
  // nothing there. It opens on its latest change, as a document switch does.
  const recordingGenerationRef = useRef(recordingGeneration);
  useEffect(() => {
    if (recordingGenerationRef.current === recordingGeneration) return;
    recordingGenerationRef.current = recordingGeneration;
    setSelectedEventIndexInfo(followList(LiveSelection, events.length));
  }, [recordingGeneration, events]);

  const syncStates = useMemo(
    () => deriveSyncStates(originalEvents, checkpoint),
    [originalEvents, checkpoint],
  );
  const selectedSyncState =
    selectedEvent.length === 0
      ? undefined
      : syncStates.byEvent.get(selectedEvent);

  const selectedChangeInfo = useMemo(
    () =>
      selectedEvent.length === 0 ? undefined : summarizeEvents(selectedEvent),
    [selectedEvent],
  );

  const select = useCallback(
    (index: number) => setSelectedEventIndexInfo(selectAt(index, total)),
    [total],
  );
  const stepBack = useCallback(
    () => setSelectedEventIndexInfo((prev) => stepSelection(prev, -1, total)),
    [total],
  );
  const stepForward = useCallback(
    () => setSelectedEventIndexInfo((prev) => stepSelection(prev, 1, total)),
    [total],
  );
  const first = useCallback(
    () => setSelectedEventIndexInfo(selectAt(0, total)),
    [total],
  );
  const goLive = useCallback(
    () => setSelectedEventIndexInfo(selectAt(total - 1, total)),
    [total],
  );
  const setHidePresenceEvents = useCallback(
    (next: SetStateAction<boolean>) => {
      const value =
        typeof next === 'function' ? next(hidePresenceEvents) : next;
      // NOTE(hackerwins): Setting the value it already has leaves the list as
      // it is, so no list change would follow to move a cleared selection
      // onto the tail; it would stay null with changes listed.
      if (value === hidePresenceEvents) return;
      // NOTE(hackerwins): A listed index names a different batch once the
      // filter flips, so the selection goes back to the tail. The list change
      // that follows moves it onto the new last batch.
      setSelectedEventIndexInfo(LiveSelection);
      setHidePresence(value);
    },
    [hidePresenceEvents, setHidePresence],
  );

  const timeline = useMemo<Timeline>(
    () => ({
      events,
      total,
      selectedIndex: selectedEventIndexInfo.index,
      isLive: selectedEventIndexInfo.isLast,
      selectedEvent,
      selectedChangeInfo,
      replayFailure,
      syncGeneration,
      select,
      stepBack,
      stepForward,
      first,
      goLive,
      hidePresenceEvents,
      setHidePresenceEvents,
      checkpoint,
      syncStates,
      selectedSyncState,
    }),
    [
      checkpoint,
      syncStates,
      selectedSyncState,
      events,
      total,
      selectedEventIndexInfo,
      selectedEvent,
      selectedChangeInfo,
      replayFailure,
      syncGeneration,
      select,
      stepBack,
      stepForward,
      first,
      goLive,
      hidePresenceEvents,
      setHidePresenceEvents,
    ],
  );

  return (
    <TimelineContext.Provider value={timeline}>
      {children}
    </TimelineContext.Provider>
  );
}

/**
 * Hook to access the selected position in the history of the current
 * document and the actions that move it.
 *
 * @throws YorkieError if called outside of a TimelineProvider.
 * @returns The timeline of the current document.
 */
export function useTimeline(): Timeline {
  const value = useContext(TimelineContext);
  if (value === null) {
    throw new YorkieError(
      Code.ErrContextNotProvided,
      'useTimeline should be used within TimelineProvider',
    );
  }
  return value;
}
