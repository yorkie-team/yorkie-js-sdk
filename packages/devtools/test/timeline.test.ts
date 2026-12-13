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
import {
  DocEventScope,
  LiveSelection,
  appendToLists,
  buildLists,
  followList,
  operationPath,
  selectAt,
  stepSelection,
  summarizeEvents,
  toEventDetail,
  touchedPaths,
  containerPaths,
  rebasePath,
} from '../src/devtools/timeline';

/**
 * `record` edits a document with devtools on and returns one replayable batch
 * per `subscribe('all')` callback, the way the SDK records them.
 */
function record(edits: Array<(root: any) => void>): Array<DocEventsForReplay> {
  const doc = new yorkie.Document<any, any>('timeline', {
    enableDevtools: true,
  });
  const batches: Array<DocEventsForReplay> = [];
  doc.subscribe('all', (events) => {
    const batch = events.filter(isDocEventForReplay) as DocEventsForReplay;
    if (batch.length > 0) batches.push(batch);
  });
  for (const edit of edits) doc.update(edit);
  return batches;
}

const presence = (): DocEventsForReplay => [
  {
    type: DocEventType.Watched,
    source: 'remote',
    value: { clientID: 'peer', presence: {} },
  } as any,
];

describe('selection', () => {
  it('clamps a selected index and goes live on the last one', () => {
    expect(selectAt(2, 5)).toEqual({ index: 2, isLast: false });
    expect(selectAt(4, 5)).toEqual({ index: 4, isLast: true });
    expect(selectAt(9, 5)).toEqual({ index: 4, isLast: true });
    expect(selectAt(-3, 5)).toEqual({ index: 0, isLast: false });
    expect(selectAt(0, 1)).toEqual({ index: 0, isLast: true });
    expect(selectAt(0, 0)).toBe(LiveSelection);
  });

  it('steps within the list and stays put at either end', () => {
    const middle = { index: 2, isLast: false };
    expect(stepSelection(middle, -1, 5)).toEqual({ index: 1, isLast: false });
    expect(stepSelection(middle, 1, 5)).toEqual({ index: 3, isLast: false });
    expect(stepSelection({ index: 3, isLast: false }, 1, 5)).toEqual({
      index: 4,
      isLast: true,
    });
    const start = { index: 0, isLast: false };
    expect(stepSelection(start, -1, 5)).toBe(start);
    const end = { index: 4, isLast: true };
    expect(stepSelection(end, 1, 5)).toBe(end);
    expect(stepSelection(LiveSelection, -1, 0)).toBe(LiveSelection);
  });

  it('follows the tail and keeps a held position the list still reaches', () => {
    expect(followList({ index: 3, isLast: true }, 6)).toEqual({
      index: 5,
      isLast: true,
    });
    const held = { index: 2, isLast: false };
    expect(followList(held, 6)).toBe(held);
    expect(followList({ index: 8, isLast: false }, 6)).toEqual({
      index: 5,
      isLast: true,
    });
    expect(followList(LiveSelection, 3)).toEqual({ index: 2, isLast: true });
    expect(followList(held, 0)).toBe(LiveSelection);
    // Following hands back a new object so the replay effect sees the append.
    const live = { index: 5, isLast: true };
    expect(followList(live, 6)).not.toBe(live);
  });
});

describe('lists', () => {
  it('appends with the scope of the new batch only', () => {
    const [change] = record([(root) => (root.a = 1)]);
    const shown = buildLists([change], false);
    expect(shown.visible).toBe(shown.entries);

    const appended = appendToLists(shown, presence(), false);
    expect(appended.entries.map((e) => e.scope)).toEqual([
      DocEventScope.Root,
      DocEventScope.Presence,
    ]);
    expect(appended.visible).toBe(appended.entries);
    expect(appended.entries[0]).toBe(shown.entries[0]);
  });

  it('keeps the visible list when the filter hides the appended batch', () => {
    const [change] = record([(root) => (root.a = 1)]);
    const hidden = buildLists([change, presence()], true);
    expect(hidden.entries).toHaveLength(2);
    expect(hidden.visible).toHaveLength(1);
    expect(hidden.entries[1].isFiltered).toBe(true);

    const withPresence = appendToLists(hidden, presence(), true);
    expect(withPresence.visible).toBe(hidden.visible);
    expect(withPresence.entries).toHaveLength(3);

    const withChange = appendToLists(withPresence, change, true);
    expect(withChange.visible).toHaveLength(2);
  });
});

