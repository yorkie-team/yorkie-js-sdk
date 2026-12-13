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

import { describe, it, expect, vi } from 'vitest';
import yorkie, { DocEventType } from '@yorkie-js/sdk';
import {
  isDocEventForReplay,
  type DocEventsForReplay,
} from '@yorkie-js/sdk/src/devtools/types';
import { advanceReplay } from '../src/devtools/replay';
import {
  createRecording,
  parseRecording,
  serializeRecording,
} from '../src/devtools/recording';

vi.mock('../src/port', () => ({ connectPort: vi.fn(), sendToSDK: vi.fn() }));

type Doc = InstanceType<typeof yorkie.Document>;

/**
 * `record` edits a source document, including values the SDK reads back as
 * a `bigint`, and returns its replayable batches the way the SDK records
 * them (see replay.document.test.ts).
 */
function record(): { source: Doc; batches: Array<DocEventsForReplay> } {
  const source = new yorkie.Document<any, any>('recording-source', {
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
    // Past the int32 range, so the SDK stores a Long.
    root.updatedAt = 1765600000000;
    root.counter = new yorkie.Counter(10n);
  });
  source.update((root) => root.todos.push('write'));
  source.update((root) => root.counter.increase(9007199254740993n as any));
  source.update((root) => {
    root.title = 'final';
    root.text = new yorkie.Text();
    root.text.edit(0, 0, 'hello');
  });
  source.update((root) => root.text.edit(5, 5, ' world'));
  batches.push([
    {
      type: DocEventType.Watched,
      source: 'remote',
      value: { clientID: 'other-client', presence: { name: 'peer' } },
    } as any,
  ]);
  return { source, batches };
}

const replayAll = (batches: Array<DocEventsForReplay>) => {
  const entries = batches.map((event) => ({ event, isFiltered: false }));
  return advanceReplay(
    undefined,
    {
      docKey: 'recording-target',
      syncGeneration: 1,
      hidePresenceEvents: false,
    },
    entries,
    entries.length - 1,
    () => new yorkie.Document('recording-target'),
    (doc: Doc, entry) => doc.applyDocEventsForReplay(entry.event),
  );
};

describe('a recording of a real Document', () => {
  it('replays after export and import to the same root', () => {
    const { source, batches } = record();
    // The batches carry bigints, which plain JSON refuses.
    expect(() => JSON.stringify(batches)).toThrow();

    const text = serializeRecording(
      createRecording({
        docKey: 'recording-source',
        events: batches,
        notifications: [],
      }),
    );
    const imported = parseRecording(text);

    const live = replayAll(batches);
    const fromFile = replayAll(imported.events);
    expect(live.failure).toBeUndefined();
    expect(fromFile.failure).toBeUndefined();
    expect(fromFile.state.doc.toSortedJSON()).toBe(source.toSortedJSON());
    expect(fromFile.state.doc.toJSForTest()).toEqual(
      live.state.doc.toJSForTest(),
    );
    expect(fromFile.state.doc.getOthersForTest()).toEqual(
      live.state.doc.getOthersForTest(),
    );
    expect(source.toSortedJSON()).toContain('"title":"final"');
  });
});
