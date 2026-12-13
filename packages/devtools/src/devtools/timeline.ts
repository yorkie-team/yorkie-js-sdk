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

import { Change, DocEventType, type Devtools } from '@yorkie-js/sdk';
import { replaceBigInts } from './stringify';
import { compareVersions } from './version';

/**
 * `DocEventScope` represents the scope of the document event.
 */
export enum DocEventScope {
  Root = 'root',
  Presence = 'presence',
  Document = 'document',
}

/**
 * `getDocEventsScope` returns what one recorded batch changed: the root, the
 * document's status, or only presence.
 */
export const getDocEventsScope = (
  events: Devtools.DocEventsForReplay,
): DocEventScope => {
  for (const e of events) {
    if (
      e.type === DocEventType.Snapshot ||
      e.type === DocEventType.LocalChange ||
      e.type === DocEventType.RemoteChange
    ) {
      return DocEventScope.Root;
    } else if (e.type === DocEventType.StatusChanged) {
      return DocEventScope.Document;
    }
  }

  return DocEventScope.Presence;
};

/**
 * `TimelineEntry` is one recorded batch as the panel lists it, with its scope
 * looked up once. `isFiltered` marks a batch the slider hides; the replay
 * still applies it.
 */
export type TimelineEntry = {
  event: Devtools.DocEventsForReplay;
  scope: DocEventScope;
  isFiltered: boolean;
};

/**
 * `TimelineLists` is the recorded list in the two forms the panel reads:
 * `entries` holds every batch in order, and `visible` the ones the slider
 * lists. `visible` is `entries` itself while presence is shown.
 */
export type TimelineLists = {
  entries: ReadonlyArray<TimelineEntry>;
  visible: ReadonlyArray<TimelineEntry>;
};

/**
 * `toEntry` looks up the scope of one batch and whether the presence filter
 * hides it.
 */
export function toEntry(
  event: Devtools.DocEventsForReplay,
  hidePresenceEvents: boolean,
): TimelineEntry {
  const scope = getDocEventsScope(event);
  return {
    event,
    scope,
    isFiltered: hidePresenceEvents && scope === DocEventScope.Presence,
  };
}

/**
 * `buildLists` builds both lists from a whole recorded list.
 */
export function buildLists(
  events: ReadonlyArray<Devtools.DocEventsForReplay>,
  hidePresenceEvents: boolean,
): TimelineLists {
  const entries = events.map((event) => toEntry(event, hidePresenceEvents));
  return {
    entries,
    visible: hidePresenceEvents
      ? entries.filter((entry) => !entry.isFiltered)
      : entries,
  };
}

/**
 * `appendToLists` returns the lists with one batch appended, looking up the
 * scope of that batch only.
 *
 * NOTE(hackerwins): The lists stay immutable, so every consumer that keys an
 * effect or a memo on a list sees the append. The copy that costs is a copy of
 * references, and the SDK restarts its recording at 1,000 batches, so it stays
 * small. What made an append expensive was the scope lookup re-run over every
 * batch, once per consumer, and that now runs once for the new batch.
 */
export function appendToLists(
  lists: TimelineLists,
  event: Devtools.DocEventsForReplay,
  hidePresenceEvents: boolean,
): TimelineLists {
  const entry = toEntry(event, hidePresenceEvents);
  const entries = [...lists.entries, entry];
  if (!hidePresenceEvents) return { entries, visible: entries };
  return {
    entries,
    visible: entry.isFiltered ? lists.visible : [...lists.visible, entry],
  };
}

/**
 * `TimelineSelection` is the listed position the panel shows. `index` is
 * `null` while nothing is listed. `isLast` means the user follows the tail, so
 * an appended batch moves the selection with it.
 */
// NOTE(hackerwins): `null`, not `undefined`, marks the empty selection so a
// setter that spreads the previous selection cannot drop the field.
// eslint-disable-next-line @typescript-eslint/no-restricted-types
export type TimelineSelection = { index: number | null; isLast: boolean };

