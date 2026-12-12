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

// Ported from examples/simultaneous-cursors/src/components/Cursor.jsx:14-18.
// A critically damped spring settles in about 0.2 s without overshoot.
// Unlike a CSS transition, which restarts a straight line at every update,
// the spring keeps its velocity, so a peer's cursor turns smoothly.
export const stiffness = 480;
export const damping = 2 * Math.sqrt(stiffness);

// Cursor.jsx:54-55: the step is capped so a backgrounded tab does not
// fling the cursor when its frames resume.
export const maxStep = 1 / 30;

// Cursor.jsx:61-63: closer and slower than this (in pixels and pixels per
// second) the cursor is placed on its target and stops.
export const settleDistance = 0.1;

// A jump longer than this fraction of the area's diagonal is a teleport
// (a peer switched tabs or crossed the page), not a motion worth showing.
export const snapFraction = 0.25;

// The spring's natural frequency: with `damping` = 2√k it is √k.
const omega = Math.sqrt(stiffness);

export type SpringOptions = {
  // Under `prefers-reduced-motion` every target is snapped to.
  reducedMotion?: boolean;
};

export type TargetOptions = {
  // Jump to the target instead of gliding.
  snap?: boolean;
  // The area the coordinates live in, for the long-jump snap.
  area?: { width: number; height: number };
};

/**
 * `SpringPoint` follows a moving target with a critically damped spring.
 * It owns no frames: the caller sets targets as presence arrives and calls
 * `step` on its own animation frames until it returns false.
 *
 * The example integrates with a semi-implicit Euler step. At the capped
 * 1/30 s step its velocity flips between large and near zero every frame
 * (one discrete eigenvalue is about -0.67), so a 30 fps tab moved the
 * cursor in alternating long and still frames. This uses the exact
 * solution of the same spring instead: close to the example at 60 fps,
 * even at any step, and free of overshoot from rest.
 */
export class SpringPoint {
  public x = 0;
  public y = 0;
  private vx = 0;
  private vy = 0;
  private tx = 0;
  private ty = 0;
  private last = 0;
  // Whether the point has a position at all; it does not after `clear`.
  private placed = false;
  public reducedMotion: boolean;

  constructor(options: SpringOptions = {}) {
    this.reducedMotion = !!options.reducedMotion;
  }

  /**
   * `visible` reports whether the point has a position to draw.
   */
  public get visible(): boolean {
    return this.placed;
  }

  /**
   * `setTarget` moves the target to (`x`, `y`). The point jumps there
   * when asked to, when it has no position yet (first sight, or back after
   * `clear`, as in Cursor.jsx:39-43), under reduced motion, or when the
   * jump is longer than `snapFraction` of the area's diagonal.
   */
  public setTarget(
    x: number,
    y: number,
    now: number,
    options: TargetOptions = {},
  ): void {
    const { snap = false, area } = options;
    const far =
      !!area &&
      Math.hypot(x - this.x, y - this.y) >
        snapFraction * Math.hypot(area.width, area.height);
    this.tx = x;
    this.ty = y;
    this.last = now;
    if (snap || !this.placed || this.reducedMotion || far) {
      this.place(x, y);
    }
  }

  /**
   * `clear` forgets the position, for a peer whose cursor became null. The
   * next target is jumped to, so the cursor does not glide in from where
   * it left.
   */
  public clear(): void {
    this.placed = false;
    this.vx = 0;
    this.vy = 0;
  }

  /**
   * `step` advances the spring to `now` and reports whether it is still
   * moving, that is, whether the caller needs another frame.
   */
  public step(now: number): boolean {
    if (!this.placed) return false;
    if (this.vx === 0 && this.vy === 0 && this.atTarget()) return false;

    // Cursor.jsx:55: the elapsed time is capped.
    const dt = Math.min(Math.max(0, (now - this.last) / 1000), maxStep);
    this.last = now;
    // Offset from the target: d(t) = (d0 + (v0 + ω·d0)·t)·e^(-ωt).
    const decay = Math.exp(-omega * dt);
    const dx = this.x - this.tx;
    const dy = this.y - this.ty;
    const bx = this.vx + omega * dx;
    const by = this.vy + omega * dy;
    this.x = this.tx + (dx + bx * dt) * decay;
    this.y = this.ty + (dy + by * dt) * decay;
    this.vx = (this.vx - omega * bx * dt) * decay;
    this.vy = (this.vy - omega * by * dt) * decay;

    // Cursor.jsx:61-64.
    const settled =
      Math.hypot(this.tx - this.x, this.ty - this.y) < settleDistance &&
      Math.hypot(this.vx, this.vy) < settleDistance;
    if (settled) this.place(this.tx, this.ty);
    return !settled;
  }

  private atTarget(): boolean {
    return this.x === this.tx && this.y === this.ty;
  }

  private place(x: number, y: number): void {
    this.x = x;
    this.y = y;
    this.vx = 0;
    this.vy = 0;
    this.placed = true;
  }
}
