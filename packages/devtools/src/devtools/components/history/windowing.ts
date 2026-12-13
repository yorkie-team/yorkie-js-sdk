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
