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

import type { Devtools } from '@yorkie-js/sdk';

// NOTE(hackerwins): The shell (status bar) and the Notifications pane both
// read notifications through this module, so the copy and the severity rules
// live in one place.

export type Severity = 'error' | 'warn' | 'info' | 'ok';

/**
 * `NotificationInfo` is how one notification reads in the panel.
 */
export type NotificationInfo = {
  /** A short human label, e.g. "Write rejected". */
  label: string;
  severity: Severity;
  /** One sentence of what happened, from the payload. */
  summary: string;
  /** What the developer can do next, when there is something to do. */
  nextStep?: string;
};

/**
 * `Health` is the state the status bar shows, derived from the latest
 * notifications of each kind. `errors` and `warnings` count the problems that
 * still stand: a disconnect or a failed sync stops counting once a later
 * event resolves it.
 */
export type Health = {
  connection: 'connected' | 'disconnected' | 'unknown';
  sync: 'synced' | 'syncing' | 'failed' | 'unknown';
  errors: number;
  warnings: number;
};

// NOTE(hackerwins): The event types are spelled out rather than read from
// `DocEventType`, so a payload from a newer or older SDK still matches by its
// string and this module tests without loading the SDK.
const ConnectionChanged = 'connection-changed';
const SyncStatusChanged = 'sync-status-changed';
const AuthError = 'auth-error';
const EpochMismatch = 'epoch-mismatch';
const WriteRejected = 'write-rejected';
const LocalChangesDropped = 'local-changes-dropped';
const PersistDisabled = 'persist-disabled';

const Labels: Record<string, string> = {
  [ConnectionChanged]: 'Connection changed',
  [SyncStatusChanged]: 'Sync status',
  [AuthError]: 'Auth error',
  [EpochMismatch]: 'Epoch mismatch',
  [WriteRejected]: 'Write rejected',
  [LocalChangesDropped]: 'Local changes dropped',
  [PersistDisabled]: 'Persistence disabled',
};

/**
 * `MaxTextLength` bounds a string copied from the payload into the summary.
 * A server reason can be long, and the summary is one line of a row.
 */
const MaxTextLength = 160;

/**
 * `lookup` reads `dict[key]` only when `dict` itself holds `key`.
 *
 * NOTE(hackerwins): Keys come from the page. A plain index reads inherited
 * members, so `__proto__` or `constructor` would return `Object.prototype`
 * or a function where the pane expects a string.
 */
const lookup = (
  dict: Record<string, string>,
  key: string,
): string | undefined =>
  Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : undefined;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;

/**
 * `text` returns the given payload field when it is a non-empty string,
 * shortened to `MaxTextLength`.
 */
const text = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  if (!trimmed) return undefined;
  return trimmed.length > MaxTextLength
    ? `${trimmed.slice(0, MaxTextLength - 1)}…`
    : trimmed;
};

const finiteNumber = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;

const plural = (n: number, noun: string): string =>
  `${n} ${noun}${n === 1 ? '' : 's'}`;

/**
 * `formatBytes` renders a byte count for a summary.
 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return plural(bytes, 'byte');
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

/**
 * `requestName` names the request an auth error came from.
 */
const requestName = (method: unknown): string => {
  switch (method) {
    case 'PushPull':
      return 'the sync (PushPull) request';
    case 'Watch':
      return 'the watch stream request';
    default:
      return text(method) ? `the ${text(method)} request` : 'a request';
  }
};

// NOTE(hackerwins): These follow `LocalChangesDroppedReason` in
// `packages/sdk/src/document/document.ts`. A reason from a newer SDK is shown
// as it is.
const DroppedReasons: Record<string, string> = {
  'epoch-reanchor':
    'the server compacted the document and the client re-anchored on it',
  'document-purged': 'the server purged the document',
  'actor-mismatch': 'the local store belongs to a different client',
  'restore-failed': 'the persisted changes could not be restored',
  'write-denied': "the server refused this client's writes",
  'log-discontinuity': 'the persisted change log has a gap',
};

// NOTE(hackerwins): The SDK sends `write-rejected` for the codes resending
// cannot fix (`unretryableWriteCodes` in client.ts). A permission denial
// arrives as `auth-error` today; its entry is here for an SDK that adds it.
const WriteRejectedNextSteps: Record<string, string> = {
  ErrDocumentSizeExceedsLimit:
    "The document is over the project's size limit. Remove content or raise the limit.",
  ErrChangeTooLarge:
    'One change is too large to store. Split the edit into smaller changes.',
  ErrPermissionDenied: "Check the client's write permission for this document.",
};

