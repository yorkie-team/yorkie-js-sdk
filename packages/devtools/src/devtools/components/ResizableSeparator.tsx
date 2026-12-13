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

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  HTMLAttributes,
  KeyboardEvent,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from 'react';
import classNames from 'classnames';
import {
  SplitDefault,
  SplitMax,
  SplitMin,
  clampSplit,
  splitFromPointer,
  stepSplit,
  type SplitAxis,
} from '../shell';

type SeparatorProps = Omit<HTMLAttributes<HTMLElement>, 'dir'> & {
  /** Element id and test id. Each separator needs its own. */
  id: string;
  /** `horizontal` draws a horizontal line that resizes vertically. */
  dir?: 'horizontal' | 'vertical';
  /** What dragging the separator does, e.g. "Resize History pane". */
  label: string;
  isDragging?: boolean;
};

/**
 * `finite` drops an ARIA range value that is not a finite number.
 *
 * NOTE(hackerwins): react-resizable-layout reports `Infinity` as the maximum
 * when it is given none, and screen readers announce that literally.
 */
const finite = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.round(value)
    : undefined;

/**
 * `Separator` renders a focusable 1px line with a wider hit area that resizes
 * the panes on either side by drag or arrow keys.
 */
export function Separator({
  id,
  dir = 'vertical',
  label,
  isDragging,
  'aria-valuenow': valueNow,
  'aria-valuemin': valueMin,
  'aria-valuemax': valueMax,
  ...props
}: SeparatorProps) {
  return (
    <div
      {...props}
      id={id}
      data-testid={id}
      tabIndex={0}
      role="separator"
      aria-label={label}
      title={label}
      aria-orientation={dir}
      aria-valuenow={finite(valueNow)}
      aria-valuemin={finite(valueMin)}
      aria-valuemax={finite(valueMax)}
      className={classNames(
        'separator',
        dir === 'horizontal' && 'separator-horizontal',
        isDragging && 'separator-dragging',
      )}
    />
  );
}

/**
 * `useSplitRatio` holds the share of a container, in percent, that the first
 * of two panes takes, and returns the props for the separator between them.
 *
 * NOTE(hackerwins): react-resizable-layout tracks pixels, which go stale when
 * the panel is resized or docked elsewhere. A percentage keeps the split
 * proportional to whatever size DevTools gives the panel.
 */
export function useSplitRatio(
  axis: SplitAxis,
  containerRef: RefObject<HTMLElement>,
) {
  const [ratio, setRatio] = useState(SplitDefault);
  const [isDragging, setIsDragging] = useState(false);
  // NOTE(hackerwins): The drag reads the axis through a ref, so a panel that
  // stacks mid-drag moves the split along the new axis, not the one the drag
  // started with.
  const axisRef = useRef(axis);
  axisRef.current = axis;
  const stopDrag = useRef<(() => void) | undefined>(undefined);

  // NOTE(hackerwins): The separator unmounts mid-drag when Presence is
  // hidden; without this its listeners would outlive it.
  useEffect(() => () => stopDrag.current?.(), []);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const container = containerRef.current;
      if (!container || event.button !== 0) return;
      event.preventDefault();
      stopDrag.current?.();
      const target = event.currentTarget;
      const { pointerId } = event;
      // NOTE(hackerwins): Capture keeps the moves coming when the pointer
      // leaves the panel; a cancelled or lost pointer ends the drag instead of
      // leaving it stuck.
      try {
        target.setPointerCapture?.(pointerId);
      } catch {
        // The pointer may already be gone; the listeners below still work.
      }
      setIsDragging(true);

      const onMove = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        if (e.buttons === 0) {
          stop();
          return;
        }
        const rect = container.getBoundingClientRect();
        setRatio(
          axisRef.current === 'x'
            ? splitFromPointer(e.clientX - rect.left, rect.width)
            : splitFromPointer(e.clientY - rect.top, rect.height),
        );
      };
      const onEnd = (e: PointerEvent) => {
        if (e.pointerId === pointerId) stop();
      };
      const stop = () => {
        stopDrag.current = undefined;
        setIsDragging(false);
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onEnd);
        document.removeEventListener('pointercancel', onEnd);
        target.removeEventListener('lostpointercapture', onEnd);
        try {
          if (target.hasPointerCapture?.(pointerId)) {
            target.releasePointerCapture(pointerId);
          }
        } catch {
          // Already released.
        }
      };
      stopDrag.current = stop;
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onEnd);
      document.addEventListener('pointercancel', onEnd);
      target.addEventListener('lostpointercapture', onEnd);
    },
    [containerRef],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      const next = stepSplit(ratio, event.key, event.shiftKey, axis);
      if (next === undefined) return;
      event.preventDefault();
      setRatio(next);
    },
    [axis, ratio],
  );

  return {
    ratio: clampSplit(ratio),
    isDragging,
    separatorProps: {
      'aria-valuenow': ratio,
      'aria-valuemin': SplitMin,
      'aria-valuemax': SplitMax,
      onPointerDown,
      onKeyDown,
      onDoubleClick: () => setRatio(SplitDefault),
    },
  };
}
