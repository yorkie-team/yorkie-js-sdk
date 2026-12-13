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

// NOTE(hackerwins): Presence is whatever the app put there, read from the
// inspected page. These helpers pick out the fields that identify a client
// and reject anything that is not plainly what it claims to be.

/**
 * `ColorPattern` accepts a hex color, an `rgb()`/`rgba()`/`hsl()`/`hsla()`
 * call with numeric arguments, or a bare color keyword. Nothing else reaches
 * a `style` attribute: no `url()`, `var()`, `;` or quotes.
 */
const ColorPattern = new RegExp(
  '^(?:' +
    '#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})' +
    '|(?:rgba?|hsla?)\\(\\s*[0-9.]+(?:deg|%)?(?:\\s*[,\\s/]\\s*[0-9.]+%?){2,3}\\s*\\)' +
    '|[a-z]{3,20}' +
    ')$',
  'i',
);

/** Keywords that match the pattern but draw no visible color. */
const NoColorKeywords = new Set([
  'transparent',
  'inherit',
  'initial',
  'unset',
  'revert',
  'currentcolor',
  'none',
]);

const NameKeys = ['name', 'username', 'displayName'] as const;
const MaxNameLength = 40;

type PresenceLike = unknown;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * `presenceColor` returns the `color` of a presence when it is a CSS color
 * string the pattern accepts, or `undefined`.
 */
export function presenceColor(presence: PresenceLike): string | undefined {
  if (!isRecord(presence)) return undefined;
  const color = presence.color;
  if (typeof color !== 'string') return undefined;
  const value = color.trim();
  if (value.length > 64 || !ColorPattern.test(value)) return undefined;
  if (NoColorKeywords.has(value.toLowerCase())) return undefined;
  return value;
}

/**
 * `presenceName` returns the first of `name`, `username` and `displayName`
 * that is a non-empty string, shortened to `MaxNameLength`.
 */
export function presenceName(presence: PresenceLike): string | undefined {
  if (!isRecord(presence)) return undefined;
  for (const key of NameKeys) {
    const value = presence[key];
    if (typeof value !== 'string') continue;
    const name = value.trim();
    if (!name) continue;
    return name.length > MaxNameLength
      ? `${name.slice(0, MaxNameLength - 1)}…`
      : name;
  }
  return undefined;
}

/**
 * `shortClientID` returns the last six characters of a client ID, which is
 * how the panel tells clients apart at a glance; the full ID goes in a title.
 */
export function shortClientID(clientID: unknown): string {
  if (typeof clientID !== 'string') return '';
  return clientID.length > 6 ? clientID.slice(-6) : clientID;
}

/**
 * `changeActors` returns the clients behind a summarized batch: the actor of
 * each change, and the client of each presence event, which carries it in
 * `value.clientID` instead.
 */
export function changeActors(
  events: ReadonlyArray<{ actor?: unknown; value?: unknown }> | undefined,
): Set<string> {
  const actors = new Set<string>();
  if (!Array.isArray(events)) return actors;
  for (const event of events) {
    if (!isRecord(event)) continue;
    if (typeof event.actor === 'string') {
      actors.add(event.actor);
    } else if (
      isRecord(event.value) &&
      typeof event.value.clientID === 'string'
    ) {
      actors.add(event.value.clientID);
    }
  }
  return actors;
}