/**
 * `readEvent` returns the type and value of a notification, or empty fields
 * when the notification is not shaped like one.
 */
const readEvent = (
  notification: unknown,
): { type: string | undefined; value: unknown } => {
  if (!isObject(notification) || !isObject(notification.event)) {
    return { type: undefined, value: undefined };
  }
  const { type, value } = notification.event;
  return { type: typeof type === 'string' ? type : undefined, value };
};

/**
 * `describeNotification` returns how a notification reads in the panel.
 *
 * NOTE(hackerwins): The payload reaches the panel through the page, so any
 * field can be missing or the wrong type. Every field is checked before it is
 * read, and the result is always complete, so the pane and the status bar
 * render it without guards of their own.
 */
export function describeNotification(
  notification: Devtools.DocNotification,
): NotificationInfo {
  const { type, value } = readEvent(notification);
  const v = isObject(value) ? value : {};

  switch (type) {
    case ConnectionChanged:
      if (value === 'connected') {
        return {
          label: lookup(Labels, type)!,
          severity: 'info',
          summary: 'The watch stream connected.',
        };
      }
      if (value === 'disconnected') {
        return {
          label: lookup(Labels, type)!,
          severity: 'warn',
          summary:
            'The watch stream disconnected. Remote changes and presence stop arriving until it reconnects.',
          nextStep:
            'If it stays disconnected, check the network and the server address.',
        };
      }
      return {
        label: lookup(Labels, type)!,
        severity: 'info',
        summary: text(value)
          ? `The connection is now ${text(value)}.`
          : 'The connection status changed.',
      };

    case SyncStatusChanged:
      if (value === 'synced') {
        return {
          label: lookup(Labels, type)!,
          severity: 'info',
          summary: 'The document synced with the server.',
        };
      }
      if (value === 'sync-failed') {
        return {
          label: lookup(Labels, type)!,
          severity: 'warn',
          summary: 'Syncing with the server failed.',
          nextStep:
            'Look at the events around it for the cause, such as an auth error or a rejected write.',
        };
      }
      return {
        label: lookup(Labels, type)!,
        severity: 'info',
        summary: text(value)
          ? `The sync status is now ${text(value)}.`
          : 'The sync status changed.',
      };

    case AuthError: {
      const reason = text(v.reason);
      const request = requestName(v.method);
      return {
        label: lookup(Labels, type)!,
        severity: 'warn',
        summary: reason
          ? `The server refused ${request}: ${reason}.`
          : `The server refused ${request} as unauthorized.`,
        nextStep:
          'Check the token from authTokenInjector and what the auth webhook answers for this client.',
      };
    }

    case EpochMismatch:
      return {
        label: lookup(Labels, type)!,
        severity: 'warn',
        summary:
          "The server compacted this document, so this client's copy is on an older epoch.",
        nextStep: 'Detach and reattach the document to recover.',
      };

    case WriteRejected: {
      const code = text(v.code);
      const detail = [code, text(v.reason)].filter(Boolean).join(': ');
      return {
        label: lookup(Labels, type)!,
        severity: 'error',
        summary:
          `The server refused to store this document's changes${
            detail ? ` (${detail})` : ''
          }. ` +
          'They stay applied locally, but this document stopped syncing.',
        nextStep:
          (code && lookup(WriteRejectedNextSteps, code)) ||
          'Resending will not help. Tell the user and make the editor read-only.',
      };
    }

    case LocalChangesDropped: {
      const n = Array.isArray(v.changes) ? v.changes.length : undefined;
      const reason = text(v.reason);
      const because = reason
        ? ` because ${lookup(DroppedReasons, reason) ?? reason}`
        : '';
      const subject =
        n === undefined
          ? 'Local changes were'
          : n === 1
            ? '1 local change was'
            : `${n} local changes were`;
      const object = n === 1 ? 'the change' : 'the changes';
      return {
        label: lookup(Labels, type)!,
        severity: 'error',
        summary: `${subject} discarded${because}. They never reached the server.`,
        nextStep: `The app received ${object} in the event and can re-apply ${
          n === 1 ? 'it' : 'them'
        } on the recovered document.`,
      };
    }

    case PersistDisabled: {
      const bytes = finiteNumber(v.bytes);
      const millis = finiteNumber(v.millis);
      let cause = 'writing it costs more than the configured budget';
      if (v.reason === 'too-large') {
        cause =
          bytes === undefined
            ? 'it is larger than maxPersistBytes'
            : `it is ${formatBytes(bytes)}, larger than maxPersistBytes`;
      } else if (v.reason === 'too-slow') {
        cause =
          millis === undefined
            ? 'writing it takes longer than maxPersistMillis'
            : `writing it took ${Math.round(millis)} ms, longer than maxPersistMillis`;
      }
      return {
        label: lookup(Labels, type)!,
        severity: 'warn',
        summary: `Offline persistence stopped for this document: ${cause}. Editing continues, but local work is no longer kept.`,
        nextStep:
          'Raise maxPersistBytes or maxPersistMillis, or keep the document smaller.',
      };
    }

    default:
      return {
        label: text(type) ? `Unknown event (${text(type)})` : 'Unknown event',
        severity: 'info',
        summary:
          'This Devtools does not know this event. It may be older than the SDK.',
      };
  }
}

