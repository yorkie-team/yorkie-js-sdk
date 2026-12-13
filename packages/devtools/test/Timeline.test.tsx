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

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import yorkie, { DocEventType } from '@yorkie-js/sdk';
import {
  isDocEventForReplay,
  type DocEventsForReplay,
} from '@yorkie-js/sdk/src/devtools/types';

const { handlers } = vi.hoisted(() => ({
  handlers: [] as Array<(message: unknown) => void>,
}));
vi.mock('../src/port', () => ({
  connectPort: (onMessage: (message: unknown) => void) => {
    handlers.push(onMessage);
  },
  sendToSDK: () => undefined,
}));

import {
  YorkieSourceProvider,
  useYorkieDoc,
} from '../src/devtools/contexts/YorkieSource';
import { TimelineStrip } from '../src/devtools/components/history/TimelineStrip';
import { DocEventScope, type TimelineEntry } from '../src/devtools/timeline';
import {
  TimelineProvider,
  useTimeline,
  type Timeline,
} from '../src/devtools/contexts/Timeline';

const DocKey = 'timeline-doc';

/**
 * `record` returns the replayable batches of a few edits, one per
 * `subscribe('all')` callback, then a remote peer joining.
 */
function record(): Array<DocEventsForReplay> {
  const source = new yorkie.Document<any, any>('timeline-source', {
    enableDevtools: true,
  });
  const batches: Array<DocEventsForReplay> = [];
  source.subscribe('all', (events) => {
    const batch = events.filter(isDocEventForReplay) as DocEventsForReplay;
    if (batch.length > 0) batches.push(batch);
  });
  source.update((root) => {
    root.todos = [];
  });
  for (const todo of ['a', 'b', 'c', 'd']) {
    source.update((root) => root.todos.push(todo));
  }
  batches.push([
    {
      type: DocEventType.Watched,
      source: 'remote',
      value: { clientID: 'peer', presence: { name: 'peer' } },
    } as any,
  ]);
  return batches;
}

let timeline: Timeline;
let shown: any;
const Probe = () => {
  timeline = useTimeline();
  [shown] = useYorkieDoc();
  return null;
};

const send = (message: unknown) => {
  act(() => {
    handlers[handlers.length - 1](message);
  });
};
const run = (action: () => void) => act(action);
const todos = () => shown?.toJSForTest().value.todos?.value ?? null;

