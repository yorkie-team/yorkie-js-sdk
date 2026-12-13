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

import classNames from 'classnames';
import { useEffect, useMemo, useRef, useState } from 'react';
import { usePanes } from '../contexts/Panes';
import {
  useCurrentDocKey,
  useDocNotifications,
} from '../contexts/YorkieSource';
import { NotificationsDisclosureId } from '../components/StatusBar';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ErrorIcon,
  InfoIcon,
  WarningIcon,
} from '../icons';
import {
  countProblems,
  errorAnnouncement,
  listNotifications,
  takeNewErrorEvents,
} from '../notifications';
import type {
  NotificationFilter,
  NotificationRow,
  Severity,
} from '../notifications';

const ListID = 'devtools-notification-list';

/**
 * `formatTime` renders the time the SDK observed the event, down to the
 * millisecond, since several of these events can arrive in one burst.
 */
const formatTime = (timestamp: unknown): string => {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${date.toLocaleTimeString(undefined, { hour12: false })}.${ms}`;
};

const plural = (n: number, noun: string): string =>
  `${n} ${noun}${n === 1 ? '' : 's'}`;

const SeverityNames: Record<Severity, string> = {
  error: 'Error',
  warn: 'Warning',
  info: 'Info',
  ok: 'OK',
};

const SeverityIcon = ({ severity }: { severity: Severity }) => {
  switch (severity) {
    case 'error':
      return <ErrorIcon />;
    case 'warn':
      return <WarningIcon />;
    default:
      return <InfoIcon />;
  }
};

/**
 * `Row` renders one event: time, severity, label, what happened and what to
 * do next, with the raw event type last for searching the SDK docs.
 */
function Row({ row }: { row: NotificationRow }) {
  const { info, notification } = row;
  const rawType = notification?.event?.type;
  const type = typeof rawType === 'string' ? rawType : '';
  return (
    <li className={classNames('notification-row', `is-${info.severity}`)}>
      <span className="notification-time">
        {formatTime(notification?.timestamp)}
      </span>
      <span
        className="notification-icon"
        role="img"
        aria-label={SeverityNames[info.severity]}
        title={SeverityNames[info.severity]}
      >
        <SeverityIcon severity={info.severity} />
      </span>
      <span className="notification-body">
        <span className="notification-line">
          <span className="notification-label">{info.label}</span>{' '}
          <span className="notification-summary">{info.summary}</span>
        </span>
        {info.nextStep && (
          <span className="notification-next">{info.nextStep}</span>
        )}
      </span>
      <span className="notification-type mono" title={`Event type: ${type}`}>
        {type}
      </span>
    </li>
  );
}

/**
 * Renders the events that cannot be replayed: connection and sync changes,
 * and the errors that mean a write did not land, newest first.
 *
 * @returns A React element listing the notifications of the current document.
 */
export function Notifications() {
  const notifications = useDocNotifications();
  const docKey = useCurrentDocKey() ?? '';
  const { notificationsOpen, setNotificationsOpen, seenErrors } = usePanes();
  const [filter, setFilter] = useState<NotificationFilter>('all');

  const counts = useMemo(() => countProblems(notifications), [notifications]);
  const rows = useMemo(
    () => listNotifications(notifications, filter),
    [notifications, filter],
  );

  // NOTE(hackerwins): A rejected write or dropped local changes is the one
  // thing in this pane a developer must not miss, so the pane opens when such
  // an error arrives. That includes the errors in the first full sync after
  // the panel opens or switches documents: an error recorded before the panel
  // was looking has still not been seen. Each error opens the pane once, so
  // collapsing it again sticks until another error arrives. The seen keys
  // are per document and live in Panes, so a page reload does not reopen it.
  //
  // Opening the pane does not move focus, so a persistent live region below
  // also announces the errors that happened while the panel was watching.
  const watching = useRef({ docKey, since: Date.now() });
  if (watching.current.docKey !== docKey) {
    watching.current = { docKey, since: Date.now() };
  }
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    const fresh = takeNewErrorEvents(docKey, notifications, seenErrors.current);
    if (fresh.length === 0) return;
    setNotificationsOpen(true);
    const text = errorAnnouncement(
      fresh.map((e) => e.notification),
      watching.current.since,
    );
    if (text) setAnnouncement(text);
  }, [docKey, notifications, seenErrors, setNotificationsOpen]);

  return (
    <div className="devtools-notifications" data-pane="notifications">
      <div className="sr-only" role="alert">
        {announcement}
      </div>
      <div className="toolbar">
        <button
          type="button"
          id={NotificationsDisclosureId}
          className="notifications-disclosure"
          aria-expanded={notificationsOpen}
          aria-controls={ListID}
          title={
            notificationsOpen ? 'Hide notifications' : 'Show notifications'
          }
          onClick={() => setNotificationsOpen(!notificationsOpen)}
        >
          <span className="notifications-chevron" aria-hidden="true">
            {notificationsOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}
          </span>
          <span className="toolbar-title">Notifications</span>
          <span className="badge">
            {notifications.length}
            <span className="sr-only">
              {notifications.length === 1 ? ' event' : ' events'}
            </span>
          </span>
          {counts.errors > 0 && (
            <span className="badge badge--error">
              {plural(counts.errors, 'error')}
            </span>
          )}
          {counts.warnings > 0 && (
            <span className="badge badge--warn">
              {plural(counts.warnings, 'warning')}
            </span>
          )}
        </button>
        <span className="toolbar-spacer" />
        {notificationsOpen && notifications.length > 0 && (
          <span
            className="notifications-filter"
            role="group"
            aria-label="Show events"
          >
            {(['all', 'problems'] as const).map((value) => (
              <button
                key={value}
                type="button"
                className="notifications-chip"
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
              >
                {value === 'all' ? 'All' : 'Problems'}
              </button>
            ))}
          </span>
        )}
      </div>
      {notificationsOpen && (
        <div className="notification-list" id={ListID}>
          {notifications.length === 0 ? (
            <p className="notification-empty">
              No connection, sync or error events yet. Rejected writes and
              dropped local changes will appear here.
            </p>
          ) : (
            <>
              {rows.length === 0 && (
                <p className="notification-empty">
                  No errors or warnings. Choose All to see connection and sync
                  events.
                </p>
              )}
              {rows.length > 0 && (
                <ul aria-label={filter === 'all' ? 'Events' : 'Problems'}>
                  {rows.map((row) => (
                    <Row row={row} key={row.index} />
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
