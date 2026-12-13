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
import { DocEventType } from '@yorkie-js/sdk';
import type { DocEventsForReplay } from '@yorkie-js/sdk/src/devtools/types';
import { DocEventScope, type TimelineEntry } from '../src/devtools/timeline';
import {
  adjacentMatch,
  eventLine,
  findMatches,
  isFiltering,
  markInfo,
  markTitle,
  markValueText,
  parseQuery,
  valuePreview,
} from '../src/devtools/components/history/changes';
import {
  contentWidth,
  navTitle,
  paneKeyAction,
  revealScrollLeft,
  sliderKeyTarget,
  visibleRange,
} from '../src/devtools/components/history/windowing';

const actorA = '000000000000000000a11ce0';
const actorB = '000000000000000000000b0b';

const change = (
  source: 'local' | 'remote',
  actor: string,
  message: string,
  operations: Array<Record<string, unknown>>,
): TimelineEntry => ({
  event: [
    {
      type:
        source === 'local'
          ? DocEventType.LocalChange
          : DocEventType.RemoteChange,
      source,
      value: { actor, message, operations },
      rawChange: {},
    },
  ] as unknown as DocEventsForReplay,
  scope: DocEventScope.Root,
  isFiltered: false,
});

const presence = (clientID: string): TimelineEntry => ({
  event: [
    {
      type: DocEventType.PresenceChanged,
      source: 'remote',
      value: { clientID, presence: { cursor: 1 } },
    },
  ] as unknown as DocEventsForReplay,
  scope: DocEventScope.Presence,
  isFiltered: false,
});

const entries = [
  change('local', actorA, 'add a todo', [
    { type: 'add', path: '$.todos', index: 2, value: 'Ship' },
  ]),
  presence(actorB),
  change('remote', actorB, 'rename', [
    { type: 'set', path: '$', key: 'title', value: 'Roadmap' },
  ]),
  change('local', actorA, '', [
    { type: 'edit', path: '$.notes', from: 0, to: 0, value: { content: 'hi' } },
  ]),
];

const all = { document: true, presence: true };

describe('history markInfo', () => {
  it('reads origin, kind, actor, message, paths and operation types', () => {
    expect(markInfo(entries[0])).toMatchObject({
      origin: 'local',
      kind: 'document',
      actor: actorA,
      message: 'add a todo',
      paths: ['$.todos.2'],
      opTypes: ['add'],
    });
    expect(markInfo(entries[1])).toMatchObject({
      origin: 'remote',
      kind: 'presence',
      actor: actorB,
      paths: [],
    });
    // An empty message is no message.
    expect(markInfo(entries[3]).message).toBeUndefined();
  });

  it('titles and announces a mark', () => {
    expect(markTitle(0, markInfo(entries[0]))).toBe(
      '#1 · Local · Document · add a todo',
    );
    expect(markTitle(3, markInfo(entries[3]))).toBe(
      '#4 · Local · Document · $.notes',
    );
    expect(markTitle(1, markInfo(entries[1]))).toBe(
      '#2 · Remote · Presence · Presence changed',
    );
    expect(markValueText(2, 4, markInfo(entries[2]))).toBe(
      'Change 3 of 4, remote document change by …0b0b',
    );
  });

  it('adds the sync state of a local change to its title and value text', () => {
    expect(markTitle(0, markInfo(entries[0]), 'pending')).toBe(
      '#1 · Local · Document · add a todo · Pending',
    );
    expect(markTitle(0, markInfo(entries[0]), 'pushed')).toBe(
      '#1 · Local · Document · add a todo · Pushed',
    );
    // Only a known local state is named on the strip.
    expect(markTitle(1, markInfo(entries[1]), 'remote')).toBe(
      '#2 · Remote · Presence · Presence changed',
    );
    expect(markTitle(0, markInfo(entries[0]), 'unknown')).toBe(
      '#1 · Local · Document · add a todo',
    );
    expect(markValueText(0, 4, markInfo(entries[0]), 'pending')).toMatch(
      /, pending$/,
    );
  });
});

