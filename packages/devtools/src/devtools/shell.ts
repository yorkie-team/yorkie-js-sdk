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

import type { Health } from './notifications';

/**
 * `StackBreakpoint` is the panel width, in pixels, below which Document and
 * Presence stack instead of sitting side by side.
 *
 * NOTE(hackerwins): DevTools docked to the side of the window is usually
 * 350-600px wide. Two panes side by side at that width leave each one too
 * narrow for a key and its value, so they stack there.
 */
export const StackBreakpoint = 640;

/**
 * `SplitAxis` is the direction the Document and Presence split runs along:
 * `x` puts them side by side, `y` stacks them.
 */
export type SplitAxis = 'x' | 'y';

/**
 * `splitAxisForWidth` picks the split direction for a panel width. A width of
 * zero means the panel is not measured yet, which keeps the wide layout.
 */
export function splitAxisForWidth(width: number): SplitAxis {
  return width > 0 && width < StackBreakpoint ? 'y' : 'x';
}

/**
 * `SplitMin`, `SplitMax` and `SplitDefault` bound the share of the data area,
 * in percent, that the Document pane takes.
 */
export const SplitMin = 20;
export const SplitMax = 80;
export const SplitDefault = 55;

/**
 * `clampSplit` keeps a Document share within `SplitMin` and `SplitMax`.
 */
export function clampSplit(ratio: number): number {
  if (!Number.isFinite(ratio)) return SplitDefault;
  return Math.min(SplitMax, Math.max(SplitMin, ratio));
}

/**
 * `splitFromPointer` turns a pointer offset inside the data area into the
 * Document share, in percent.
 */
export function splitFromPointer(offset: number, size: number): number {
  if (size <= 0) return SplitDefault;
  return clampSplit((offset / size) * 100);
}

/**
 * `stepSplit` answers a key pressed on the split separator with the next
 * Document share, or `undefined` for a key the separator does not handle.
 * Arrows along the axis move by 2%, or 10% with Shift; Home and End jump to
 * the bounds; Enter restores the default.
 */
export function stepSplit(
  ratio: number,
  key: string,
  shiftKey: boolean,
  axis: SplitAxis,
): number | undefined {
  const step = shiftKey ? 10 : 2;
  const back = axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
  const forward = axis === 'x' ? 'ArrowRight' : 'ArrowDown';
  switch (key) {
    case back:
      return clampSplit(ratio - step);
    case forward:
      return clampSplit(ratio + step);
    case 'Home':
      return SplitMin;
    case 'End':
      return SplitMax;
    case 'Enter':
      return SplitDefault;
    default:
      return undefined;
  }
}

/**
 * `HistoryCollapsedHeight` is the History pane with only its toolbar showing.
 */
export const HistoryCollapsedHeight = 28;

/**
 * `HistoryMinOpenHeight` is the smallest open History pane: the toolbar and
 * a few rows of changes.
 */
export const HistoryMinOpenHeight = 96;

/**
 * `DataMinHeight` is what the panes below History keep when History is
 * dragged down: the data panes' toolbar and a few rows, plus the
 * Notifications toolbar.
 */
export const DataMinHeight = 160;

/**
 * `historyMaxHeight` is the tallest History pane for the height below the
 * status bar.
 */
export function historyMaxHeight(bodyHeight: number): number {
  return Math.max(HistoryMinOpenHeight, Math.round(bodyHeight - DataMinHeight));
}

/**
 * `historyOpenHeight` is the History pane height on opening: the height the
 * user dragged it to last, or 45% of the height below the status bar.
 */
export function historyOpenHeight(
  bodyHeight: number,
  dragged?: number,
): number {
  const max = historyMaxHeight(bodyHeight);
  const wanted = dragged ?? Math.round(bodyHeight * 0.45);
  return Math.min(max, Math.max(HistoryMinOpenHeight, wanted));
}

