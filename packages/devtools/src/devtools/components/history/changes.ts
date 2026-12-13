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

import { DocEventType, type Devtools } from '@yorkie-js/sdk';
import {
  DocEventScope,
  removalPaths,
  touchedPaths,
  type DocEventSummary,
  type OperationSummary,
  type SyncState,
  type TimelineEntry,
} from '../../timeline';

/**
 * `MarkInfo` is what History shows for one listed change on the timeline
 * strip, and what the filter matches it against.
 */
export type MarkInfo = {
  origin: 'local' | 'remote';
  kind: 'document' | 'presence';
  /** The actor of the change, or the client whose presence changed. */
  actor?: string;
  message?: string;
  /** The paths the change touched, like `$.todos.0`. */
  paths: Array<string>;
  /**
   * The containers and members the change removed from, like `$.todos` and
   * `$.todos.0`. Only the filter reads them; they mark nothing.
   */
  removedPaths: Array<string>;
  /** The operation types in the change, like `set`, without repeats. */
  opTypes: Array<string>;
  /** The type of the first event, like `local-change`. */
  eventType: string;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * `originOf` returns whether a recorded batch came from this client. Undo
 * and redo are local edits.
 */
function originOf(events: Devtools.DocEventsForReplay): 'local' | 'remote' {
  return events[0]?.source === 'remote' ? 'remote' : 'local';
}

// NOTE(hackerwins): A listed batch never changes once recorded, and the strip
// asks for the same few dozen on every append, so the reading is cached per
// batch instead of per render.
const markCache = new WeakMap<Devtools.DocEventsForReplay, MarkInfo>();

/**
 * `markInfo` reads what the timeline strip and the filter need from a listed
 * batch: where it came from, whether it changed the document or only
 * presence, and its actor, message, paths and operation types. It does not
 * decode `rawChange`, so it is cheap enough to run for every batch.
 */
export function markInfo(entry: TimelineEntry): MarkInfo {
  const cached = markCache.get(entry.event);
  if (cached) return cached;

  let actor: string | undefined;
  let message: string | undefined;
  const opTypes = new Set<string>();
  for (const event of entry.event) {
    const value = event.value as unknown;
    if (!isObject(value)) continue;
    if (
      event.type === DocEventType.LocalChange ||
      event.type === DocEventType.RemoteChange
    ) {
      if (actor === undefined && typeof value.actor === 'string') {
        actor = value.actor;
      }
      if (message === undefined && typeof value.message === 'string') {
        message = value.message || undefined;
      }
      if (Array.isArray(value.operations)) {
        for (const op of value.operations) {
          if (isObject(op) && typeof op.type === 'string') opTypes.add(op.type);
        }
      }
    } else if (actor === undefined && typeof value.clientID === 'string') {
      actor = value.clientID;
    }
  }
  const info: MarkInfo = {
    origin: originOf(entry.event),
    kind: entry.scope === DocEventScope.Presence ? 'presence' : 'document',
    actor,
    message,
    paths: touchedPaths(entry.event),
    removedPaths: removalPaths(entry.event),
    opTypes: [...opTypes],
    eventType: entry.event[0]?.type ?? '',
  };
  markCache.set(entry.event, info);
  return info;
}

/**
 * `shortActor` returns the last four characters of an actor ID, the way the
 * panel shows actors next to each other, like `…ab12`.
 */
export function shortActor(actor: string): string {
  return actor.length > 4 ? `…${actor.slice(-4)}` : actor;
}

/**
 * `eventTypeLabel` turns an event type like `local-change` into the label
 * the panel shows, like `Local change`.
 */
export function eventTypeLabel(type: string): string {
  const words = type.replace(/[-_]/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Event';
}

const capitalize = (s: string) => s[0].toUpperCase() + s.slice(1);

/**
 * `shortSyncState` returns the word the strip adds for a local change whose
 * sync state is known, like `Pending`, or `undefined` for any other change.
 */
export function shortSyncState(state?: SyncState): string | undefined {
  if (state === 'pushed') return 'Pushed';
  if (state === 'pending') return 'Pending';
  return undefined;
}

/**
 * `markTitle` returns the tooltip of the change at `index`, like
 * `#12 · Local · Document · add a todo · Pending`.
 */
export function markTitle(
  index: number,
  info: MarkInfo,
  state?: SyncState,
): string {
  const subject =
    info.message ?? info.paths[0] ?? eventTypeLabel(info.eventType);
  const parts = [
    `#${index + 1}`,
    capitalize(info.origin),
    capitalize(info.kind),
    subject,
  ];
  const sync = shortSyncState(state);
  if (sync) parts.push(sync);
  return parts.join(' · ');
}

/**
 * `markValueText` returns what the strip announces for the change at `index`
 * of `total`, like `Change 12 of 214, local document change by …ab12`.
 */
export function markValueText(
  index: number,
  total: number,
  info: MarkInfo,
  state?: SyncState,
): string {
  const by = info.actor ? ` by ${shortActor(info.actor)}` : '';
  const sync = shortSyncState(state);
  return (
    `Change ${index + 1} of ${total}, ${info.origin} ${info.kind} change${by}` +
    (sync ? `, ${sync.toLowerCase()}` : '')
  );
}

/**
 * `TypeFilter` is which kinds of change the filter keeps.
 */
export type TypeFilter = { document: boolean; presence: boolean };

/**
 * `parseQuery` splits the filter text into lowercase terms. An empty result
 * means no text filter.
 */
export function parseQuery(query: string): Array<string> {
  return query
    .toLowerCase()
    .split(/\s+/)
    .map((term) => term.replace(/^…/, ''))
    .filter((term) => term.length > 0);
}

/**
 * `matchesTerm` reports whether one filter term names the change: part of a
 * touched or removed path or of the message, the start of an operation type, or the
 * start or end of the actor ID (the panel shows actors by their last four
 * characters).
 */
function matchesTerm(info: MarkInfo, term: string): boolean {
  const hasTerm = (p: string) => p.toLowerCase().includes(term);
  if (info.paths.some(hasTerm) || info.removedPaths.some(hasTerm)) return true;
  if (info.message?.toLowerCase().includes(term)) return true;
  if (info.opTypes.some((t) => t.toLowerCase().startsWith(term))) return true;
  const actor = info.actor?.toLowerCase();
  return !!actor && (actor.startsWith(term) || actor.endsWith(term));
}

/**
 * `matchesChange` reports whether a change passes the filter: its kind is
 * kept and every term names it.
 */
export function matchesChange(
  info: MarkInfo,
  terms: ReadonlyArray<string>,
  types: TypeFilter,
): boolean {
  if (!types[info.kind]) return false;
  return terms.every((term) => matchesTerm(info, term));
}

/**
 * `isFiltering` reports whether the filter narrows anything: some text, or a
 * kind switched off.
 */
export function isFiltering(
  terms: ReadonlyArray<string>,
  types: TypeFilter,
): boolean {
  return terms.length > 0 || !types.document || !types.presence;
}

/**
 * `findMatches` returns the listed indices that pass the filter, ascending.
 */
export function findMatches(
  entries: ReadonlyArray<TimelineEntry>,
  terms: ReadonlyArray<string>,
  types: TypeFilter,
): Array<number> {
  const matches: Array<number> = [];
  for (let i = 0; i < entries.length; i++) {
    if (matchesChange(markInfo(entries[i]), terms, types)) matches.push(i);
  }
  return matches;
}

/**
 * `adjacentMatch` returns the match before (`-1`) or after (`1`) `from`, or
 * `undefined` when there is none. `from` itself does not count. A `null`
 * position counts as past the end, so stepping back finds the last match.
 */
export function adjacentMatch(
  matches: ReadonlyArray<number>,
  // eslint-disable-next-line @typescript-eslint/no-restricted-types
  from: number | null,
  direction: -1 | 1,
): number | undefined {
  const at = from ?? Infinity;
  let lo = 0;
  let hi = matches.length;
  // The first match greater than `at`.
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (matches[mid] > at) hi = mid;
    else lo = mid + 1;
  }
  if (direction === 1) return matches[lo];
  const before = matches[lo - 1] === at ? lo - 2 : lo - 1;
  return before >= 0 ? matches[before] : undefined;
}

/**
 * `valuePreview` returns a one-line preview of what an operation wrote: its
 * `value`, or else the fields of its type that the path does not already
 * say, cut to `max` characters.
 */
export function valuePreview(op: OperationSummary, max = 80): string {
  let preview: string;
  if (op.value !== undefined) {
    preview =
      typeof op.value === 'string'
        ? JSON.stringify(op.value)
        : stringify(op.value);
  } else {
    const rest: Record<string, unknown> = {};
    // NOTE(hackerwins): `operationPath` already folds the member of a set,
    // add, move or remove into the path, so it is not repeated here.
    const folded = ['set', 'add', 'move', 'remove'].includes(op.type);
    for (const [k, v] of Object.entries(op)) {
      if (k === 'type' || k === 'path') continue;
      if (folded && (k === 'key' || k === 'index')) continue;
      rest[k] = v;
    }
    preview = Object.keys(rest).length ? stringify(rest) : '';
  }
  return preview.length > max ? `${preview.slice(0, max - 1)}…` : preview;
}

/**
 * `stringify` returns JSON for a preview, or `String(value)` when it has none.
 */
function stringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * `eventLine` returns the parts of the one-line summary of an event, like
 * `Local change · actor …ab12 · 'add a todo' · 3 operations`, or
 * `Presence changed · client …0b0b`.
 */
export function eventLine(event: DocEventSummary): Array<string> {
  const parts = [eventTypeLabel(event.type)];
  if (event.actor) parts.push(`actor ${shortActor(event.actor)}`);
  if (event.message) parts.push(`'${event.message}'`);
  if (event.operations) {
    parts.push(plural(event.operations.length, 'operation'));
  }
  const value = event.value as { clientID?: unknown } | undefined;
  if (!event.actor && typeof value?.clientID === 'string') {
    parts.push(`client ${shortActor(value.clientID)}`);
  }
  return parts;
}
