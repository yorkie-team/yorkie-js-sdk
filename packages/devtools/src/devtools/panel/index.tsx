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

import '../theme';
import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { useResizable } from 'react-resizable-layout';
import useResizeObserver from 'use-resize-observer';
import { SelectedNodeProvider } from '../contexts/SelectedNode';
import { SelectedPresenceProvider } from '../contexts/SelectedPresence';
import {
  YorkieSourceProvider,
  useCurrentDocKey,
  useRecordingControl,
} from '../contexts/YorkieSource';
import { TimelineProvider } from '../contexts/Timeline';
import { PanesProvider, usePanes } from '../contexts/Panes';
import { Document } from '../tabs/Document';
import { Presence } from '../tabs/Presence';
import { History } from '../tabs/History';
import { Notifications } from '../tabs/Notifications';
import { Separator, useSplitRatio } from '../components/ResizableSeparator';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { VersionNotice } from '../components/VersionNotice';
import { EmptyState } from '../components/EmptyState';
import { PastBanner } from '../components/PastBanner';
import { NotificationsRegionId, StatusBar } from '../components/StatusBar';
import {
  RecordingErrorBanner,
  RecordingMenu,
} from '../components/RecordingMenu';
import { ImportBanner } from '../components/ImportBanner';
import type { ImportedRecordingInfo } from '../recording';
import {
  HistoryMinOpenHeight,
  historyMaxHeight,
  historyOpenHeight,
  historyPaneHeight,
  savedHistoryHeight,
  type AppliedHeight,
  splitAxisForWidth,
} from '../shell';

/**
 * `useHistoryHeight` sizes the History pane: its toolbar alone while closed,
 * and on opening the height the user chose last, or 45% of the panel below
 * the status bar.
 */
function useHistoryHeight(
  bodyRef: RefObject<HTMLDivElement>,
  bodyHeight: number,
) {
  const { historyOpen, historyHeight: saved } = usePanes();
  // NOTE(hackerwins): `applied` is the height this hook set on opening. A
  // position that differs from it came from the user, so only after that is
  // a position saved; from then on, returning to the opening height saves it
  // too.
  // The library's `onResizeEnd` cannot tell: it reports a ref that
  // `setPosition` never updates, so a click without a drag would save a
  // stale height, and its Enter and double-click resets report nothing.
  const applied = useRef<AppliedHeight | undefined>(undefined);
  const measured = bodyHeight > 0;
  const { isDragging, position, setPosition, separatorProps } = useResizable({
    axis: 'y',
    containerRef: bodyRef,
    initial: historyOpenHeight(bodyHeight),
    min: HistoryMinOpenHeight,
    max: historyMaxHeight(bodyHeight),
    step: 20,
  });

  // NOTE(hackerwins): This runs before the opening effect below, so in the
  // commit that opens History it still sees `applied` unset and saves nothing.
  useEffect(() => {
    if (!historyOpen) return;
    const next = savedHistoryHeight(saved.current, position, applied.current);
    saved.current = next.saved;
    applied.current = next.applied;
  }, [historyOpen, position, saved]);

  // NOTE(hackerwins): The open height is decided when History opens, not on
  // every render, so resizing the panel does not undo the user's drag. It
  // waits for the first measurement: a panel that remounts with History open
  // has a body height of 0 until then. Only the measured flag is a dependency,
  // not the height, so a later resize does not reopen it at 45%.
  useEffect(() => {
    if (!historyOpen) {
      applied.current = undefined;
      return;
    }
    if (!measured) return;
    const height = historyOpenHeight(bodyHeight, saved.current);
    applied.current = { height, moved: false };
    setPosition(height);
  }, [historyOpen, measured, setPosition, saved]);

  const reset = () => {
    saved.current = undefined;
    const height = historyOpenHeight(bodyHeight);
    applied.current = { height, moved: false };
    setPosition(height);
  };

  const height = historyPaneHeight(historyOpen, position, bodyHeight);
  return {
    historyOpen,
    height,
    isDragging,
    separatorProps: {
      ...separatorProps,
      'aria-valuenow': height,
      onKeyDown: (event: Parameters<typeof separatorProps.onKeyDown>[0]) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          reset();
          return;
        }
        separatorProps.onKeyDown(event);
      },
      onDoubleClick: reset,
    },
  };
}

