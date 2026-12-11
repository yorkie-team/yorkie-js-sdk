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
import { el } from './dom';

/**
 * `renderFlaps` shows `faces` on the split-flap tiles in `flaps`, one tile
 * per face. Tiles are added or dropped on the left, so the ones digit keeps
 * its tile, and a tile flips only when it changes from one figure to
 * another: the first figures and the unknown dash land without motion.
 */
export function renderFlaps(flaps: Element, faces: Array<string>): void {
  while (flaps.children.length > faces.length) flaps.lastElementChild!.remove();
  while (flaps.children.length < faces.length) {
    const flap = el('span', 'flap');
    flap.append(el('span'));
    flaps.prepend(flap);
  }
  faces.forEach((face, i) => {
    const flap = flaps.children[i] as HTMLElement;
    const digit = flap.firstElementChild as HTMLElement;
    if (digit.textContent === face) return;
    const animate = digit.textContent !== '' && digit.textContent !== '–';
    digit.textContent = face;
    if (!animate) return;
    flap.classList.remove('flip');
    void flap.offsetWidth; // Restart the flip when digits change quickly.
    flap.classList.add('flip');
  });
}

/**
 * `unfoldBoard` plays the board's one authored motion: the quiet strip's
 * hairline opens into the full board, from `from` pixels tall to its
 * height now. It does nothing for a board off the page or a reader who
 * prefers reduced motion.
 */
export function unfoldBoard(board: HTMLElement, from: number): void {
  if (
    !board.isConnected ||
    typeof board.animate !== 'function' ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  ) {
    return;
  }
  board.animate(
    [
      {
        height: `${from}px`,
        clipPath: 'inset(calc(50% - 0.5px) 0 round 4px)',
      },
      { height: `${board.offsetHeight}px`, clipPath: 'inset(0 round 4px)' },
    ],
    { duration: 460, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
  );
}
