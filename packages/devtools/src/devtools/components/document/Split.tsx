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

import type { ReactNode } from 'react';
import { useCallback, useRef, useState } from 'react';
import useResizeObserver from 'use-resize-observer';

/** Pane width above which Detail sits beside the tree instead of below. */
export const SideBySideMinWidth = 900;
/** Neither side of the split gets smaller than this. */
export const SplitMinPx = 120;
const KeyStep = 0.05;

/**
 * `clampFraction` keeps the Detail share of `total` pixels between the
 * minimum of each side. With too little room it splits evenly.
 */
export function clampFraction(fraction: number, total: number): number {
  if (total <= SplitMinPx * 2) return 0.5;
  const min = SplitMinPx / total;
  return Math.min(1 - min, Math.max(min, fraction));
}

/**
 * `DetailSplit` puts the tree and, when open, Detail in one resizable split:
 * Detail below the tree, or beside it when the pane is wider than
 * `SideBySideMinWidth`. Detail starts at half the pane.
 */
export function DetailSplit({
  tree,
  detail,
}: {
  tree: ReactNode;
  detail: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { width = 0, height = 0 } = useResizeObserver({ ref });
  const side = width > SideBySideMinWidth;
  const [fraction, setFraction] = useState(0.5);
  const total = side ? width : height;
  const share = clampFraction(fraction, total);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const el = ref.current;
      if (!el) return;
      e.preventDefault();
      const target = e.currentTarget;
      target.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        const rect = el.getBoundingClientRect();
        setFraction(
          side
            ? (rect.right - ev.clientX) / rect.width
            : (rect.bottom - ev.clientY) / rect.height,
        );
      };
      const up = () => {
        target.removeEventListener('pointermove', move);
        target.removeEventListener('pointerup', up);
        target.removeEventListener('pointercancel', up);
      };
      target.addEventListener('pointermove', move);
      target.addEventListener('pointerup', up);
      target.addEventListener('pointercancel', up);
    },
    [side],
  );

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const grow = side ? 'ArrowLeft' : 'ArrowUp';
    const shrink = side ? 'ArrowRight' : 'ArrowDown';
    if (e.key === grow || e.key === shrink) {
      e.preventDefault();
      e.stopPropagation();
      setFraction(
        clampFraction(share + (e.key === grow ? KeyStep : -KeyStep), total),
      );
    }
  };

  return (
    <div
      ref={ref}
      className={`document-split ${side ? 'is-side' : 'is-stacked'}`}
    >
      <div className="document-split-tree">{tree}</div>
      {detail && (
        <>
          <div
            className="document-split-separator"
            role="separator"
            tabIndex={0}
            aria-label="Resize detail"
            aria-orientation={side ? 'vertical' : 'horizontal'}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(share * 100)}
            onPointerDown={onPointerDown}
            onKeyDown={onKeyDown}
          />
          <div
            className="document-split-detail"
            style={{ flexBasis: `${share * 100}%` }}
          >
            {detail}
          </div>
        </>
      )}
    </div>
  );
}