const Panel = () => {
  const bodyRef = useRef<HTMLDivElement>(null);
  const dataRef = useRef<HTMLElement>(null);
  const { width: bodyWidth = 0, height: bodyHeight = 0 } = useResizeObserver({
    ref: bodyRef,
  });
  const history = useHistoryHeight(bodyRef, bodyHeight);
  const axis = splitAxisForWidth(bodyWidth);
  const split = useSplitRatio(axis, dataRef);
  const [hidePresenceTab, setHidePresenceTab] = useState(false);
  const [recordingError, setRecordingError] = useState<string>();
  const [importedInfo, setImportedInfo] = useState<ImportedRecordingInfo>();

  return (
    <div className="yorkie-devtools">
      <h1 className="sr-only">Yorkie Devtools</h1>
      <div className="devtools-top-row">
        <StatusBar />
        <RecordingMenu
          onError={setRecordingError}
          onImported={setImportedInfo}
          hasError={recordingError !== undefined}
        />
      </div>
      {recordingError && (
        <RecordingErrorBanner
          message={recordingError}
          onDismiss={() => setRecordingError(undefined)}
        />
      )}
      <ImportBanner info={importedInfo} />
      <VersionNotice />
      <div className="devtools-body" ref={bodyRef}>
        <section className="devtools-region" aria-label="History">
          <History style={{ height: history.height, flexShrink: 0 }} />
        </section>
        {history.historyOpen && (
          <Separator
            {...history.separatorProps}
            id="devtools-history-separator"
            dir="horizontal"
            label="Resize History pane"
            isDragging={history.isDragging}
          />
        )}

        <PastBanner />

        <main
          ref={dataRef}
          className={`devtools-data devtools-data--${axis === 'x' ? 'row' : 'stack'}`}
          style={{ '--split': `${split.ratio}%` } as CSSProperties}
        >
          <section className="devtools-region" aria-label="Document">
            <SelectedNodeProvider>
              <Document
                className={
                  hidePresenceTab ? undefined : 'devtools-document--split'
                }
                hidePresenceTab={hidePresenceTab}
                setHidePresenceTab={setHidePresenceTab}
              />
            </SelectedNodeProvider>
          </section>

          {!hidePresenceTab && (
            <>
              <Separator
                {...split.separatorProps}
                id="devtools-split-separator"
                dir={axis === 'x' ? 'vertical' : 'horizontal'}
                label="Resize Document and Presence panes"
                isDragging={split.isDragging}
              />
              <section className="devtools-region" aria-label="Presence">
                <SelectedPresenceProvider>
                  <Presence />
                </SelectedPresenceProvider>
              </section>
            </>
          )}
        </main>

        <section
          id={NotificationsRegionId}
          className="devtools-region"
          aria-label="Notifications"
        >
          <Notifications />
        </section>
      </div>
    </div>
  );
};

/**
 * `PanelOrEmpty` shows the panes once the page announces a document with
 * Devtools enabled, and the setup steps until then.
 */
const PanelOrEmpty = () => {
  const currentDocKey = useCurrentDocKey();
  const { isImported } = useRecordingControl();
  // NOTE(hackerwins): An imported recording shows without a page to inspect.
  if (!currentDocKey && !isImported) return <EmptyState />;
  return <Panel />;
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
        <TimelineProvider>
          <PanesProvider>
            <PanelOrEmpty />
          </PanesProvider>
        </TimelineProvider>
      </YorkieSourceProvider>
    </ErrorBoundary>
  );
}

// NOTE(hackerwins): index.html declares the language too; this covers hosts
// that render the panel into their own page, such as the capture harness.
document.documentElement.lang = 'en';
const root = createRoot(document.getElementById('root'));
// @ts-ignore
root.render(<PanelApp />);