describe('history filter', () => {
  it('matches on paths, actor prefix or suffix, message and op type', () => {
    expect(findMatches(entries, parseQuery('todos'), all)).toEqual([0]);
    expect(findMatches(entries, parseQuery('$.title'), all)).toEqual([2]);
    expect(findMatches(entries, parseQuery('…0b0b'), all)).toEqual([1, 2]);
    expect(findMatches(entries, parseQuery('00000000'), all)).toEqual([
      0, 1, 2, 3,
    ]);
    expect(findMatches(entries, parseQuery('RENAME'), all)).toEqual([2]);
    expect(findMatches(entries, parseQuery('ed'), all)).toEqual([3]);
    expect(findMatches(entries, parseQuery('nothing'), all)).toEqual([]);
  });

  it('matches a change that only removes, by its container path', () => {
    const removal: TimelineEntry = change('local', actorA, '', [
      { type: 'remove', path: '$.todos', index: 0 },
    ]);
    expect(markInfo(removal)).toMatchObject({
      paths: [],
      removedPaths: ['$.todos', '$.todos.0'],
    });
    expect(findMatches([removal], parseQuery('$.todos'), all)).toEqual([0]);
    expect(findMatches([removal], parseQuery('todos.0'), all)).toEqual([0]);
  });

  it('requires every term and the kind to match', () => {
    expect(findMatches(entries, parseQuery('a11ce0 add'), all)).toEqual([0]);
    expect(
      findMatches(entries, parseQuery('0b0b'), {
        document: false,
        presence: true,
      }),
    ).toEqual([1]);
    expect(
      findMatches(entries, [], { document: true, presence: false }),
    ).toEqual([0, 2, 3]);
  });

  it('knows when it narrows anything', () => {
    expect(isFiltering([], all)).toBe(false);
    expect(isFiltering(parseQuery('   '), all)).toBe(false);
    expect(isFiltering(['x'], all)).toBe(true);
    expect(isFiltering([], { document: false, presence: true })).toBe(true);
  });

  it('finds the match before and after a position', () => {
    const matches = [2, 5, 9];
    expect(adjacentMatch(matches, 5, 1)).toBe(9);
    expect(adjacentMatch(matches, 5, -1)).toBe(2);
    expect(adjacentMatch(matches, 6, -1)).toBe(5);
    expect(adjacentMatch(matches, 6, 1)).toBe(9);
    expect(adjacentMatch(matches, 9, 1)).toBeUndefined();
    expect(adjacentMatch(matches, 2, -1)).toBeUndefined();
    expect(adjacentMatch(matches, 0, 1)).toBe(2);
    expect(adjacentMatch(matches, null, -1)).toBe(9);
    expect(adjacentMatch([], 3, 1)).toBeUndefined();
  });

  it('previews an operation value on one line', () => {
    expect(valuePreview({ type: 'add', path: '$', value: 'Ship' })).toBe(
      '"Ship"',
    );
    // The path already names the member of a remove.
    expect(valuePreview({ type: 'remove', path: '$', index: 1 })).toBe('');
    expect(valuePreview({ type: 'move', path: '$', index: 1, from: 2 })).toBe(
      '{"from":2}',
    );
    const long = valuePreview({
      type: 'set',
      path: '$',
      value: 'x'.repeat(200),
    });
    expect(long).toHaveLength(80);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('history event line', () => {
  it('summarizes a change and a presence event', () => {
    expect(
      eventLine({
        type: 'local-change',
        value: {},
        actor: actorA,
        message: 'add a todo',
        operations: [{ type: 'add', path: '$.todos' }],
      }).join(' · '),
    ).toBe("Local change · actor …1ce0 · 'add a todo' · 1 operation");
    expect(
      eventLine({
        type: 'presence-changed',
        value: { clientID: actorB, presence: {} },
      }).join(' · '),
    ).toBe('Presence changed · client …0b0b');
  });
});

describe('history windowing', () => {
  it('renders only the slots in view plus overscan', () => {
    // 24px slots after 4px padding; 240px viewport at 0 shows 0..10.
    expect(visibleRange(0, 240, 900, 0)).toEqual({ start: 0, end: 10 });
    expect(visibleRange(0, 240, 900, 8)).toEqual({ start: 0, end: 18 });
    expect(visibleRange(4 + 24 * 100, 240, 900, 8)).toEqual({
      start: 92,
      end: 118,
    });
    expect(visibleRange(1e6, 240, 900, 8)).toEqual({ start: 900, end: 900 });
    expect(visibleRange(0, 240, 5, 8)).toEqual({ start: 0, end: 5 });
    expect(visibleRange(0, 240, 0, 8)).toEqual({ start: 0, end: 0 });
  });

  it('sizes the content and reveals a slot only when it is off screen', () => {
    expect(contentWidth(10)).toBe(248);
    expect(revealScrollLeft(3, 0, 240)).toBeUndefined();
    // Slot 100 spans 2404..2428; centered in 240px puts scrollLeft at 2296.
    expect(revealScrollLeft(100, 0, 240)).toBe(2296);
    expect(revealScrollLeft(0, 500, 240)).toBe(0);
  });

  it('maps slider keys to a target slot', () => {
    expect(sliderKeyTarget('ArrowLeft', 5, 10)).toBe(4);
    expect(sliderKeyTarget('ArrowRight', 9, 10)).toBe(9);
    expect(sliderKeyTarget('ArrowLeft', 0, 10)).toBe(0);
    expect(sliderKeyTarget('Home', 5, 10)).toBe(0);
    expect(sliderKeyTarget('End', 5, 10)).toBe(9);
    expect(sliderKeyTarget('PageDown', 5, 100)).toBe(0);
    expect(sliderKeyTarget('PageUp', 5, 100)).toBe(15);
    expect(sliderKeyTarget('ArrowLeft', null, 10)).toBe(8);
    expect(sliderKeyTarget('Enter', 5, 10)).toBeUndefined();
    expect(sliderKeyTarget('Home', null, 0)).toBeUndefined();
  });
});

describe('History keys', () => {
  it('maps pane keys outside fields, the slider and the detail', () => {
    document.body.innerHTML = `
      <div class="devtools-history">
        <button id="nav"></button>
        <input id="search" type="search" />
        <div id="strip" role="slider"></div>
        <div class="history-detail" tabindex="0"><pre id="raw"></pre></div>
      </div>`;
    const at = (id: string) => document.getElementById(id)!;
    expect(paneKeyAction('ArrowLeft', at('nav'))).toBe('prev');
    expect(paneKeyAction('ArrowRight', at('nav'))).toBe('next');
    expect(paneKeyAction('Home', at('nav'))).toBe('first');
    expect(paneKeyAction('End', at('nav'))).toBe('last');
    expect(paneKeyAction('Enter', at('nav'))).toBeUndefined();
    expect(paneKeyAction('Home', at('search'))).toBeUndefined();
    expect(paneKeyAction('ArrowLeft', at('strip'))).toBeUndefined();
    expect(paneKeyAction('Home', at('raw'))).toBeUndefined();
    expect(
      paneKeyAction('End', document.querySelector('.history-detail')!),
    ).toBeUndefined();
    document.body.innerHTML = '';
  });

  it('names the keys only while the buttons step every change', () => {
    expect(navTitle('prev', false)).toBe('Previous change (←)');
    expect(navTitle('last', false)).toBe('Latest change (End)');
    expect(navTitle('first', true)).toBe('First match');
    expect(navTitle('prev', true)).toBe('Previous match');
    expect(navTitle('next', true)).toBe('Next match');
    expect(navTitle('last', true)).toBe('Last match');
  });
});
