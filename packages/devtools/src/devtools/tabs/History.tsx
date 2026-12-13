/*
 * Copyright 2024 The Yorkie Authors. All rights reserved.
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

import { useEffect, useMemo, useState, useRef } from 'react';
import Slider from 'rc-slider';
import { JSONView } from '../components/JsonView';
import { CursorIcon, DocumentIcon } from '../icons';
import { DocEventScope, toEventDetail } from '../timeline';
import { useTimeline } from '../contexts/Timeline';

// eslint-disable-next-line @typescript-eslint/naming-convention
const SLIDER_MARK_WIDTH = 24;

/**
 * Renders the History tab showing the document events and their details.
 *
 * @param props.style - Inline styles for the root container.
 */
export function History({ style }) {
  const {
    events,
    selectedIndex,
    selectedChangeInfo,
    replayFailure: failure,
    select,
    stepBack,
    stepForward,
    first,
    goLive,
    hidePresenceEvents,
    setHidePresenceEvents,
  } = useTimeline();
  const [openHistory, setOpenHistory] = useState(false);
  const [sliderMarks, setSliderMarks] = useState({});
  const scrollRef = useRef(null);
  const eventDetail = useMemo(
    () => (selectedChangeInfo ? toEventDetail(selectedChangeInfo) : []),
    [selectedChangeInfo],
  );

  const handleSliderEvent = (value) => {
    select(value);
  };

  const toggleHidePresenceEvent = () => {
    setHidePresenceEvents((prev: boolean) => !prev);
  };

  useEffect(() => {
    if (!openHistory || selectedIndex === null) return;
    if (scrollRef.current) {
      scrollRef.current.scrollLeft =
        selectedIndex * SLIDER_MARK_WIDTH - scrollRef.current.clientWidth / 2;
    }
  }, [openHistory, selectedIndex]);

  useEffect(() => {
    if (!openHistory || events.length === 0) return;

    const marks = {};
    for (const [index, event] of events.entries()) {
      const source = event.event[0].source;

      marks[index] = (
        <span className={`mark-history mark-${source} mark-${event.scope}`}>
          {event.scope === DocEventScope.Presence ? (
            <CursorIcon />
          ) : (
            <DocumentIcon />
          )}
        </span>
      );
    }
    setSliderMarks(marks);
  }, [openHistory, events]);

  return (
    <div
      className="devtools-history"
      style={{
        minHeight: openHistory ? 80 : 40,
        maxHeight: openHistory ? '90%' : 40,
        ...style,
      }}
    >
      <div className="content-wrap">
        <div className="devtools-tab-toolbar">
          <span className="title">
            History
            <button
              className="toggle-tab-btn"
              onClick={() => {
                setOpenHistory((v) => !v);
              }}
            >
              {openHistory ? '▾' : '▸'}
            </button>
          </span>
          {failure && (
            <span
              className="history-replay-failure"
              role="status"
              title={failure.message}
            >
              Replay stopped at event {failure.index + 1} of {events.length} —
              showing the state before it
            </span>
          )}
          {openHistory && (
            <span>
              <span className="devtools-history-buttons">
                <span className="history-index">
                  {events.length === 0 || selectedIndex === null
                    ? 0
                    : selectedIndex + 1}{' '}
                  / {events.length}
                </span>
                <button onClick={first}>⇤</button>
                <button onClick={stepBack}>←</button>
                <button onClick={stepForward}>→</button>
                <button onClick={goLive}>⇥</button>
                <button
                  onClick={toggleHidePresenceEvent}
                  title={
                    hidePresenceEvents
                      ? 'Show only root changes'
                      : 'Show all changes'
                  }
                >
                  {hidePresenceEvents ? '¥' : 'Y'}
                </button>
              </span>
            </span>
          )}
        </div>
        {openHistory && (
          <>
            <div
              ref={scrollRef}
              style={{ width: '100%', overflowX: 'auto', minHeight: '46px' }}
              className="history-slider-wrap"
              data-length={events.length}
            >
              <Slider
                dots
                min={0}
                marks={sliderMarks}
                max={events.length - 1}
                value={selectedIndex}
                step={1}
                onChange={handleSliderEvent}
                style={{
                  width: events.length * SLIDER_MARK_WIDTH + 'px',
                }}
              />
            </div>
            <div className="devtools-event-wrap">
              <JSONView src={eventDetail} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
