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

/**
 * Layout of the History timeline strip. Each change gets a fixed-width slot,
 * so which changes are on screen follows from the scroll position alone.
 */
export const MarkWidth = 24;
/** The gap before the first slot and after the last. */
export const StripPadding = 4;

/**
 * `visibleRange` returns the slots `[start, end)` to render for a viewport
 * scrolled to `scrollLeft` and `width` wide, with `overscan` extra slots on
 * each side so a scroll step does not show a gap before React catches up.
 */
export function visibleRange(
  scrollLeft: number,
  width: number,
  count: number,
  overscan = 8,
  itemWidth = MarkWidth,
  padding = StripPadding,
): { start: number; end: number } {
  if (count <= 0 || itemWidth <= 0) return { start: 0, end: 0 };
  const left = Math.max(0, scrollLeft - padding);
  const first = Math.floor(left / itemWidth);
  const last = Math.ceil((left + Math.max(0, width)) / itemWidth);
  return {
    start: Math.max(0, Math.min(count, first - overscan)),
    end: Math.max(0, Math.min(count, last + overscan)),
  };
}

/**
 * `contentWidth` returns the scrollable width of a strip of `count` slots.
 */
export function contentWidth(
  count: number,
  itemWidth = MarkWidth,
  padding = StripPadding,
): number {
  return Math.max(0, count) * itemWidth + padding * 2;
}

/**
 * `revealScrollLeft` returns the scroll position that shows slot `index`
 * centered, or `undefined` when it is already fully on screen.
 */
export function revealScrollLeft(
  index: number,
  scrollLeft: number,
  width: number,
  itemWidth = MarkWidth,
  padding = StripPadding,
): number | undefined {
  const left = padding + index * itemWidth;
  const right = left + itemWidth;
  if (left >= scrollLeft && right <= scrollLeft + width) return undefined;
  return Math.max(0, left + itemWidth / 2 - width / 2);
}

/**
 * `sliderKeyTarget` returns the slot a key moves the strip's slider to from
 * `index` among `total`, or `undefined` for keys it does not handle. Page
 * keys move by `page` slots.
 */
export function sliderKeyTarget(
  key: string,
  // eslint-disable-next-line @typescript-eslint/no-restricted-types
  index: number | null,
  total: number,
  page = 10,
): number | undefined {
  if (total <= 0) return undefined;
  const at = index ?? total - 1;
  const clamp = (i: number) => Math.max(0, Math.min(total - 1, i));
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowDown':
      return clamp(at - 1);
    case 'ArrowRight':
    case 'ArrowUp':
      return clamp(at + 1);
    case 'PageDown':
      return clamp(at - page);
    case 'PageUp':
      return clamp(at + page);
    case 'Home':
      return 0;
    case 'End':
      return total - 1;
    default:
      return undefined;
  }
}

/**
 * `NavAction` is a History navigation button and the pane key that runs it.
 */
export type NavAction = 'first' | 'prev' | 'next' | 'last';

const NavKeys: Record<string, NavAction> = {
  ArrowLeft: 'prev',
  ArrowRight: 'next',
  Home: 'first',
  End: 'last',
};

/**
 * `NavTitles` names each navigation button. Without a filter the buttons
 * step through every change, as the pane keys and the slider do. With one
 * they step between matches, which the slider does not, so the key is left
 * out of the title rather than promise a key that steps differently on the
 * strip.
 */
const NavTitles: Record<NavAction, [string, string]> = {
  first: ['First change (Home)', 'First match'],
  prev: ['Previous change (←)', 'Previous match'],
  next: ['Next change (→)', 'Next match'],
  last: ['Latest change (End)', 'Last match'],
};

/**
 * `navTitle` returns the label of a navigation button, by whether a filter
 * is set.
 */
export function navTitle(action: NavAction, filtering: boolean): string {
  return NavTitles[action][filtering ? 1 : 0];
}

/**
 * `paneKeyAction` returns the navigation a key pressed on `target` runs in
 * the History pane, or `undefined` when the pane leaves the key alone.
 *
 * NOTE(hackerwins): Text fields and the strip's slider handle these keys
 * themselves, and the selected change is a scroll region where Home, End and
 * the arrows scroll it (the operations table and the raw JSON are wider than
 * the pane). The pane takes them everywhere else inside it.
 */
export function paneKeyAction(
  key: string,
  target: Element,
): NavAction | undefined {
  const action = NavKeys[key];
  if (!action) return undefined;
  if (
    target.closest(
      'input, textarea, select, [contenteditable="true"], [role="slider"], ' +
        '.history-detail',
    )
  ) {
    return undefined;
  }
  return action;
}
