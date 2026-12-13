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

import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState } from 'react';
import yorkie from '@yorkie-js/sdk';
import { useResizable } from 'react-resizable-layout';
import { SelectedNodeProvider } from '../contexts/SelectedNode';
import { SelectedPresenceProvider } from '../contexts/SelectedPresence';
import {
  YorkieSourceProvider,
  useCurrentDocKey,
  useDocEventsForReplay,
  useYorkieDoc,
} from '../contexts/YorkieSource';
import { Document } from '../tabs/Document';
import { Presence } from '../tabs/Presence';
import { History } from '../tabs/History';
import { Notifications } from '../tabs/Notifications';
import { Separator } from '../components/ResizableSeparator';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { VersionNotice } from '../components/VersionNotice';
import {
  createView,
  planReplay,
  replayLength,
  runReplay,
  visibleIndex,
  type ReplayFailure,
  type ReplayProgress,
} from '../replay';

const Panel = () => {
  const currentDocKey = useCurrentDocKey();
  const {
    originalEvents,
    presenceFilteredEvents,
    syncGeneration,
    hidePresenceEvents,
  } = useDocEventsForReplay();
  const [, setDoc] = useYorkieDoc();
  const [selectedEventIndexInfo, setSelectedEventIndexInfo] = useState({
    index: null,
    isLast: true,
  });
  const [selectedEvent, setSelectedEvent] = useState([]);
  // NOTE(hackerwins): The replayed document and how far it got are kept across
  // renders so that following the tail applies only the appended events. A
  // ref, not state: advancing it must not render the panel again.
  const replayRef = useRef<{
    doc: InstanceType<typeof yorkie.Document>;
    progress: ReplayProgress;
  }>(undefined);
  const [replayFailure, setReplayFailure] = useState<ReplayFailure>();
  const {
    isDragging: isHistoryDragging,
    position: historyH,
    separatorProps: historySeparatorProps,
  } = useResizable({
    axis: 'y',
    initial: 40,
  });
  const {
    isDragging: isDocumentDragging,
    position: documentW,
    separatorProps: documentSeparatorProps,
  } = useResizable({
    axis: 'x',
    initial: 300,
  });
  const [hidePresenceTab, setHidePresenceTab] = useState(false);
  const events = hidePresenceEvents ? presenceFilteredEvents : originalEvents;

  useEffect(() => {
    if (events.length === 0) {
      // NOTE(chacha912): If there are no events, reset the SelectedEventIndexInfo.
      setSelectedEventIndexInfo({
        index: null,
        isLast: true,
      });
      // NOTE(hackerwins): The replay effect below returns early while the index
      // is null, so the detail pane would keep showing the event of the
      // previously selected document. Clear it here.
      setSelectedEvent([]);
      replayRef.current = undefined;
      setReplayFailure(undefined);
      return;
    }

    // NOTE(hackerwins): A re-announced document replaces the list with its own,
    // which can be shorter than the position the user is holding. Follow the
    // tail when the user was on it, and otherwise keep their position unless
    // the new list no longer reaches it.
    if (
      selectedEventIndexInfo.isLast ||
      selectedEventIndexInfo.index === null ||
      selectedEventIndexInfo.index > events.length - 1
    ) {
      setSelectedEventIndexInfo({
        index: events.length - 1,
        isLast: true,
      });
    }
  }, [events]);

  useEffect(() => {
    if (selectedEventIndexInfo.index === null) return;

    // NOTE(hackerwins): While the user follows the tail, every appended event
    // moves the selection, and rebuilding from an empty document each time
    // made one change cost as much as the whole history. `planReplay` keeps
    // the replayed document and applies only what lies past it, and rebuilds
    // when it cannot: the list was replaced (`syncGeneration`), the document
    // or the presence filter changed, or the target lies before what was
    // applied. `replayLength` maps the listed index to original events, since
    // hidden presence events are applied too.
    const key = {
      docKey: currentDocKey,
      syncGeneration,
      hidePresenceEvents,
    };
    const target = replayLength(originalEvents, selectedEventIndexInfo.index);
    const prev = replayRef.current;
    const step = planReplay(prev?.progress, key, target);
    const doc = step.rebuild ? new yorkie.Document(currentDocKey) : prev.doc;

    // NOTE(hackerwins): The replay assumes the log is a complete history
    // from the document's start, and a log that is not one makes it throw:
    // an operation whose target this replay never created, a position no
    // node of its root resolves. The SDK avoids that by seeding a dropped
    // recording with a snapshot of the document it restarts from
    // (`resetDevtoolsRecording`), but the panel cannot verify that a log it
    // was handed is complete, and the alternative to stopping here is the
    // error boundary replacing the whole panel. Show the state reached so
    // far instead, and report the event that could not be applied, both in
    // the console and in the History toolbar. `runReplay` also stops at the
    // end of a re-announced list shorter than the held position.
    const result = runReplay(originalEvents, step.from, step.to, (entry) => {
      doc.applyDocEventsForReplay(entry.event);
    });
    let failedAt = step.rebuild ? undefined : prev.progress.failedAt;
    if ('error' in result) {
      console.error(
        `[YD] Failed to replay event ${result.applied} of ${currentDocKey}. ` +
          `Showing the document as of the previous event.`,
        result.error,
      );
      failedAt = result.applied;
      setReplayFailure({
        index: visibleIndex(originalEvents, result.applied),
        message:
          result.error instanceof Error
            ? result.error.message
            : String(result.error),
      });
    } else if (failedAt === undefined) {
      setReplayFailure(undefined);
    }
    replayRef.current = {
      doc,
      progress: { key, applied: result.applied, failedAt },
    };

    // NOTE(hackerwins): The document is mutated in place while following the
    // tail, and the Document and Presence tabs re-read it in effects keyed on
    // its identity, so each step hands them a fresh view of it.
    if (step.rebuild || step.to > step.from) {
      setDoc(createView(doc));
    }
    setSelectedEvent(events[selectedEventIndexInfo.index]?.event || []);
    // NOTE(hackerwins): `syncGeneration` belongs in the dependencies. When a
    // re-announced document answers with a new list and the held index stays
    // valid, this effect is the only thing that rebuilds the replayed document;
    // without it the panel keeps rendering the previous instance's tree. It
    // counts replacements rather than watching the list, so an appended event
    // does not re-run a full replay while the user is holding a past position.
  }, [selectedEventIndexInfo, syncGeneration]);

  if (!currentDocKey) {
    return (
      <div className="yorkie-devtools-empty">
        <p className="empty-title">Yorkie is not found in this page.</p>
        <p className="empty-desc">
          If this seems wrong, try reloading the page.
          <br />
          Devtools requires @yorkie-js/sdk v0.4.18 or newer, and the document
          must be created with the <code>enableDevtools</code> option.
        </p>
        <button
          className="reload-btn"
          onClick={() => {
            chrome.tabs.reload(chrome.devtools.inspectedWindow.tabId);
          }}
        >
          Reload
        </button>
      </div>
    );
  }

  return (
    <div className="yorkie-devtools">
      <VersionNotice />
      <History
        style={{ height: historyH }}
        selectedEvent={selectedEvent}
        selectedEventIndexInfo={selectedEventIndexInfo}
        setSelectedEventIndexInfo={setSelectedEventIndexInfo}
        replayFailure={replayFailure}
      />

      <Separator
        dir={'horizontal'}
        isDragging={isHistoryDragging}
        {...historySeparatorProps}
      />

      <div className="devtools-data">
        <SelectedNodeProvider>
          <Document
            style={{
              width: hidePresenceTab ? '100%' : documentW,
              maxWidth: hidePresenceTab ? '100%' : '90%',
              borderRight: hidePresenceTab
                ? 'none'
                : '1px solid var(--gray-300)',
            }}
            hidePresenceTab={hidePresenceTab}
            setHidePresenceTab={setHidePresenceTab}
          />
        </SelectedNodeProvider>

        {!hidePresenceTab && (
          <>
            <Separator
              isDragging={isDocumentDragging}
              {...documentSeparatorProps}
            />

            <SelectedPresenceProvider>
              <Presence />
            </SelectedPresenceProvider>
          </>
        )}
      </div>

      <Notifications />
    </div>
  );
};

/**
 * Main application component that provides the Yorkie source context.
 *
 * @returns A React element that renders the Yorkie source provider and panel.
 */
function PanelApp() {
  return (
    <ErrorBoundary>
      <YorkieSourceProvider>
        <Panel />
      </YorkieSourceProvider>
    </ErrorBoundary>
  );
}

const root = createRoot(document.getElementById('root'));
// @ts-ignore
root.render(<PanelApp />);
