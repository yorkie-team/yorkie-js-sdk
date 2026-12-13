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
import { isDocNotification, isReplayEventList } from './guards';

/**
 * `RecordingFormat` names the file format, so a parser can tell a recording
 * from any other JSON file.
 */
export const RecordingFormat = 'yorkie-devtools-recording';

/**
 * `RecordingVersion` is the format version this build writes. A file with a
 * higher version was saved by a newer Devtools and is refused, since its
 * fields may mean something this build does not know.
 */
export const RecordingVersion = 1;

/**
 * `MaxRecordingBytes` bounds the file Import reads. A recording holds every
 * change since the panel opened, so a long session can be large, but a file
 * past this size is more likely the wrong file than a recording.
 */
export const MaxRecordingBytes = 20 * 1024 * 1024;

/**
 * `MaxReplayBatches` caps the changes (replay batches) a recording may hold.
 * It matches the cap the SDK records per document (`DefaultMaxRecordedBatches`).
 */
export const MaxReplayBatches = 1000;

/** `MaxRecordingEvents` bounds the number of Notifications events. */
export const MaxRecordingEvents = 10_000;

const MaxShortString = 1024;

/**
 * `Checkpoint` is the position of the document at export time.
 */
export type Checkpoint = { clientSeq: number; serverSeq: string };

/**
 * `RecordingInput` is what the panel hands over to export.
 */
export type RecordingInput = {
  docKey: string;
  events: Array<Devtools.DocEventsForReplay>;
  notifications: Array<Devtools.DocNotification>;
  checkpoint?: Checkpoint;
  sdkVersion?: string;
};

/**
 * `Recording` is one saved panel session, as it is written to a file.
 */
export type Recording = RecordingInput & {
  format: typeof RecordingFormat;
  version: number;
  exportedAt: string;
  devtoolsVersion: string;
};

/**
 * `RecordingError` is a file that cannot be opened. Its message is shown to
 * the user as is, so it says what is wrong and what to do.
 */
export class RecordingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecordingError';
  }
}

/**
 * `createRecording` stamps what the panel shows with the format header.
 */
export function createRecording(
  input: RecordingInput,
  options: { devtoolsVersion?: string; now?: Date } = {},
): Recording {
  const recording: Recording = {
    format: RecordingFormat,
    version: RecordingVersion,
    exportedAt: (options.now ?? new Date()).toISOString(),
    devtoolsVersion: options.devtoolsVersion ?? 'unknown',
    docKey: input.docKey,
    events: input.events,
    notifications: input.notifications,
  };
  if (input.sdkVersion) recording.sdkVersion = input.sdkVersion;
  if (input.checkpoint) recording.checkpoint = input.checkpoint;
  return recording;
}

// NOTE(hackerwins): A document can hold a `bigint` (the SDK reads an integer
// outside the int32 range back as one), and `JSON.stringify` refuses it. The
// display helpers render one as `"12n"`, but that string is also a value a
// user can store, so a file written that way would not read back exactly.
// A bigint is written as an object with a single tagged key instead, and an
// object from the document that happens to have the same shape is wrapped in
// a second tag, so every value reads back as the value it was.
const BigIntTag = '$yorkie.bigint';
const LiteralTag = '$yorkie.literal';

/**
 * `setOwn` puts the key on the object as an own data property.
 *
 * NOTE(hackerwins): A plain assignment of `__proto__` sets the prototype
 * instead: Export would drop a document key of that name, and Import would
 * let a file give an event inherited fields that pass the guards.
 */
const setOwn = (
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void => {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
};

const isTagged = (value: Record<string, unknown>): boolean => {
  const keys = Object.keys(value);
  return keys.length === 1 && (keys[0] === BigIntTag || keys[0] === LiteralTag);
};

/**
 * `encode` returns a JSON-safe copy of the value with bigints tagged.
 */
function encode(value: unknown): unknown {
  if (typeof value === 'bigint') return { [BigIntTag]: value.toString() };
  if (Array.isArray(value)) return value.map(encode);
  if (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { toJSON?: unknown }).toJSON === 'function'
  ) {
    return encode((value as { toJSON: () => unknown }).toJSON());
  }
  if (value !== null && typeof value === 'object') {
    const encoded: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      setOwn(encoded, key, encode(item));
    }
    return isTagged(encoded) ? { [LiteralTag]: encoded } : encoded;
  }
  return value;
}

/**
 * `decode` reverses `encode`, and throws on a malformed tag.
 */
function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decode);
  if (value === null || typeof value !== 'object') return value;
  const object = value as Record<string, unknown>;
  if (isTagged(object)) {
    if (BigIntTag in object) {
      const digits = object[BigIntTag];
      if (typeof digits !== 'string' || !/^-?\d{1,400}$/.test(digits)) {
        throw new RecordingError('This recording holds a malformed number.');
      }
      return BigInt(digits);
    }
    // NOTE(hackerwins): Export only wraps an object of the tagged shape, so
    // an array or a primitive here was not written by Export.
    const literal = object[LiteralTag];
    if (
      literal === null ||
      typeof literal !== 'object' ||
      Array.isArray(literal)
    ) {
      throw new RecordingError('This recording holds a malformed value.');
    }
    const decoded: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(literal)) {
      setOwn(decoded, key, decode(item));
    }
    return decoded;
  }
  const decoded: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(object)) {
    setOwn(decoded, key, decode(item));
  }
  return decoded;
}

/**
 * `serializeRecording` writes a recording as JSON text.
 */
export function serializeRecording(recording: Recording): string {
  try {
    return JSON.stringify(encode(recording));
  } catch (error) {
    // NOTE(hackerwins): A value nested deeper than the stack allows reaches
    // here as a RangeError, whose own text means nothing to the user.
    if (error instanceof RangeError) {
      throw new RecordingError('This document is nested too deeply to export.');
    }
    throw error;
  }
}

