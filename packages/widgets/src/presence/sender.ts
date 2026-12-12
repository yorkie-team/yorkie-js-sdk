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

import type { PresenceState } from './model';

export type CursorPoint = { x: number; y: number };

/**
 * `CursorUpdate` is what to put in presence now: a cursor position in ink
 * units (0..10000 of the area), or null to hide the cursor.
 */
export type CursorUpdate = Pick<PresenceState, 'cursor'>;

export type SenderOptions = {
  // Presence is sent at most this often (ms); peers glide in between. The
  // example sends every 40 ms (App.jsx:81); a widget on someone else's
  // page halves that.
  interval?: number;
  // Moves shorter than this (ink units) are held back while the pointer
  // keeps moving: App.jsx:74-75 `moveThreshold` 0.002 of the viewport.
  threshold?: number;
  // Once the pointer has rested this long (ms), its exact position is
  // sent, so peers see the cursor stop where it stopped (App.jsx:76-78).
  restDelay?: number;
  // A pointer that has not moved for this long (ms) hides the cursor.
  idleDelay?: number;
};

type Pending = CursorPoint & { at: number };

/**
 * `CursorSender` decides when the local cursor goes into presence. Pointer
 * events report every move with `move`; the caller's animation frame asks
 * `tick` what, if anything, to send. Ported from the send loop in
 * examples/simultaneous-cursors/src/App.jsx:302-324.
 */
export class CursorSender {
  private readonly interval: number;
  private readonly threshold: number;
  private readonly restDelay: number;
  private readonly idleDelay: number;

  private pending: Pending | undefined;
  // The position peers see now, or undefined while the cursor is hidden.
  private sent: CursorPoint | undefined;
  private sentAt = -Infinity;
  private movedAt = -Infinity;
  private left = false;

  constructor({
    interval = 80,
    threshold = 20,
    restDelay = 100,
    idleDelay = 5000,
  }: SenderOptions = {}) {
    this.interval = interval;
    this.threshold = threshold;
    this.restDelay = restDelay;
    this.idleDelay = idleDelay;
  }

  /**
   * `move` records the pointer at (`x`, `y`) in ink units.
   */
  public move(x: number, y: number, now: number): void {
    this.pending = { x, y, at: now };
    this.movedAt = now;
    this.left = false;
  }

  /**
   * `leave` hides the cursor: the pointer left the area, the tab was
   * hidden or Quiet was turned on. Null is sent once, on a later tick.
   */
  public leave(): void {
    this.pending = undefined;
    this.left = true;
  }

  /**
   * `hide` records that the caller already sent null itself, as it must
   * when the tab is hidden and frames stop. The next move is then sent at
   * once, like any cursor coming back, even to the same spot.
   */
  public hide(): void {
    this.leave();
    this.sent = undefined;
  }

  /**
   * `tick` returns the update to send at `now`, or undefined for none.
   */
  public tick(now: number): CursorUpdate | undefined {
    if (now - this.sentAt < this.interval) return undefined;

    const pending = this.pending;
    if (pending) {
      // A cursor coming back from hidden is sent at once, wherever it is.
      if (!this.sent) return this.send({ x: pending.x, y: pending.y }, now);

      const moved = Math.hypot(
        pending.x - this.sent.x,
        pending.y - this.sent.y,
      );
      // A small move is held back, not dropped: it is sent once more moves
      // add up past the threshold, or once the pointer rests (App.jsx:308-322).
      const rested = now - pending.at >= this.restDelay;
      if (moved >= this.threshold || (rested && moved > 0)) {
        return this.send({ x: pending.x, y: pending.y }, now);
      }
      if (rested) this.pending = undefined;
    }

    const idle = now - this.movedAt >= this.idleDelay;
    if (this.sent && (this.left || idle)) return this.send(undefined, now);
    return undefined;
  }

  private send(cursor: CursorPoint | undefined, now: number): CursorUpdate {
    this.sent = cursor;
    this.sentAt = now;
    this.pending = undefined;
    return { cursor: cursor ?? null };
  }
}