describe('touchedPaths', () => {
  it('names the element written, and the container removed from apart', () => {
    const batches = record([
      (root) => {
        root.title = 'draft';
        root.todos = [];
      },
      (root) => root.todos.push('write'),
      (root) => {
        root.text = new yorkie.Text();
        root.text.edit(0, 0, 'hi');
      },
      (root) => delete root.todos[0],
      (root) => delete root.title,
    ]);
    expect(batches.map(touchedPaths)).toEqual([
      ['$.title', '$.todos'],
      ['$.todos.0'],
      ['$.text'],
      [],
      [],
    ]);
    expect(batches.map(containerPaths)).toEqual([
      [],
      [],
      [],
      ['$.todos'],
      ['$'],
    ]);
    expect(touchedPaths(presence())).toEqual([]);
    expect(containerPaths(presence())).toEqual([]);
  });

  it('names the container of a remove and the member of the rest', () => {
    const batch = [
      {
        type: DocEventType.RemoteChange,
        source: 'remote',
        value: {
          operations: [
            { type: 'set', path: '$', key: 'title' },
            { type: 'add', path: '$.todos', index: 1 },
            { type: 'move', path: '$.todos', index: 0 },
            { type: 'remove', path: '$.todos', index: 2 },
            { type: 'remove', path: '$.meta', key: 'tag' },
          ],
        },
      },
    ] as any;
    expect(touchedPaths(batch)).toEqual(['$.title', '$.todos.1', '$.todos.0']);
    expect(containerPaths(batch)).toEqual(['$.todos', '$.meta']);
    // The operations table still names the member a remove took out.
    expect(operationPath({ type: 'remove', path: '$.todos', index: 2 })).toBe(
      '$.todos.2',
    );
  });

  it('skips operations it cannot read', () => {
    const malformed = [
      {
        type: DocEventType.RemoteChange,
        source: 'remote',
        value: { operations: [null, { type: 'set' }, 1, { path: '$' }] },
      },
      { type: DocEventType.LocalChange, source: 'local', value: null },
    ] as any;
    expect(touchedPaths(malformed)).toEqual([]);
    expect(containerPaths(malformed)).toEqual([]);
    expect(
      operationPath({ type: 'increase', path: '$.counter', value: 1 }),
    ).toBe('$.counter');
    expect(operationPath({ type: 'move', path: '$.list', index: 2 })).toBe(
      '$.list.2',
    );
  });
});