/**
 * `LiveSelection` is the selection of an empty list, which follows the tail
 * once batches arrive.
 */
export const LiveSelection: TimelineSelection = { index: null, isLast: true };

/**
 * `selectAt` selects the listed batch at `index`, clamped to the list. Landing
 * on the last one follows the tail.
 */
export function selectAt(index: number, total: number): TimelineSelection {
  if (total <= 0) return LiveSelection;
  const clamped = Math.min(Math.max(Math.trunc(index), 0), total - 1);
  return { index: clamped, isLast: clamped === total - 1 };
}

/**
 * `stepSelection` moves the selection by `delta` listed batches. It returns
 * `selection` itself when the move would leave the list, so handing the result
 * to a state setter does not render again.
 */
export function stepSelection(
  selection: TimelineSelection,
  delta: number,
  total: number,
): TimelineSelection {
  if (selection.index === null || total <= 0) return selection;
  const next = selection.index + delta;
  if (next < 0 || next > total - 1) return selection;
  return selectAt(next, total);
}

/**
 * `followList` returns the selection after the listed batches changed to
 * `total` entries.
 *
 * NOTE(hackerwins): A re-announced document replaces the list with its own,
 * which can be shorter than the position the user is holding. Follow the tail
 * when the user was on it, and otherwise keep their position unless the new
 * list no longer reaches it. Following hands back a new object even when the
 * index is unchanged, since the replay effect is keyed on the selection and an
 * appended batch must reach it.
 */
export function followList(
  selection: TimelineSelection,
  total: number,
): TimelineSelection {
  // NOTE(chacha912): If there are no events, reset the selection.
  if (total === 0) return LiveSelection;
  if (
    selection.isLast ||
    selection.index === null ||
    selection.index > total - 1
  ) {
    return { index: total - 1, isLast: true };
  }
  return selection;
}

/**
 * `OperationSummary` is one operation of a change as the SDK reports it in the
 * change's `value` (`OpInfo`): its `type`, the `path` of the element it ran
 * on, and the fields of that type (`key`, `index`, `from`, `to`, `value`, ...).
 */
export type OperationSummary = {
  type: string;
  path: string;
  [field: string]: unknown;
};

/**
 * `DecodedChange` is what `Change.fromStruct` reads from a change's
 * `rawChange`, in the shape History has always shown.
 */
export type DecodedChange = {
  operations: Array<{ desc: string; executedAt: string }>;
  presenceChange: unknown;
  actor: string;
  changeID: string;
  message: string;
};

/**
 * `DocEventSummary` is one event of a recorded batch, read for display. The
 * change fields are set only for local and remote changes.
 */
export type DocEventSummary = {
  type: string;
  /** `local`, `remote` or `undoredo`, as the event says. */
  source?: string;
  /** The event's `value`, with bigints replaced. */
  value: unknown;
  actor?: string;
  changeID?: string;
  message?: string;
  /** The operations of the change from `value`, with bigints replaced. */
  operations?: Array<OperationSummary>;
  /** The change decoded from `rawChange`, absent when it cannot be read. */
  decoded?: DecodedChange;
  /** Why `rawChange` could not be read. */
  error?: string;
};

/**
 * `ChangeSummary` is a recorded batch read once for every pane that shows it.
 */