/**
 * `historyPaneHeight` is the height the History pane renders at: the
 * resize position kept within its bounds while open, or the toolbar alone.
 * The separator reports the same value, so it never exceeds its maximum.
 */
export function historyPaneHeight(
  open: boolean,
  position: number,
  bodyHeight: number,
): number {
  if (!open) return HistoryCollapsedHeight;
  return Math.min(
    historyMaxHeight(bodyHeight),
    Math.max(HistoryMinOpenHeight, position),
  );
}

/**
 * `AppliedHeight` is the height the shell set itself on opening History, and
 * whether the user has moved the resize position since.
 */
export type AppliedHeight = { height: number; moved: boolean };

/**
 * `savedHistoryHeight` decides the height to reopen History at after the
 * resize position moved to `position`, and tracks whether the user moved it.
 * `applied` is `undefined` before the shell has opened History at a measured
 * height. A click on the separator without a drag, or a panel still being
 * measured, keeps the saved height; once the user has moved the position,
 * every position is saved, the opening height included.
 */
export function savedHistoryHeight(
  saved: number | undefined,
  position: number,
  applied: AppliedHeight | undefined,
): { saved: number | undefined; applied: AppliedHeight | undefined } {
  if (!applied) return { saved, applied };
  const moved = applied.moved || position !== applied.height;
  if (!moved) return { saved, applied };
  return {
    saved: position,
    applied: applied.moved ? applied : { ...applied, moved },
  };
}

/**
 * `StatusTone` colors the connection dot.
 */
export type StatusTone = 'ok' | 'warn' | 'error' | 'unknown';

/**
 * `connectionStatus` words the connection and sync state for the status bar,
 * e.g. "Connected · Synced".
 */
export function connectionStatus(health: Health): {
  text: string;
  tone: StatusTone;
} {
  const { connection, sync } = health;
  if (connection === 'unknown' && sync === 'unknown') {
    return { text: 'No connection events yet', tone: 'unknown' };
  }
  const parts: Array<string> = [];
  if (connection === 'connected') parts.push('Connected');
  if (connection === 'disconnected') parts.push('Disconnected');
  if (sync === 'synced') parts.push('Synced');
  if (sync === 'syncing') parts.push('Syncing');
  if (sync === 'failed') parts.push('Sync failed');

  let tone: StatusTone = 'ok';
  if (connection === 'disconnected') tone = 'error';
  else if (sync === 'syncing' || sync === 'failed' || connection === 'unknown')
    tone = 'warn';
  return { text: parts.join(' · '), tone };
}

/**
 * `plural` writes a count with its noun, e.g. "1 change" or "214 changes".
 */
export function plural(count: number, noun: string): string {
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

/**
 * `pendingStatus` words how many local changes the server has not
 * acknowledged, like "3 pending", or returns `undefined` when none are.
 */
export function pendingStatus(count: number): string | undefined {
  return count > 0 ? `${count} pending` : undefined;
}

/**
 * `problemsStatus` words the error and warning count, or returns `undefined`
 * when there is nothing to report. Errors outrank warnings for the color.
 */
export function problemsStatus(
  health: Pick<Health, 'errors' | 'warnings'>,
): { text: string; severity: 'error' | 'warn' } | undefined {
  const count = health.errors + health.warnings;
  if (count === 0) return undefined;
  return {
    text: plural(count, 'problem'),
    severity: health.errors > 0 ? 'error' : 'warn',
  };
}

/**
 * `pastBannerText` tells the user the panes show a past change, or returns
 * `undefined` while they show the live document.
 */
export function pastBannerText(
  selectedIndex: number | undefined,
  total: number,
  isLive: boolean,
): string | undefined {
  if (isLive || selectedIndex === undefined || total === 0) return undefined;
  return (
    `Viewing the document as of change ${selectedIndex + 1} of ${total}. ` +
    'Panes below show that moment, not now.'
  );
}
