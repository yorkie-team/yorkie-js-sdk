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

import { useMemo, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FirstIcon,
  LastIcon,
  NextIcon,
  PrevIcon,
} from '../icons';
import { useTimeline } from '../contexts/Timeline';
import { useRecordingControl, useSDKVersion } from '../contexts/YorkieSource';
import { usePanes } from '../contexts/Panes';
import { ChangeDetail } from '../components/history/ChangeDetail';
import { TimelineStrip } from '../components/history/TimelineStrip';
import {
  navTitle,
  paneKeyAction,
  type NavAction,
} from '../components/history/windowing';
import {
  adjacentMatch,
  findMatches,
  isFiltering,
  parseQuery,
  type TypeFilter,
} from '../components/history/changes';

const BodyId = 'devtools-history-body';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * Renders the History pane: the recorded changes of the current document on
 * a timeline strip, a filter, and the selected change in words.
 *
 * @param props.style - Inline styles for the root; the shell sizes the pane.
 */
export function History({ style }: { style?: CSSProperties }) {
  const {
    events,
    total,
    selectedIndex,
    isLive,
    selectedChangeInfo,
    replayFailure: failure,
    select,
    stepBack,
    stepForward,
    first,
    goLive,
    hidePresenceEvents,
    setHidePresenceEvents,
    checkpoint,
    syncStates,
    selectedSyncState,
  } = useTimeline();
  // NOTE(hackerwins): An imported recording has no live end, only its last
  // change, so the toolbar names that instead.
  const { isImported } = useRecordingControl();
  const sdkVersion = useSDKVersion();
  const { historyOpen, setHistoryOpen } = usePanes();
  const [query, setQuery] = useState('');
  const [showDocument, setShowDocument] = useState(true);
  const showPresence = !hidePresenceEvents;

  // NOTE(hackerwins): Hiding presence takes those changes off the list (the
  // replay still applies them), so only the document chip and the text
  // narrow the matches among what is listed.
  const terms = useMemo(() => parseQuery(query), [query]);
  const matchTypes: TypeFilter = useMemo(
    () => ({ document: showDocument, presence: true }),
    [showDocument],
  );
  const filtering = isFiltering(terms, matchTypes);
  const matchList = useMemo(
    () =>
      filtering && historyOpen
        ? findMatches(events, terms, matchTypes)
        : undefined,
    [filtering, historyOpen, events, terms, matchTypes],
  );
  const matchSet = useMemo(
    () => (matchList ? new Set(matchList) : undefined),
    [matchList],
  );

  const hasChanges = total > 0 && selectedIndex !== null;
  const atFirst = !hasChanges || selectedIndex === 0;
  const targets = matchList
    ? {
        first: matchList[0],
        prev: adjacentMatch(matchList, selectedIndex, -1),
        next: adjacentMatch(matchList, selectedIndex, 1),
        last: matchList[matchList.length - 1],
      }
    : undefined;
  const nav: Record<NavAction, { disabled: boolean; run: () => void }> = {
    first: {
      disabled: targets
        ? targets.first === undefined || targets.first === selectedIndex
        : atFirst,
      run: () => (targets ? select(targets.first) : first()),
    },
    prev: {
      disabled: targets ? targets.prev === undefined : atFirst,
      run: () => (targets ? select(targets.prev) : stepBack()),
    },
    next: {
      disabled: targets ? targets.next === undefined : !hasChanges || isLive,
      run: () => (targets ? select(targets.next) : stepForward()),
    },
    last: {
      disabled: targets
        ? targets.last === undefined || targets.last === selectedIndex
        : !hasChanges || isLive,
      run: () => (targets ? select(targets.last) : goLive()),
    },
  };
  const runNav = (action: NavAction) => {
    if (!nav[action].disabled) nav[action].run();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!historyOpen || e.defaultPrevented) return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const action = paneKeyAction(e.key, e.target as Element);
    if (!action) return;
    e.preventDefault();
    runNav(action);
  };

  const toggleDocument = () => {
    if (showDocument && !showPresence) return;
    setShowDocument((v) => !v);
  };
  const togglePresence = () => {
    if (showPresence && !showDocument) return;
    setHidePresenceEvents((v) => !v);
  };

  const navButton = (action: NavAction, Icon: typeof FirstIcon) => {
    const label = navTitle(action, !!targets);
    return (
      <button
        type="button"
        className="icon-btn"
        aria-label={label}
        title={label}
        aria-disabled={nav[action].disabled || undefined}
        onClick={() => runNav(action)}
      >
        <Icon />
      </button>
    );
  };

  return (
    <div
      className={`devtools-history${historyOpen ? ' is-open' : ''}`}
      style={style}
      onKeyDown={onKeyDown}
    >
      <div className="toolbar history-toolbar">
        <button
          type="button"
          className="history-disclosure"
          aria-expanded={historyOpen}
          aria-controls={BodyId}
          onClick={() => setHistoryOpen(!historyOpen)}
        >
          {historyOpen ? (
            <ChevronDownIcon aria-hidden="true" />
          ) : (
            <ChevronRightIcon aria-hidden="true" />
          )}
          <span className="toolbar-title">History</span>
        </button>
        {historyOpen && (
          <span className="history-nav" role="group" aria-label="Navigate">
            {navButton('first', FirstIcon)}
            {navButton('prev', PrevIcon)}
            {navButton('next', NextIcon)}
            {navButton('last', LastIcon)}
          </span>
        )}
        {hasChanges && !isLive ? (
          <span className="history-position">
            <span className="history-position-text">
              Viewing change {selectedIndex + 1} of {total}
            </span>
            <button type="button" className="text-btn" onClick={goLive}>
              {isImported ? 'Back to latest' : 'Back to live'}
            </button>
          </span>
        ) : (
          <>
            <span className="history-count muted">
              {plural(total, 'change')}
            </span>
            {hasChanges && (
              <span className="pill pill--accent">
                {isImported ? 'Latest' : 'Live'}
              </span>
            )}
          </>
        )}
        <span className="toolbar-spacer" />
        {failure && (
          <span className="history-failure" role="status">
            <span className="badge badge--error" title={failure.message}>
              Can&apos;t replay change {failure.index + 1}
            </span>
            <button
              type="button"
              className="text-btn"
              title={`Select change ${failure.index + 1} to see why it failed: ${failure.message}`}
              onClick={() => {
                setHistoryOpen(true);
                select(failure.index);
              }}
            >
              Show change
            </button>
          </span>
        )}
      </div>
      <div id={BodyId} className="history-body" hidden={!historyOpen}>
        {historyOpen && (
          <>
            <div className="history-filter">
              <button
                type="button"
                className="history-chip"
                aria-pressed={showDocument}
                aria-disabled={(showDocument && !showPresence) || undefined}
                title={
                  showDocument && !showPresence
                    ? 'Keep at least one type shown'
                    : 'Document changes'
                }
                onClick={toggleDocument}
              >
                Document
              </button>
              <button
                type="button"
                className="history-chip"
                aria-pressed={showPresence}
                aria-disabled={(showPresence && !showDocument) || undefined}
                title={
                  showPresence && !showDocument
                    ? 'Keep at least one type shown'
                    : 'Presence changes'
                }
                onClick={togglePresence}
              >
                Presence
              </button>
              <input
                type="search"
                className="history-search"
                placeholder="Filter by path, actor or message"
                aria-label="Filter by path, actor or message"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && query) {
                    e.preventDefault();
                    setQuery('');
                  }
                }}
              />
              <span className="history-match-count muted" aria-live="polite">
                {matchList
                  ? matchList.length === 0
                    ? 'No matches'
                    : `${matchList.length} ${
                        matchList.length === 1 ? 'match' : 'matches'
                      }`
                  : ''}
              </span>
            </div>
            <TimelineStrip
              events={events}
              selectedIndex={selectedIndex}
              matches={matchSet}
              syncStates={syncStates}
              onSelect={select}
            />
            <div
              className="history-detail"
              tabIndex={0}
              aria-label="Selected change"
            >
              <ChangeDetail
                info={selectedChangeInfo}
                syncState={selectedSyncState}
                checkpoint={checkpoint}
                sdkVersion={sdkVersion}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