/**
 * `summarizeHealth` derives the status bar state from the notifications,
 * oldest first as the SDK sends them.
 *
 * NOTE(hackerwins): A disconnect and a failed sync are states, not lasting
 * faults: the next `connected` or `synced` resolves them, so they count only
 * until then. Every other error and warning stays counted, since nothing in
 * the stream says it was fixed. The Notifications pane keeps them all as
 * history; see `countProblems`.
 */
export function summarizeHealth(
  notifications: ReadonlyArray<Devtools.DocNotification>,
): Health {
  const health: Health = {
    connection: 'unknown',
    sync: 'unknown',
    errors: 0,
    warnings: 0,
  };
  if (!Array.isArray(notifications)) return health;
  let openDisconnects = 0;
  let openSyncFailures = 0;
  for (const notification of notifications) {
    const { type, value } = readEvent(notification);
    if (type === ConnectionChanged) {
      health.connection =
        value === 'connected' || value === 'disconnected' ? value : 'unknown';
      if (value === 'disconnected') openDisconnects++;
      if (value === 'connected') openDisconnects = 0;
      continue;
    }
    if (type === SyncStatusChanged) {
      if (value === 'synced') {
        health.sync = 'synced';
        openSyncFailures = 0;
      } else if (value === 'sync-failed') {
        health.sync = 'failed';
        openSyncFailures++;
      } else {
        health.sync = 'unknown';
      }
      continue;
    }
    const { severity } = describeNotification(notification);
    if (severity === 'error') health.errors++;
    if (severity === 'warn') health.warnings++;
  }
  health.warnings += openDisconnects + openSyncFailures;
  return health;
}

/**
 * `countProblems` counts every error and warning in the notifications,
 * resolved or not, for the Notifications pane's badges.
 */
export function countProblems(
  notifications: ReadonlyArray<Devtools.DocNotification>,
): { errors: number; warnings: number } {
  const counts = { errors: 0, warnings: 0 };
  if (!Array.isArray(notifications)) return counts;
  for (const notification of notifications) {
    const { severity } = describeNotification(notification);
    if (severity === 'error') counts.errors++;
    if (severity === 'warn') counts.warnings++;
  }
  return counts;
}

/**
 * `NotificationRow` is one notification as the pane lists it. `index` is its
 * position in the list the SDK sent, oldest first.
 */
export type NotificationRow = {
  notification: Devtools.DocNotification;
  index: number;
  info: NotificationInfo;
};

export type NotificationFilter = 'all' | 'problems';

/**
 * `isProblem` tells whether a severity is an error or a warning, the rows the
 * "Problems" filter keeps.
 */
export const isProblem = (severity: Severity): boolean =>
  severity === 'error' || severity === 'warn';

/**
 * `listNotifications` returns the rows of the pane in one list, newest
 * first: every row under "All", the errors and warnings under "Problems".
 *
 * NOTE(hackerwins): Problems are not repeated in a group of their own above
 * the list. Read twice, every error doubles for a screen reader and the rows
 * stop matching the event count; the row styling and the "Problems" filter
 * already set them apart, and one list keeps the order they happened in.
 */
export function listNotifications(
  notifications: ReadonlyArray<Devtools.DocNotification>,
  filter: NotificationFilter,
): Array<NotificationRow> {
  const rows: Array<NotificationRow> = [];
  if (!Array.isArray(notifications)) return rows;
  for (let i = notifications.length - 1; i >= 0; i--) {
    const notification = notifications[i];
    const info = describeNotification(notification);
    if (filter === 'problems' && !isProblem(info.severity)) continue;
    rows.push({ notification, index: i, info });
  }
  return rows;
}

