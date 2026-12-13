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
import {
  SplitDefault,
  SplitMax,
  SplitMin,
  StackBreakpoint,
  clampSplit,
  connectionStatus,
  HistoryCollapsedHeight,
  HistoryMinOpenHeight,
  historyMaxHeight,
  historyOpenHeight,
  historyPaneHeight,
  savedHistoryHeight,
  type AppliedHeight,
  pastBannerText,
  plural,
  problemsStatus,
  splitAxisForWidth,
  splitFromPointer,
  stepSplit,
  pendingStatus,
} from '../src/devtools/shell';

describe('splitAxisForWidth', () => {
  it('stacks the data panes below the breakpoint', () => {
    expect(splitAxisForWidth(420)).toBe('y');
    expect(splitAxisForWidth(StackBreakpoint - 1)).toBe('y');
    expect(splitAxisForWidth(StackBreakpoint)).toBe('x');
    expect(splitAxisForWidth(1280)).toBe('x');
  });

  it('keeps the wide layout before the panel is measured', () => {
    expect(splitAxisForWidth(0)).toBe('x');
  });
});

describe('split ratio', () => {
  it('clamps the Document share to its bounds', () => {
    expect(clampSplit(5)).toBe(SplitMin);
    expect(clampSplit(95)).toBe(SplitMax);
    expect(clampSplit(Number.NaN)).toBe(SplitDefault);
    expect(splitFromPointer(640, 1280)).toBe(50);
    expect(splitFromPointer(10, 0)).toBe(SplitDefault);
  });

  it('moves along the axis with arrow keys and ignores the other axis', () => {
    expect(stepSplit(50, 'ArrowRight', false, 'x')).toBe(52);
    expect(stepSplit(50, 'ArrowLeft', true, 'x')).toBe(40);
    expect(stepSplit(50, 'ArrowDown', false, 'x')).toBeUndefined();
    expect(stepSplit(50, 'ArrowDown', false, 'y')).toBe(52);
    expect(stepSplit(79, 'ArrowRight', true, 'x')).toBe(SplitMax);
    expect(stepSplit(50, 'Home', false, 'x')).toBe(SplitMin);
    expect(stepSplit(50, 'End', false, 'y')).toBe(SplitMax);
    expect(stepSplit(30, 'Enter', false, 'x')).toBe(SplitDefault);
    expect(stepSplit(50, 'a', false, 'x')).toBeUndefined();
  });
});

describe('History height', () => {
  it('opens at 45% of the panel, within its bounds', () => {
    expect(historyOpenHeight(800)).toBe(360);
    // A short panel keeps room for the data panes below.
    expect(historyOpenHeight(296)).toBe(133);
    expect(historyOpenHeight(200)).toBe(96);
    expect(historyMaxHeight(800)).toBe(640);
  });

  it('reopens at the height the user dragged it to', () => {
    expect(historyOpenHeight(800, 500)).toBe(500);
    expect(historyOpenHeight(800, 2000)).toBe(historyMaxHeight(800));
  });

  it('saves only a position the user moved to', () => {
    const at = (height: number, moved = false) => ({ height, moved });
    const saved = (s: number | undefined, p: number, a?: AppliedHeight) =>
      savedHistoryHeight(s, p, a).saved;
    // Opened at 360: a click on the separator leaves the position there.
    expect(saved(undefined, 360, at(360))).toBeUndefined();
    expect(saved(500, 500, at(500))).toBe(500);
    // A drag or an arrow key moves it.
    expect(saved(undefined, 420, at(360))).toBe(420);
    expect(saved(500, 300, at(500))).toBe(300);
    // Before History opens at a measured height, nothing is saved; this is
    // the 96px a remounted panel starts at with a body height of 0.
    expect(saved(500, 96, undefined)).toBe(500);
  });

  it('saves the opening height once the user moved back to it', () => {
    // History opens at 360; the user drags to 420, then back to 360.
    let applied: AppliedHeight | undefined = { height: 360, moved: false };
    let saved: number | undefined;
    for (const position of [360, 420, 360]) {
      ({ saved, applied } = savedHistoryHeight(saved, position, applied));
    }
    expect(saved).toBe(360);
    expect(applied).toEqual({ height: 360, moved: true });
  });

  it('reopens after a remount at 45% once the body is measured', () => {
    // The panel remounts with History open and body height 0, then measures.
    expect(historyOpenHeight(0)).toBe(HistoryMinOpenHeight);
    expect(historyOpenHeight(800, undefined)).toBe(360);
    expect(historyOpenHeight(800, 500)).toBe(500);
  });

  it('renders and reports the clamped height', () => {
    expect(historyPaneHeight(false, 500, 800)).toBe(HistoryCollapsedHeight);
    expect(historyPaneHeight(true, 500, 800)).toBe(500);
    // The panel shrank below a dragged height: the pane and its separator
    // both use the maximum, never the stale position.
    expect(historyPaneHeight(true, 500, 400)).toBe(historyMaxHeight(400));
    expect(historyPaneHeight(true, 10, 800)).toBe(HistoryMinOpenHeight);
  });
});

describe('status bar text', () => {
  const health = { errors: 0, warnings: 0 };

  it('words the connection and sync state', () => {
    expect(
      connectionStatus({ ...health, connection: 'connected', sync: 'synced' }),
    ).toEqual({ text: 'Connected · Synced', tone: 'ok' });
    expect(
      connectionStatus({ ...health, connection: 'connected', sync: 'syncing' }),
    ).toEqual({ text: 'Connected · Syncing', tone: 'warn' });
    expect(
      connectionStatus({
        ...health,
        connection: 'disconnected',
        sync: 'unknown',
      }),
    ).toEqual({ text: 'Disconnected', tone: 'error' });
    expect(
      connectionStatus({ ...health, connection: 'connected', sync: 'failed' }),
    ).toEqual({ text: 'Connected · Sync failed', tone: 'warn' });
    expect(
      connectionStatus({
        ...health,
        connection: 'disconnected',
        sync: 'failed',
      }),
    ).toEqual({ text: 'Disconnected · Sync failed', tone: 'error' });
    expect(
      connectionStatus({ ...health, connection: 'unknown', sync: 'unknown' }),
    ).toEqual({ text: 'No connection events yet', tone: 'unknown' });
  });

  it('counts problems and colors them by the worst one', () => {
    expect(problemsStatus({ errors: 0, warnings: 0 })).toBeUndefined();
    expect(problemsStatus({ errors: 0, warnings: 1 })).toEqual({
      text: '1 problem',
      severity: 'warn',
    });
    expect(problemsStatus({ errors: 1, warnings: 1 })).toEqual({
      text: '2 problems',
      severity: 'error',
    });
    expect(plural(214, 'change')).toBe('214 changes');
    expect(plural(1, 'peer')).toBe('1 peer');
  });

  it('names the past change only while the panes are not live', () => {
    expect(pastBannerText(11, 214, false)).toBe(
      'Viewing the document as of change 12 of 214. ' +
        'Panes below show that moment, not now.',
    );
    expect(pastBannerText(213, 214, true)).toBeUndefined();
    expect(pastBannerText(undefined, 214, false)).toBeUndefined();
  });
});

describe('pendingStatus', () => {
  it('counts the pending changes and stays quiet without any', () => {
    expect(pendingStatus(3)).toBe('3 pending');
    expect(pendingStatus(1)).toBe('1 pending');
    expect(pendingStatus(0)).toBeUndefined();
  });
});
