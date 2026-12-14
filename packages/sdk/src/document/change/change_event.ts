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

import type { Json } from '@yorkie-js/sdk/src/document/document';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';

/**
 * `ChangeEventsCapability` is the name the server advertises in
 * `ChangePack.capabilities` when it delivers `Change.events` through the
 * project's `DocumentChangeEvent` event webhook. Absence means a pushed event
 * is silently dropped, so events are not sent without it.
 */
export const ChangeEventsCapability = 'change-events';

/**
 * `MaxChangeEvents` is the most events one change may carry.
 */
export const MaxChangeEvents = 10;

/**
 * `MaxChangeEventTypeLength` is the longest an event type may be.
 */
export const MaxChangeEventTypeLength = 64;

/**
 * `MaxChangeEventPayloadBytes` is the largest an event payload may be, as
 * UTF-8 JSON text.
 */
export const MaxChangeEventPayloadBytes = 4096;

const changeEventTypePattern = /^[a-z0-9][a-z0-9._-]*$/;

/**
 * `ChangeEventInput` is an app-defined notice passed to `Document.update`.
 * The payload is any JSON value; it is serialized with `JSON.stringify`.
 */
export type ChangeEventInput = {
  type: string;
  payload: Json;
};

/**
 * `ChangeEvent` is an app-defined notice attached to a change, in the form it
 * travels in: the payload is already JSON text. A server with the
 * `change-events` capability delivers it through the event webhook after the
 * change is stored, and never stores or returns it.
 */
export type ChangeEvent = {
  type: string;
  payload: string;
};

/**
 * `UpdateOptions` are the options of `Document.update`.
 */
export type UpdateOptions = {
  /**
   * `message` is a description of the change.
   */
  message?: string;

  /**
   * `events` are app-defined notices attached to the change. They need a
   * server that advertises the `change-events` capability; check with
   * `Document.supportsChangeEvents` first.
   */
  events?: Array<ChangeEventInput>;
};

/**
 * `toChangeEvents` validates the given events against the limits the server
 * enforces and returns them with their payloads serialized. It throws
 * `ErrInvalidArgument` on the first violation.
 */
export function toChangeEvents(events: unknown): Array<ChangeEvent> {
  if (!Array.isArray(events)) {
    throw new YorkieError(
      Code.ErrInvalidArgument,
      'change events must be an array',
    );
  }
  if (events.length > MaxChangeEvents) {
    throw new YorkieError(
      Code.ErrInvalidArgument,
      `too many change events: ${events.length} > ${MaxChangeEvents}`,
    );
  }

  // An index loop, not `map`: `map` skips the holes of a sparse array, so a
  // hole would pass here and fail later, on every push.
  const result: Array<ChangeEvent> = [];
  for (let index = 0; index < events.length; index++) {
    const event: unknown = events[index];
    if (typeof event !== 'object' || event === null) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `change event ${index} must be an object`,
      );
    }

    const { type, payload } = event as { type: unknown; payload: unknown };
    if (
      typeof type !== 'string' ||
      type.length === 0 ||
      type.length > MaxChangeEventTypeLength ||
      !changeEventTypePattern.test(type)
    ) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `change event ${index} has an invalid type: it must be 1-` +
          `${MaxChangeEventTypeLength} characters of ` +
          `${changeEventTypePattern.source}`,
      );
    }

    let text: string | undefined;
    try {
      text = JSON.stringify(payload);
    } catch (err) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `change event ${index} has a payload that is not JSON: ${err}`,
      );
    }
    // `JSON.stringify` returns undefined for a missing payload, a function
    // and a symbol: none of them is a JSON document.
    if (text === undefined || text === '') {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `change event ${index} needs a JSON payload`,
      );
    }

    const size = new TextEncoder().encode(text).length;
    if (size > MaxChangeEventPayloadBytes) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `change event ${index} payload is too large: ` +
          `${size} > ${MaxChangeEventPayloadBytes} bytes`,
      );
    }

    result.push({ type, payload: text });
  }
  return result;
}