const timestampOf = (notification: unknown): number | undefined =>
  isObject(notification) ? finiteNumber(notification.timestamp) : undefined;

/** FNV-1a over UTF-16 code units, as 8 hex digits. */
function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * `notificationFingerprint` names the content of a notification: its event
 * type and a short hash of its JSON. Unserializable payloads hash as empty.
 */
export function notificationFingerprint(
  notification: Devtools.DocNotification,
): string {
  const { type } = readEvent(notification);
  let json = '';
  try {
    json =
      JSON.stringify(notification, (_, v) =>
        typeof v === 'bigint' ? `${v}n` : v,
      ) ?? '';
  } catch {
    json = '';
  }
  return `${type ?? ''}:${fnv1a(json)}`;
}

/**
 * `notificationKey` identifies a notification of a document across list
 * replacements: a full sync resends the same records as new objects, and the
 * cap drops the oldest, so neither identity nor index is stable. A timed
 * record keys by its timestamp and type. An untimed record keys by its
 * content fingerprint and `occurrence`, how many earlier records of the list
 * share that fingerprint.
 *
 * NOTE(hackerwins): Keying an untimed record by its index made every record
 * look new once the cap dropped the oldest, and the pane opened again for
 * errors already seen. Counting from the oldest record has the opposite
 * failure: after the cap drops a copy, a new identical record can take a key
 * already seen and not open the pane. The pane is open for that same error
 * already, so this is the cheaper mistake.
 */
export function notificationKey(
  docKey: string,
  notification: Devtools.DocNotification,
  occurrence = 0,
): string {
  const { type } = readEvent(notification);
  const timestamp = timestampOf(notification);
  if (timestamp !== undefined) {
    return `${docKey}|${timestamp}|${type ?? ''}`;
  }
  return `${docKey}|~${notificationFingerprint(notification)}#${occurrence}`;
}

/** `NewError` is an error notification `takeNewErrorEvents` had not seen. */
export type NewError = {
  key: string;
  notification: Devtools.DocNotification;
};

/**
 * `takeNewErrorEvents` returns the error-severity notifications of the
 * document whose keys are not in `seen`, and adds the keys to it. Two errors
 * of one type stamped in the same millisecond share a key; one of them is
 * enough to open the pane.
 */
export function takeNewErrorEvents(
  docKey: string,
  notifications: ReadonlyArray<Devtools.DocNotification>,
  seen: Set<string>,
): Array<NewError> {
  const fresh: Array<NewError> = [];
  if (!Array.isArray(notifications)) return fresh;
  const occurrences = new Map<string, number>();
  notifications.forEach((notification) => {
    if (describeNotification(notification).severity !== 'error') return;
    let occurrence = 0;
    if (timestampOf(notification) === undefined) {
      const print = notificationFingerprint(notification);
      occurrence = occurrences.get(print) ?? 0;
      occurrences.set(print, occurrence + 1);
    }
    const key = notificationKey(docKey, notification, occurrence);
    if (seen.has(key)) return;
    seen.add(key);
    fresh.push({ key, notification });
  });
  return fresh;
}

/**
 * `takeNewErrors` returns the keys `takeNewErrorEvents` takes.
 */
export function takeNewErrors(
  docKey: string,
  notifications: ReadonlyArray<Devtools.DocNotification>,
  seen: Set<string>,
): Array<string> {
  return takeNewErrorEvents(docKey, notifications, seen).map((e) => e.key);
}

/**
 * `errorAnnouncement` words the new errors for a screen reader, like
 * `Write rejected: The server refused ...`, or returns undefined when none
 * happened at or after `since` (ms since the epoch).
 *
 * NOTE(hackerwins): A full sync replays errors recorded before the panel was
 * watching the document, and an imported recording replays old ones. Those
 * still open the pane, but announcing them would read history aloud, so
 * only errors stamped since the pane started watching are announced. An
 * error without a timestamp cannot be placed and is not announced.
 */
export function errorAnnouncement(
  fresh: ReadonlyArray<Devtools.DocNotification>,
  since: number,
): string | undefined {
  const recent = fresh.filter((notification) => {
    const at = timestampOf(notification);
    return at !== undefined && at >= since;
  });
  if (recent.length === 0) return undefined;
  const latest = describeNotification(recent[recent.length - 1]);
  const line = `${latest.label}: ${latest.summary}`;
  return recent.length === 1
    ? line
    : `${recent.length} new errors. Latest: ${line}`;
}
