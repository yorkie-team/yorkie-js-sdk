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

import { useMemo } from 'react';
import classNames from 'classnames';
import {
  useCurrentDocKey,
  useDocNotifications,
  useYorkieDoc,
} from '../contexts/YorkieSource';
import { useTimeline } from '../contexts/Timeline';
import { usePanes } from '../contexts/Panes';
import { summarizeHealth } from '../notifications';
import { connectionStatus, plural, problemsStatus } from '../shell';
import { ErrorIcon, WarningIcon } from '../icons';

/**
 * `NotificationsRegionId` is the id of the region that holds the
 * Notifications pane, which the status bar scrolls into view.
 */
export const NotificationsRegionId = 'devtools-notifications';

/**
 * `NotificationsDisclosureId` is the id of the button that opens and closes
 * the Notifications pane, which takes focus when the status bar opens it.
 */
export const NotificationsDisclosureId = 'devtools-notifications-disclosure';

/**
 * `countPeers` counts the other clients on the replayed document.
 */
function countPeers(doc: any): number {
  if (!doc) return 0;
  try {
    return doc.getOthersForTest().length;
  } catch {
    return 0;
  }
}

/**
 * `StatusBar` is the one-line summary above every pane: which document, its
 * connection and sync state, how many peers and changes, and whether any
 * event needs attention.
 */
export function StatusBar() {
  const docKey = useCurrentDocKey();
  const notifications = useDocNotifications();
  const [doc] = useYorkieDoc();
  const { total } = useTimeline();
  const { setNotificationsOpen } = usePanes();

  const health = useMemo(() => summarizeHealth(notifications), [notifications]);
  const status = connectionStatus(health);
  const problems = problemsStatus(health);
  const peers = countPeers(doc);

  const openNotifications = () => {
    setNotificationsOpen(true);
    // NOTE(hackerwins): The pane renders its list only once it is open, so
    // scrolling waits a frame for that render. Focus moves to the pane's
    // disclosure, which a screen reader announces as expanded, and from
    // where Tab reaches the filter and the events.
    requestAnimationFrame(() => {
      const region = document.getElementById(NotificationsRegionId);
      const pane = region?.firstElementChild ?? region;
      pane?.scrollIntoView({ block: 'nearest' });
      document
        .getElementById(NotificationsDisclosureId)
        ?.focus({ preventScroll: true });
    });
  };

  return (
    <div className="devtools-status-bar">
      <span className="status-key mono" title={docKey}>
        {docKey}
      </span>
      <span className="status-divider" aria-hidden="true" />
      <span
        role="status"
        className={classNames(
          'status-connection',
          status.tone === 'unknown' && 'muted',
        )}
      >
        <span
          className={`status-dot status-dot--${status.tone}`}
          aria-hidden="true"
        />
        {status.text}
      </span>
      <span className="status-divider" aria-hidden="true" />
      <span className="status-item">{plural(peers, 'peer')}</span>
      <span className="status-divider" aria-hidden="true" />
      <span className="status-item">{plural(total, 'change')}</span>
      <span className="toolbar-spacer" />
      {problems && (
        <button
          type="button"
          className={`status-problems status-problems--${problems.severity}`}
          title="Show the events in Notifications"
          aria-controls={NotificationsRegionId}
          onClick={openNotifications}
        >
          {problems.severity === 'error' ? (
            <ErrorIcon aria-hidden="true" />
          ) : (
            <WarningIcon aria-hidden="true" />
          )}
          {problems.text}
        </button>
      )}
    </div>
  );
}