export type ChangeSummary = {
  scope: DocEventScope;
  events: Array<DocEventSummary>;
  /** The paths of the elements the batch wrote, in order, without repeats. */
  touchedPaths: Array<string>;
  /** The containers the batch removed members from. */
  containerPaths: Array<string>;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * `readOperations` returns the operations a change event reports in its
 * `value`, skipping any that lack a string `type` and `path`.
 *
 * NOTE(hackerwins): The batch arrived over a port that anything in the
 * inspected page can post to, and only its event types were checked on the
 * way in. A malformed `value` yields no operations instead of throwing while
 * a pane renders.
 */
function readOperations(value: unknown): Array<OperationSummary> {
  if (!isObject(value) || !Array.isArray(value.operations)) return [];
  return value.operations.filter(
    (op): op is OperationSummary =>
      isObject(op) &&
      typeof op.type === 'string' &&
      typeof op.path === 'string',
  );
}

/**
 * `operationPath` returns the path of the element an operation changed. Set,
 * add, move and remove report their container in `path` and the member in
 * `key` or `index`; the rest report the element itself.
 */
export function operationPath(op: OperationSummary): string {
  switch (op.type) {
    case 'set':
      return typeof op.key === 'string' ? `${op.path}.${op.key}` : op.path;
    case 'add':
    case 'move':
      return typeof op.index === 'number' ? `${op.path}.${op.index}` : op.path;
    case 'remove':
      if (typeof op.key === 'string') return `${op.path}.${op.key}`;
      if (typeof op.index === 'number') return `${op.path}.${op.index}`;
      return op.path;
    default:
      return op.path;
  }
}

/**
 * `touchedPaths` returns the paths of the elements a recorded batch wrote,
 * like `$.todos.0`, in order and without repeats: set, add and move name the
 * element they wrote. A remove is in `containerPaths` instead. Batches that
 * hold no change (presence, status, snapshots) touch none.
 */
export function touchedPaths(
  events: Devtools.DocEventsForReplay,
): Array<string> {
  return collectFinalPaths(events, (op) =>
    op.type === 'remove' ? undefined : operationPath(op),
  );
}

/**
 * `containerPaths` returns the paths of the containers a recorded batch
 * removed members from, like `$.todos`, in order and without repeats.
 *
 * NOTE(hackerwins): After a remove, the path of the removed member names
 * another element (the next one moved into its index) or none at all, so
 * marking it would point at something the change did not touch. The
 * container is what changed, but only its membership: the members it still
 * holds are untouched, so this list is kept apart from `touchedPaths`, whose
 * paths also mark everything under them.
 */
export function containerPaths(
  events: Devtools.DocEventsForReplay,
): Array<string> {
  return collectFinalPaths(events, (op) =>
    op.type === 'remove' ? op.path : undefined,
  );
}

/**
 * `rebasePath` returns where `path`, named before `op` ran, points after it,
 * or undefined when `op` removed the element at `path` or an ancestor.
 *
 * - `add` at index `i` of array `C`: `C.k` with `k >= i` becomes `C.(k+1)`.
 * - `remove` of `C.j` (or of `C.key`): that member and everything under it
 *   are gone; for an array, `C.k` with `k > j` becomes `C.(k-1)`.
 * - `move` from `previousIndex` to `index` in `C`: the moved member follows
 *   it and the members between shift by one toward the gap.
 *
 * Every other operation leaves the paths of other elements as they were.
 */
export function rebasePath(
  path: string,
  op: OperationSummary,
): string | undefined {
  const prefix = `${op.path}.`;
  if (!path.startsWith(prefix)) return path;
  const rest = path.slice(prefix.length);
  const dot = rest.indexOf('.');
  const head = dot === -1 ? rest : rest.slice(0, dot);
  const tail = dot === -1 ? '' : rest.slice(dot);
  if (op.type === 'remove' && typeof op.key === 'string') {
    return head === op.key ? undefined : path;
  }
  if (!/^\d+$/.test(head)) return path;
  const k = Number(head);
  const at = (index: number) => `${op.path}.${index}${tail}`;
  switch (op.type) {
    case 'add':
      if (typeof op.index !== 'number') return path;
      return k >= op.index ? at(k + 1) : path;
    case 'remove':
      if (typeof op.index !== 'number') return path;
      if (k === op.index) return undefined;
      return k > op.index ? at(k - 1) : path;
    case 'move': {
      const from = op.previousIndex;
      const to = op.index;
      if (typeof from !== 'number' || typeof to !== 'number') return path;
      if (k === from) return at(to);
      if (from < to && k > from && k <= to) return at(k - 1);
      if (from > to && k >= to && k < from) return at(k + 1);
      return path;
    }
    default:
      return path;
  }
}

/**
 * `collectFinalPaths` returns the paths `pick` names for the operations of
 * the batch's changes, in order and without repeats, each rebased through
 * the operations that ran after it, so they name elements of the document
 * the batch left. A path whose element a later operation removed is dropped.
 *
 * NOTE(hackerwins): Each operation reports its path as it was when it ran.
 * After a push of `'new'` to `['a', 'b']` and a delete of index 0 in one
 * update, the add reports `$.todos.2`, but `'new'` ends at `$.todos.1`,
 * where the tree highlights. The operations table keeps the execution-time
 * paths. Rebasing knows array add, remove and move and object remove; a
 * remove or move that reports no index or key (an older SDK, or one by
 * creation time) leaves the paths as they were, so they can be off by one.
 */
function collectFinalPaths(
  events: Devtools.DocEventsForReplay,
  pick: (op: OperationSummary) => string | undefined,
): Array<string> {
  let paths: Array<string> = [];
  for (const event of events) {
    if (
      event.type !== DocEventType.LocalChange &&
      event.type !== DocEventType.RemoteChange
    ) {
      continue;
    }
    for (const op of readOperations(event.value)) {
      const next: Array<string> = [];
      for (const path of paths) {
        const moved = rebasePath(path, op);
        if (moved !== undefined) next.push(moved);
      }
      paths = next;
      const path = pick(op);
      if (path !== undefined) paths.push(path);
    }
  }
  return [...new Set(paths)];
}

/**
 * `removalPaths` returns what the removes of a recorded batch name, for
 * search only: the container, like `$.todos`, and the removed member as it
 * was addressed when the remove ran, like `$.todos.0`.
 *
 * NOTE(hackerwins): These stay out of `touchedPaths` and `containerPaths`,
 * which mark the Document tree; a removed member's path there would mark
 * whatever moved into its index.
 */
export function removalPaths(
  events: Devtools.DocEventsForReplay,
): Array<string> {
  const paths = new Set<string>();
  for (const path of containerPaths(events)) paths.add(path);
  for (const path of collectPaths(events, (op) =>
    op.type === 'remove' ? operationPath(op) : undefined,
  )) {
    paths.add(path);
  }
  return [...paths];
}

/**
 * `collectPaths` returns the paths `pick` names for the operations of the
 * batch's changes, in order and without repeats.
 */
function collectPaths(
  events: Devtools.DocEventsForReplay,
  pick: (op: OperationSummary) => string | undefined,
): Array<string> {
  const paths = new Set<string>();
  for (const event of events) {
    if (
      event.type !== DocEventType.LocalChange &&
      event.type !== DocEventType.RemoteChange
    ) {
      continue;
    }
    for (const op of readOperations(event.value)) {
      const path = pick(op);
      if (path !== undefined) paths.add(path);
    }
  }
  return [...paths];
}

/**
 * `decodeChange` reads a change's `rawChange` the way History has shown it.
 * It throws when the SDK cannot read the struct.
 */
function decodeChange(rawChange: unknown): DecodedChange {
  const change = Change.fromStruct(rawChange as never);
  return {
    operations: change.getOperations().map((op) => {
      // TODO(chacha912): Enhance to show the operation structure.
      return {
        desc: op.toTestString(),
        executedAt: op.getExecutedAt().toTestString(),
      };
    }),
    presenceChange: replaceBigInts(change.getPresenceChange()),
    actor: change.getID().getActorID(),
    changeID: change.getID().toTestString(),
    message: change.getMessage(),
  };
}

/**
 * `summarizeEvents` reads a recorded batch for display: each event's type,
 * source and value, and for a change its actor, ID, message and operations.
 *
 * The result is handed to `react-json-view`, which stringifies what it is
 * given, so the bigints an event carries — the value of an increase on a Long
 * counter, a presence value outside the int32 range — are replaced first.
 */
export function summarizeEvents(
  events: Devtools.DocEventsForReplay,
): ChangeSummary {
  const summaries: Array<DocEventSummary> = [];
  for (const docEvent of events) {
    const summary: DocEventSummary = {
      type: docEvent.type,
      value: replaceBigInts(docEvent.value),
    };
    if (typeof docEvent.source === 'string') summary.source = docEvent.source;
    if (
      docEvent.type === DocEventType.LocalChange ||
      docEvent.type === DocEventType.RemoteChange
    ) {
      summary.operations = replaceBigInts(
        readOperations(docEvent.value),
      ) as Array<OperationSummary>;
      const value = docEvent.value as unknown;
      if (isObject(value) && typeof value.message === 'string') {
        summary.message = value.message;
      }
      if (isObject(value) && typeof value.actor === 'string') {
        summary.actor = value.actor;
      }
      // NOTE(hackerwins): A pane reads this while rendering, so a struct the
      // SDK cannot read would throw to the error boundary and take the whole
      // panel with it, and "Try again" would fail the same way. Show what
      // went wrong in place of this event's change instead.
      try {
        const decoded = decodeChange(docEvent.rawChange);
        summary.decoded = decoded;
        summary.actor = decoded.actor;
        summary.changeID = decoded.changeID;
        summary.message = decoded.message;
      } catch (error) {
        summary.error = `Cannot read this change: ${
          error instanceof Error ? error.message : String(error)
        }`;
      }
    }
    summaries.push(summary);
  }
  return {
    scope: getDocEventsScope(events),
    events: summaries,
    touchedPaths: touchedPaths(events),
    containerPaths: containerPaths(events),
  };
}

/**
 * `toEventDetail` returns a summary in the shape History's event view has
 * always shown: `type` and `value`, then `changeInfo` or `error` for a change.
 */
export function toEventDetail(summary: ChangeSummary): Array<unknown> {
  return summary.events.map((e) => {
    if (e.decoded)
      return { type: e.type, value: e.value, changeInfo: e.decoded };
    if (e.error !== undefined) {
      return { type: e.type, value: e.value, error: e.error };
    }
    return { type: e.type, value: e.value };
  });
}

/**
 * `Checkpoint` is the document's checkpoint as the SDK reports it on
 * `doc::checkpoint`: the last `clientSeq` of this client the server has
 * acknowledged, the last `serverSeq` this client has received, and the index
 * of the first recorded batch whose local changes count from the same
 * `clientSeq` counter.
 */
export type Checkpoint = {
  clientSeq: number;
  serverSeq: string;
  since?: number;
};

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/**
 * `isCheckpoint` checks that a value posted as a checkpoint has the shape the
 * sync state is derived from.
 */
export function isCheckpoint(value: unknown): value is Checkpoint {
  if (!isObject(value)) return false;
  const { clientSeq, serverSeq, since } = value;
  return (
    isCount(clientSeq) &&
    typeof serverSeq === 'string' &&
    /^\d+$/.test(serverSeq) &&
    (since === undefined || isCount(since))
  );
}

/**
 * `toCheckpoint` returns the checkpoint fields of a posted value, without the
 * rest of the message, or `undefined` when it is not a checkpoint.
 */
export function toCheckpoint(value: unknown): Checkpoint | undefined {
  if (!isCheckpoint(value)) return undefined;
  const checkpoint: Checkpoint = {
    clientSeq: value.clientSeq,
    serverSeq: value.serverSeq,
  };
  if (value.since !== undefined) checkpoint.since = value.since;
  return checkpoint;
}

/**
 * `SyncState` is whether the server has a recorded change: `pushed` and
 * `pending` for this client's own changes, `remote` for a change that came
 * from the server, `unknown` when the SDK reports no checkpoint, and
 * `reanchored` for a local change recorded before the `clientSeq` counter
 * started over.
 */
export type SyncState =
  | 'pushed'
  | 'pending'
  | 'remote'
  | 'unknown'
  | 'reanchored';

/**
 * `localClientSeq` returns the highest `clientSeq` of the local changes in a
 * batch, or `undefined` when the batch has no local change that carries one
 * (presence only, status, snapshot).
 */
export function localClientSeq(
  events: Devtools.DocEventsForReplay,
): number | undefined {
  let seq: number | undefined;
  for (const event of events) {
    if (event.type !== DocEventType.LocalChange) continue;
    const value = event.value as unknown;
    if (!isObject(value) || !isCount(value.clientSeq)) continue;
    seq = seq === undefined ? value.clientSeq : Math.max(seq, value.clientSeq);
  }
  return seq;
}

/**
 * `syncStateOf` returns the sync state of the batch recorded at `index`, or
 * `undefined` for a batch that is neither a local change nor came from the
 * server.
 *
 * NOTE(hackerwins): Every local change of one recording comes from one
 * Document, so they share one `clientSeq` counter and the actor is not
 * compared: an attach re-issues the pre-attach changes to the client's actor
 * and restarts the recording. The counter only goes back on a re-anchor or a
 * restore, and the SDK reports that as `since`. A change recorded before it
 * shows `reanchored` rather than a `pushed` its `clientSeq` would wrongly
 * claim.
 */
export function syncStateOf(
  events: Devtools.DocEventsForReplay,
  index: number,
  checkpoint: Checkpoint | undefined,
): SyncState | undefined {
  if (events[0]?.source === 'remote') return 'remote';
  const seq = localClientSeq(events);
  if (seq === undefined) return undefined;
  if (!checkpoint) return 'unknown';
  if (index < (checkpoint.since ?? 0)) return 'reanchored';
  return seq <= checkpoint.clientSeq ? 'pushed' : 'pending';
}

/**
 * `SyncStates` is the sync state of every recorded batch that has one, and how
 * many of them are pending.
 */
export type SyncStates = {
  byEvent: ReadonlyMap<Devtools.DocEventsForReplay, SyncState>;
  pending: number;
};

/**
 * `deriveSyncStates` reads the sync state of every recorded batch. It takes
 * the full recording, not the listed one, because `since` indexes the
 * recording; the result is keyed by batch so a filtered list can look its
 * entries up.
 */
export function deriveSyncStates(
  entries: ReadonlyArray<TimelineEntry>,
  checkpoint: Checkpoint | undefined,
): SyncStates {
  const byEvent = new Map<Devtools.DocEventsForReplay, SyncState>();
  let pending = 0;
  for (let i = 0; i < entries.length; i++) {
    const state = syncStateOf(entries[i].event, i, checkpoint);
    if (state === undefined) continue;
    byEvent.set(entries[i].event, state);
    if (state === 'pending') pending++;
  }
  return { byEvent, pending };
}

/**
 * `LastSDKWithoutCheckpoint` is the last release of `@yorkie-js/sdk` that does
 * not send `doc::checkpoint`.
 *
 * NOTE(hackerwins): The message ships in the release after this one. A build
 * from main between the two also reports this version, but it sends the
 * checkpoint, so the label only names it until the first one arrives.
 */
export const LastSDKWithoutCheckpoint = '0.7.32';

/**
 * `syncStateLabel` returns how the change detail names a sync state, like
 * `Pushed (as of server seq 12)`. `sdkVersion` is the version the page's SDK
 * announced, if any.
 */
export function syncStateLabel(
  state: SyncState,
  checkpoint: Checkpoint | undefined,
  sdkVersion?: string,
): string {
  switch (state) {
    case 'pushed':
      return `Pushed (as of server seq ${checkpoint?.serverSeq ?? '?'})`;
    case 'pending':
      return 'Pending';
    case 'remote':
      return 'From the server';
    case 'unknown':
      // NOTE(hackerwins): A current SDK also leaves the state unknown until
      // its first checkpoint arrives, or while no Document on the page is
      // attached under the key, so the SDK is only blamed when its version
      // says it predates the checkpoint.
      return (compareVersions(sdkVersion, LastSDKWithoutCheckpoint) ?? 1) <= 0
        ? 'Sync state unknown (SDK too old)'
        : 'Sync state unknown';
    case 'reanchored':
      return 'Sync state unknown (recorded before a re-anchor)';
  }
}
