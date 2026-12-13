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

import { describe, it, expect } from 'vitest';
import yorkie, { DocEventType } from '@yorkie-js/sdk';
import {
  isDocEventForReplay,
  type DocEventsForReplay,
} from '@yorkie-js/sdk/src/devtools/types';
import { advanceReplay, createView } from '../src/devtools/replay';

type Doc = InstanceType<typeof yorkie.Document>;
type Entry = { event: DocEventsForReplay; isFiltered: boolean };

/**
 * `record` edits a source document and returns its replayable batches the
 * way the SDK records them: one batch per `subscribe('all')` callback, split
 * with `isDocEventForReplay`. `enableDevtools` makes local changes carry the
 * `rawChange` the replay applies.
 */
function record(): { source: Doc; batches: Array<DocEventsForReplay> } {
  const source = new yorkie.Document<any, any>('replay-source', {
    enableDevtools: true,
  });
  const batches: Array<DocEventsForReplay> = [];
  source.subscribe('all', (events) => {
    const batch: DocEventsForReplay = [];
    for (const event of events) {
      if (isDocEventForReplay(event)) batch.push(event);
    }
    if (batch.length > 0) batches.push(batch);
  });

  source.update((root) => {
    root.title = 'draft';
    root.todos = [];
  });
  source.update((root) => root.todos.push('write'));
  source.update((root) => root.todos.push('review'));
  source.update((root) => {
    root.title = 'final';
    root.text = new yorkie.Text();
    root.text.edit(0, 0, 'hello');
  });
  source.update((root) => root.text.edit(5, 5, ' world'));
  source.update((root) => delete root.todos[0]);

  // A remote client joins, as a watched event the SDK would record.
  batches.push([
    {
      type: DocEventType.Watched,
      source: 'remote',
      value: { clientID: 'other-client', presence: { name: 'peer' } },
    } as any,
  ]);
  return { source, batches };
}

const replay = () => {
  const makeDoc = () => new yorkie.Document('replay-target');
  const apply = (doc: Doc, entry: Entry) =>
    doc.applyDocEventsForReplay(entry.event);
  return { makeDoc, apply };
};

describe('advanceReplay on a Document', () => {
  const key = {
    docKey: 'replay-target',
    syncGeneration: 1,
    hidePresenceEvents: false,
  };

  it('replays [0, k) then [k, n) to the same state as [0, n)', () => {
    const { source, batches } = record();
    expect(batches.length).toBeGreaterThan(5);
    const entries = batches.map((event) => ({ event, isFiltered: false }));
    const n = entries.length;
    const { makeDoc, apply } = replay();

    const full = advanceReplay(undefined, key, entries, n - 1, makeDoc, apply);
    expect(full.failure).toBeUndefined();

    for (const k of [1, 3, n - 1]) {
      const head = advanceReplay(
        undefined,
        key,
        entries.slice(0, k),
        k - 1,
        makeDoc,
        apply,
      );
      const tail = advanceReplay(
        head.state,
        key,
        entries,
        n - 1,
        makeDoc,
        apply,
      );
      expect(tail.state.doc).toBe(head.state.doc);
      expect(tail.state.progress.applied).toBe(n);
      expect(tail.state.doc.toJSForTest()).toEqual(
        full.state.doc.toJSForTest(),
      );
      expect(tail.state.doc.getOthersForTest()).toEqual(
        full.state.doc.getOthersForTest(),
      );
    }
    // The replay reaches the source document's own state.
    expect(full.state.doc.toSortedJSON()).toBe(source.toSortedJSON());
    expect(source.toSortedJSON()).toContain('"title":"final"');
  });
});

describe('createView on a Document', () => {
  it('forwards the methods the tabs read', () => {
    const entries = record().batches.map((event) => ({
      event,
      isFiltered: false,
    }));
    const { makeDoc, apply } = replay();
    const { doc } = advanceReplay(
      undefined,
      { docKey: 'replay-target', syncGeneration: 1, hidePresenceEvents: false },
      entries,
      entries.length - 1,
      makeDoc,
      apply,
    ).state;

    const view = createView(doc);
    expect(view).not.toBe(doc);
    expect(view.toJSForTest()).toEqual(doc.toJSForTest());
    expect(view.getSelfForTest()).toEqual(doc.getSelfForTest());
    expect(view.getOthersForTest()).toEqual(doc.getOthersForTest());
    expect(view.getOthersForTest()).toHaveLength(1);
  });
});