const formatCount = (n: number): string => n.toLocaleString('en-US');

const isShortString = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MaxShortString;

/**
 * `parseRecording` reads a recording from JSON text and checks every field
 * the panel reads, with the same guards the live port applies. It never
 * evaluates the text: `JSON.parse` only.
 */
export function parseRecording(text: string): Recording {
  if (text.length > MaxRecordingBytes) {
    throw new RecordingError(
      `This file is larger than ${MaxRecordingBytes / 1024 / 1024} MB. Open a smaller recording.`,
    );
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new RecordingError(
      'This file is not valid JSON. Choose a recording saved with Export.',
    );
  }
  if (
    raw === null ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    (raw as { format?: unknown }).format !== RecordingFormat
  ) {
    throw new RecordingError(
      'This file is not a Yorkie Devtools recording. Choose a file saved with Export.',
    );
  }

  const { version } = raw as { version?: unknown };
  if (
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < 1
  ) {
    throw new RecordingError('This recording has no valid format version.');
  }
  if (version > RecordingVersion) {
    throw new RecordingError(
      `This recording uses format version ${version}, which is newer than this Devtools reads (${RecordingVersion}). Update Yorkie Devtools to open it.`,
    );
  }

  let decoded: Record<string, unknown>;
  try {
    decoded = decode(raw) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof RecordingError) throw error;
    // NOTE(hackerwins): A file nested deeper than the stack allows reaches
    // here as a RangeError. It is not a recording Export writes.
    throw new RecordingError('This recording is nested too deeply to open.');
  }

  const {
    exportedAt,
    devtoolsVersion,
    sdkVersion,
    docKey,
    events,
    notifications,
    checkpoint,
  } = decoded;

  if (!isShortString(docKey) || docKey.length === 0) {
    throw new RecordingError('This recording does not name its document.');
  }
  if (!isShortString(exportedAt) || Number.isNaN(Date.parse(exportedAt))) {
    throw new RecordingError('This recording has no valid export time.');
  }
  if (devtoolsVersion !== undefined && !isShortString(devtoolsVersion)) {
    throw new RecordingError(
      'This recording has a malformed Devtools version.',
    );
  }
  if (sdkVersion !== undefined && !isShortString(sdkVersion)) {
    throw new RecordingError('This recording has a malformed SDK version.');
  }

  if (!Array.isArray(events)) {
    throw new RecordingError('This recording has no list of changes.');
  }
  // NOTE(hackerwins): The replay starts from an empty document, so a
  // recording cut down to its first changes would show a document the page
  // never had at the end. It is refused whole instead.
  if (events.length > MaxReplayBatches) {
    throw new RecordingError(
      `This recording has ${formatCount(events.length)} changes; Devtools opens up to ${formatCount(MaxReplayBatches)}.`,
    );
  }
  events.forEach((entry, index) => {
    if (!isReplayEventList(entry)) {
      throw new RecordingError(
        `Change ${index + 1} in this recording is malformed.`,
      );
    }
  });

  if (!Array.isArray(notifications)) {
    throw new RecordingError('This recording has no list of events.');
  }
  if (notifications.length > MaxRecordingEvents) {
    throw new RecordingError(
      `This recording has more than ${MaxRecordingEvents} events, which is more than Devtools opens.`,
    );
  }
  notifications.forEach((entry, index) => {
    if (!isDocNotification(entry)) {
      throw new RecordingError(
        `Event ${index + 1} in this recording is malformed.`,
      );
    }
  });

  if (checkpoint !== undefined) {
    const { clientSeq, serverSeq } = (checkpoint ?? {}) as Partial<Checkpoint>;
    if (
      typeof clientSeq !== 'number' ||
      !Number.isInteger(clientSeq) ||
      clientSeq < 0 ||
      typeof serverSeq !== 'string' ||
      !/^\d{1,20}$/.test(serverSeq)
    ) {
      throw new RecordingError('This recording has a malformed checkpoint.');
    }
  }

  const recording: Recording = {
    format: RecordingFormat,
    version,
    exportedAt,
    devtoolsVersion: (devtoolsVersion as string | undefined) ?? 'unknown',
    docKey,
    events: events as Array<Devtools.DocEventsForReplay>,
    notifications: notifications as Array<Devtools.DocNotification>,
  };
  if (sdkVersion) recording.sdkVersion = sdkVersion as string;
  if (checkpoint) recording.checkpoint = checkpoint as Checkpoint;
  return recording;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * `recordingFileName` names the file Export downloads:
 * `yorkie-<docKey>-<yyyymmdd-hhmmss>.json` in local time. Characters a file
 * system may refuse become `-`.
 */
export function recordingFileName(docKey: string, date: Date): string {
  const key =
    docKey
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '')
      .slice(0, 64) || 'document';
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `yorkie-${key}-${stamp}.json`;
}

/**
 * `ImportedRecordingInfo` is what the import banner says about the file.
 */
export type ImportedRecordingInfo = {
  fileName: string;
  exportedAt: string;
  sdkVersion?: string;
};

/**
 * `importBannerText` is the sentence the import banner shows.
 */
export function importBannerText(
  info: ImportedRecordingInfo,
  formatTime: (date: Date) => string = (date) => date.toLocaleString(),
): string {
  const from = info.sdkVersion
    ? ` from @yorkie-js/sdk v${info.sdkVersion.replace(/^v/i, '')}`
    : '';
  return (
    `Viewing an imported recording: ${info.fileName}, exported ` +
    `${formatTime(new Date(info.exportedAt))}${from}. ` +
    `The page's live document is paused here.`
  );
}
