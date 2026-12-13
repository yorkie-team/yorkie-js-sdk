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

/**
 * `isDocNotification` checks that a value posted as a notification has the
 * shape the Notifications tab reads: an object with an `event` object whose
 * `type` is a string.
 */
export function isDocNotification(
  value: unknown,
): value is Devtools.DocNotification {
  if (typeof value !== 'object' || value === null) return false;
  const { event } = value as { event?: unknown };
  if (typeof event !== 'object' || event === null) return false;
  // NOTE(hackerwins): The Notifications tab renders `type` as a React child,
  // so an object there would throw while rendering.
  return typeof (event as { type?: unknown }).type === 'string';
}

/**
 * `isReplayEventList` checks that a value posted as one replay entry has the
 * shape History and the scope lookup read: a non-empty list whose every entry
 * is an object with a string `type`. History reads `event[0].source`, so an
 * empty list or a `null` entry would throw while rendering.
 */
export function isReplayEventList(
  value: unknown,
): value is Devtools.DocEventsForReplay {
  if (!Array.isArray(value) || value.length === 0) return false;
  return value.every(
    (e) =>
      typeof e === 'object' &&
      e !== null &&
      typeof (e as { type?: unknown }).type === 'string',
  );
}
