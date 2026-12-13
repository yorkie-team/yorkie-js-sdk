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
import { useState } from 'react';
import { useResizable } from 'react-resizable-layout';
import { SelectedNodeProvider } from '../contexts/SelectedNode';
import { SelectedPresenceProvider } from '../contexts/SelectedPresence';
import {
  YorkieSourceProvider,
  useCurrentDocKey,
} from '../contexts/YorkieSource';
import { TimelineProvider } from '../contexts/Timeline';
import { Document } from '../tabs/Document';
import { Presence } from '../tabs/Presence';
import { History } from '../tabs/History';
import { Notifications } from '../tabs/Notifications';
import { Separator } from '../components/ResizableSeparator';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { VersionNotice } from '../components/VersionNotice';

const Panel = () => {
  const currentDocKey = useCurrentDocKey();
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
      <History style={{ height: historyH }} />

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
              // TODO(hackerwins): Move to `devtools-document--split` once
              // Document forwards a className to its root.
              borderRight: hidePresenceTab ? 'none' : '1px solid var(--border)',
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
        <TimelineProvider>
          <Panel />
        </TimelineProvider>
      </YorkieSourceProvider>
    </ErrorBoundary>
  );
}

const root = createRoot(document.getElementById('root'));
// @ts-ignore
root.render(<PanelApp />);