describe('TimelineProvider', () => {
  let apply: ReturnType<typeof vi.spyOn>;
  let batches: Array<DocEventsForReplay>;

  beforeEach(() => {
    vi.stubGlobal('chrome', {
      devtools: { inspectedWindow: { tabId: 1 } },
      tabs: { onUpdated: { addListener: vi.fn(), removeListener: vi.fn() } },
    });
    apply = vi.spyOn(yorkie.Document.prototype, 'applyDocEventsForReplay');
    batches = record();
    render(
      <YorkieSourceProvider>
        <TimelineProvider>
          <Probe />
        </TimelineProvider>
      </YorkieSourceProvider>,
    );
    send({ msg: 'doc::available', docKey: DocKey });
  });

  afterEach(() => {
    cleanup();
    apply.mockRestore();
    vi.unstubAllGlobals();
    handlers.length = 0;
  });

  it('applies only the appended batches while following the tail', () => {
    send({
      msg: 'doc::sync::full',
      docKey: DocKey,
      events: batches.slice(0, 3),
    });
    expect(timeline.total).toBe(3);
    expect(timeline.selectedIndex).toBe(2);
    expect(timeline.isLive).toBe(true);
    expect(apply).toHaveBeenCalledTimes(3);
    expect(Object.keys(todos())).toHaveLength(2);

    send({ msg: 'doc::sync::partial', docKey: DocKey, event: batches[3] });
    expect(timeline.selectedIndex).toBe(3);
    expect(apply).toHaveBeenCalledTimes(4);
    expect(timeline.selectedEvent).toBe(batches[3]);
    expect(timeline.selectedChangeInfo?.touchedPaths).toEqual(['$.todos.2']);
    expect(Object.keys(todos())).toHaveLength(3);
  });

  it('holds a past position, then goes back to live', () => {
    send({
      msg: 'doc::sync::full',
      docKey: DocKey,
      events: batches.slice(0, 4),
    });
    run(() => timeline.stepBack());
    expect(timeline.selectedIndex).toBe(2);
    expect(timeline.isLive).toBe(false);
    expect(Object.keys(todos())).toHaveLength(2);

    send({ msg: 'doc::sync::partial', docKey: DocKey, event: batches[4] });
    expect(timeline.total).toBe(5);
    expect(timeline.selectedIndex).toBe(2);
    expect(timeline.isLive).toBe(false);

    run(() => timeline.goLive());
    expect(timeline.selectedIndex).toBe(4);
    expect(timeline.isLive).toBe(true);
    expect(Object.keys(todos())).toHaveLength(4);

    run(() => timeline.first());
    expect(timeline.selectedIndex).toBe(0);
    run(() => timeline.stepBack());
    expect(timeline.selectedIndex).toBe(0);
    run(() => timeline.select(3));
    run(() => timeline.stepForward());
    expect(timeline.selectedIndex).toBe(4);
    expect(timeline.isLive).toBe(true);
  });

  it('goes back to live when the presence filter flips', () => {
    send({ msg: 'doc::sync::full', docKey: DocKey, events: batches });
    expect(timeline.total).toBe(6);
    run(() => timeline.select(1));
    expect(timeline.isLive).toBe(false);

    run(() => timeline.setHidePresenceEvents(true));
    expect(timeline.hidePresenceEvents).toBe(true);
    expect(timeline.total).toBe(5);
    expect(timeline.selectedIndex).toBe(4);
    expect(timeline.isLive).toBe(true);
    expect(timeline.events.every((e) => e.scope === 'root')).toBe(true);

    run(() => timeline.setHidePresenceEvents((hide) => !hide));
    expect(timeline.total).toBe(6);
    expect(timeline.selectedIndex).toBe(5);
  });

  it('keeps the selection when the filter is set to its value', () => {
    send({
      msg: 'doc::sync::full',
      docKey: DocKey,
      events: batches.slice(0, 3),
    });
    run(() => timeline.select(1));
    run(() => timeline.setHidePresenceEvents(false));
    expect(timeline.selectedIndex).toBe(1);

    run(() => timeline.setHidePresenceEvents(true));
    run(() => timeline.setHidePresenceEvents(true));
    expect(timeline.hidePresenceEvents).toBe(true);
    expect(timeline.selectedIndex).toBe(2);
    expect(timeline.isLive).toBe(true);
  });

  it('clears the selection when the document goes away', () => {
    send({ msg: 'doc::sync::full', docKey: DocKey, events: batches });
    send({ msg: 'doc::unavailable', docKey: DocKey });
    expect(timeline.total).toBe(0);
    expect(timeline.selectedIndex).toBeNull();
    expect(timeline.selectedEvent).toEqual([]);
    expect(timeline.selectedChangeInfo).toBeUndefined();
  });
});

describe('TimelineStrip', () => {
  const entries = (count: number): Array<TimelineEntry> =>
    Array.from({ length: count }, () => ({
      event: [
        {
          type: DocEventType.LocalChange,
          source: 'local',
          value: { operations: [] },
        },
      ] as unknown as DocEventsForReplay,
      scope: DocEventScope.Root,
      isFiltered: false,
    }));

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      vi.fn(function () {
        return { observe: () => undefined, disconnect: () => undefined };
      }),
    );
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders marks after a shorter list clamps the scroll', () => {
    const long = entries(1000);
    const { container, rerender } = render(
      <TimelineStrip
        events={long}
        selectedIndex={999}
        matches={undefined}
        onSelect={() => undefined}
      />,
    );
    // NOTE(hackerwins): jsdom neither scrolls nor clamps, so the track keeps
    // its own offset and the test clamps it the way a browser would.
    const track = container.querySelector('.history-track') as HTMLElement;
    let offset = 0;
    Object.defineProperty(track, 'scrollLeft', {
      get: () => offset,
      set: (value: number) => {
        offset = value;
      },
    });
    offset = 23400;
    fireEvent.scroll(track);
    expect(container.querySelectorAll('.history-mark').length).toBeGreaterThan(
      0,
    );

    offset = 0;
    rerender(
      <TimelineStrip
        events={entries(20)}
        selectedIndex={19}
        matches={undefined}
        onSelect={() => undefined}
      />,
    );
    expect(container.querySelectorAll('.history-mark')).toHaveLength(20);
  });
});