describe('final paths', () => {
  it('rebases a written element through a later remove in the batch', () => {
    const doc = new yorkie.Document<any, any>('rebase', {
      enableDevtools: true,
    });
    doc.update((root) => {
      root.todos = ['a', 'b'];
    });
    const batches: Array<DocEventsForReplay> = [];
    doc.subscribe('all', (events) => {
      const batch = events.filter(isDocEventForReplay) as DocEventsForReplay;
      if (batch.length > 0) batches.push(batch);
    });
    doc.update((root) => {
      root.todos.push('new');
      delete root.todos[0];
    });
    expect(JSON.parse(doc.toJSON()).todos).toEqual(['b', 'new']);
    const [batch] = batches;
    expect(touchedPaths(batch)).toEqual(['$.todos.1']);
    expect(containerPaths(batch)).toEqual(['$.todos']);
    // The operations table keeps the paths as they were when each ran.
    const ops = summarizeEvents(batch).events[0].operations!;
    expect(ops.map(operationPath)).toEqual(['$.todos.2', '$.todos.0']);
  });

  it('drops an element a later operation removed', () => {
    const batch = record([
      (root) => {
        root.todos = [];
      },
      (root) => {
        root.todos.push('a');
        delete root.todos[0];
      },
    ])[1];
    expect(touchedPaths(batch)).toEqual([]);
    expect(containerPaths(batch)).toEqual(['$.todos']);
  });

  it('rebases through add, remove, move and object removes', () => {
    const add = { type: 'add', path: '$.l', index: 1 };
    expect(rebasePath('$.l.0', add)).toBe('$.l.0');
    expect(rebasePath('$.l.1.x', add)).toBe('$.l.2.x');
    expect(rebasePath('$.l2.1', add)).toBe('$.l2.1');
    const remove = { type: 'remove', path: '$.l', index: 1 };
    expect(rebasePath('$.l.1.x', remove)).toBeUndefined();
    expect(rebasePath('$.l.3', remove)).toBe('$.l.2');
    const move = { type: 'move', path: '$.l', previousIndex: 0, index: 2 };
    expect(rebasePath('$.l.0', move)).toBe('$.l.2');
    expect(rebasePath('$.l.1', move)).toBe('$.l.0');
    expect(rebasePath('$.l.3', move)).toBe('$.l.3');
    const back = { type: 'move', path: '$.l', previousIndex: 2, index: 0 };
    expect(rebasePath('$.l.0', back)).toBe('$.l.1');
    expect(rebasePath('$.l.2', back)).toBe('$.l.0');
    const key = { type: 'remove', path: '$', key: 'm' };
    expect(rebasePath('$.m.a', key)).toBeUndefined();
    expect(rebasePath('$.mm', key)).toBe('$.mm');
    // A move without its previous index cannot be followed.
    expect(rebasePath('$.l.0', { type: 'move', path: '$.l', index: 2 })).toBe(
      '$.l.0',
    );
  });
});

describe('summarizeEvents', () => {
  it('reads a change once for every pane', () => {
    const [batch] = record([
      (root) => {
        root.title = 'draft';
      },
    ]);
    const summary = summarizeEvents(batch);
    expect(summary.scope).toBe(DocEventScope.Root);
    expect(summary.touchedPaths).toEqual(['$.title']);
    const [event] = summary.events;
    expect(event.type).toBe(DocEventType.LocalChange);
    expect(event.source).toBe('local');
    expect(event.operations).toEqual([
      { type: 'set', path: '$', key: 'title' },
    ]);
    expect(event.decoded?.operations).toHaveLength(1);
    expect(event.actor).toBe(event.decoded?.actor);
    expect(event.changeID).toBe(event.decoded?.changeID);
    expect(event.error).toBeUndefined();

    // History's event view keeps the shape it has always shown.
    expect(toEventDetail(summary)).toEqual([
      { type: event.type, value: event.value, changeInfo: event.decoded },
    ]);
  });

  it('reports a change it cannot decode in place of it', () => {
    const [batch] = record([(root) => (root.a = 1)]);
    const broken = [{ ...batch[0], rawChange: { bogus: true } }] as any;
    const summary = summarizeEvents(broken);
    expect(summary.events[0].error).toMatch(/^Cannot read this change: /);
    expect(summary.events[0].decoded).toBeUndefined();
    expect(summary.touchedPaths).toEqual(['$.a']);
    expect(toEventDetail(summary)[0]).toHaveProperty('error');
  });

  it('replaces bigints so the JSON view can render them', () => {
    const summary = summarizeEvents([
      {
        type: DocEventType.RemoteChange,
        source: 'remote',
        value: {
          operations: [{ type: 'increase', path: '$.n', value: 10n }],
        },
      },
    ] as any);
    expect(summary.events[0].operations).toEqual([
      { type: 'increase', path: '$.n', value: '10n' },
    ]);
  });
});
