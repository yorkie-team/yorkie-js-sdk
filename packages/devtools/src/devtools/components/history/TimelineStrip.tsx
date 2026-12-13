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

import { memo, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { SyncStates, TimelineEntry } from '../../timeline';
import { markInfo, markTitle, markValueText } from './changes';
import {
  MarkWidth,
  StripPadding,
  contentWidth,
  revealScrollLeft,
  sliderKeyTarget,
  visibleRange,
} from './windowing';

type MarkProps = {
  index: number;
  origin: 'local' | 'remote';
  kind: 'document' | 'presence';
  title: string;
  selected: boolean;
  /** Whether a filter is set and this change passes it. */
  match: boolean;
  /** Whether a filter is set and this change does not pass it. */
  dimmed: boolean;
  /** Whether this is a local change the server has not acknowledged yet. */
  pending: boolean;
  onSelect: (index: number) => void;
};

// NOTE(hackerwins): A pending change keeps its shape and color and gains a
// dashed halo, so it stays distinct from a presence ring at a glance and in
// forced colors. `currentColor` follows the origin color in either theme.
/**
 * `Mark` is one change on the strip. It is a pointer target only: the strip
 * itself is the slider that keyboard and assistive tech use.
 */
const Mark = memo(function Mark({
  index,
  origin,
  kind,
  title,
  selected,
  match,
  dimmed,
  pending,
  onSelect,
}: MarkProps) {
  const classes = [
    'history-mark',
    `history-mark--${origin}`,
    `history-mark--${kind}`,
  ];
  if (selected) classes.push('is-selected');
  if (match) classes.push('is-match');
  if (dimmed) classes.push('is-dimmed');
  if (pending) classes.push('is-pending');
  return (
    <span
      className={classes.join(' ')}
      style={{ left: StripPadding + index * MarkWidth }}
      title={title}
      onPointerDown={(e) => {
        // NOTE(hackerwins): Keep focus on the strip, which owns the keys,
        // instead of letting the click land on nothing focusable.
        e.preventDefault();
        (e.currentTarget.parentElement?.parentElement as HTMLElement)?.focus();
        onSelect(index);
      }}
    >
      <span className="history-mark-shape" aria-hidden="true" />
    </span>
  );
});

/**
 * `TimelineStrip` lists the changes as marks on a horizontal slider and
 * renders only the marks in view, so following a long history costs the
 * same per change as a short one.
 *
 * @param props.events - The listed changes.
 * @param props.selectedIndex - The listed position shown.
 * @param props.matches - The listed indices that pass the filter, if one is set.
 * @param props.syncStates - Whether the server has each change.
 * @param props.onSelect - Selects the change at an index.
 */
export function TimelineStrip({
  events,
  selectedIndex,
  matches,
  syncStates,
  onSelect,
}: {
  events: ReadonlyArray<TimelineEntry>;
  // eslint-disable-next-line @typescript-eslint/no-restricted-types
  selectedIndex: number | null;
  matches: ReadonlySet<number> | undefined;
  syncStates?: SyncStates;
  onSelect: (index: number) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [width, setWidth] = useState(0);
  const total = events.length;

  useLayoutEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    if (selectedIndex !== null && width !== 0) {
      const next = revealScrollLeft(
        selectedIndex,
        el.scrollLeft,
        el.clientWidth,
      );
      if (next !== undefined) el.scrollLeft = next;
    }
    // NOTE(hackerwins): A shorter list (another document) makes the browser
    // clamp `scrollLeft` without a promised `scroll` event, and a window
    // computed from the old offset would render no marks. Read it back on
    // every change, before paint, whether or not this effect scrolled.
    setScrollLeft(el.scrollLeft);
  }, [selectedIndex, width, total]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const target = sliderKeyTarget(e.key, selectedIndex, total);
    if (target === undefined) return;
    e.preventDefault();
    // NOTE(hackerwins): The pane also maps arrows to the navigation buttons;
    // on the slider they step one change, as a slider should, even while a
    // filter is set and the buttons step between matches (their titles then
    // drop the key, see `navTitle`).
    e.stopPropagation();
    onSelect(target);
  };

  const { start, end } = visibleRange(scrollLeft, width, total);
  const marks = [];
  for (let i = start; i < end; i++) {
    const info = markInfo(events[i]);
    const state = syncStates?.byEvent.get(events[i].event);
    marks.push(
      <Mark
        key={i}
        index={i}
        origin={info.origin}
        kind={info.kind}
        title={markTitle(i, info, state)}
        selected={i === selectedIndex}
        match={!!matches?.has(i)}
        dimmed={!!matches && !matches.has(i)}
        pending={state === 'pending'}
        onSelect={onSelect}
      />,
    );
  }
  const selectedInfo =
    selectedIndex !== null && events[selectedIndex]
      ? markInfo(events[selectedIndex])
      : undefined;

  return (
    <div className="history-strip">
      <div
        ref={trackRef}
        className="history-track"
        role="slider"
        tabIndex={0}
        aria-label="Changes"
        aria-orientation="horizontal"
        aria-valuemin={total ? 1 : 0}
        aria-valuemax={total}
        aria-valuenow={selectedIndex === null ? 0 : selectedIndex + 1}
        aria-valuetext={
          selectedInfo
            ? markValueText(
                selectedIndex,
                total,
                selectedInfo,
                syncStates?.byEvent.get(events[selectedIndex].event),
              )
            : 'No changes'
        }
        onKeyDown={onKeyDown}
        onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}
        data-length={total}
      >
        <div
          className="history-track-content"
          style={{ width: contentWidth(total) }}
        >
          {marks}
        </div>
      </div>
      <div className="history-legend" aria-hidden="true">
        <span className="history-legend-item history-mark--local">
          <span className="history-legend-dot" />
          Local
        </span>
        <span className="history-legend-item history-mark--remote">
          <span className="history-legend-dot" />
          Remote
        </span>
        <span className="history-legend-item">
          <span className="history-legend-shape history-mark--document" />
          Document
        </span>
        <span className="history-legend-item">
          <span className="history-legend-shape history-mark--presence" />
          Presence
        </span>
        {!!syncStates?.pending && (
          <span className="history-legend-item">
            <span className="history-legend-shape history-legend-shape--pending" />
            Pending
          </span>
        )}
      </div>
    </div>
  );
}
