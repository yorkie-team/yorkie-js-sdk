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
import { useDocNotifications } from '../contexts/YorkieSource';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ErrorIcon,
  InfoIcon,
  WarningIcon,
} from '../icons';
import {
  groupNotifications,
  summarizeHealth,
  takeNewErrors,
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
 * and the errors that mean a write did not land. Problems come first.
 *
 * @returns A React element listing the notifications of the current document.
 */
export function Notifications() {
  const notifications = useDocNotifications();
  const { notificationsOpen, setNotificationsOpen } = usePanes();
  const [filter, setFilter] = useState<NotificationFilter>('all');

  const health = useMemo(() => summarizeHealth(notifications), [notifications]);
  const { attention, all } = useMemo(
    () => groupNotifications(notifications, filter),
    [notifications, filter],
  );

  // NOTE(hackerwins): A rejected write or dropped local changes is the one
  // thing in this pane a developer must not miss, so the pane opens when such
  // an error arrives. That includes the errors in the first full sync after
  // the panel opens or switches documents: an error recorded before the panel
  // was looking has still not been seen. Each error opens the pane once, so
  // collapsing it again sticks until another error arrives.
  const seenErrors = useRef(new Set<string>());
  useEffect(() => {
    if (takeNewErrors(notifications, seenErrors.current).length > 0) {
      setNotificationsOpen(true);
    }
  }, [notifications, setNotificationsOpen]);

  return (
    <div className="devtools-notifications" data-pane="notifications">
      <div className="toolbar">
        <button
          type="button"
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
          {health.errors > 0 && (
            <span className="badge badge--error">
              {plural(health.errors, 'error')}
            </span>
          )}
          {health.warnings > 0 && (
            <span className="badge badge--warn">
              {plural(health.warnings, 'warning')}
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
              {attention.length > 0 && (
                <section aria-labelledby="notifications-attention">
                  <h3
                    className="notification-group"
                    id="notifications-attention"
                  >
                    Needs attention
                    <span className="notification-group-count">
                      {attention.length}
                    </span>
                  </h3>
                  <ul>
                    {attention.map((row) => (
                      <Row row={row} key={row.index} />
                    ))}
                  </ul>
                </section>
              )}
              {filter === 'problems' && attention.length === 0 && (
                <p className="notification-empty">
                  No errors or warnings. Choose All to see connection and sync
                  events.
                </p>
              )}
              {all.length > 0 && (
                <section aria-labelledby="notifications-all">
                  <h3 className="notification-group" id="notifications-all">
                    All events
                    <span className="notification-group-count">
                      {all.length}
                    </span>
                  </h3>
                  <ul>
                    {all.map((row) => (
                      <Row row={row} key={row.index} />
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
