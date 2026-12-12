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
import { describe, expect, it } from 'vitest';
import { maxStep, SpringPoint } from '../../src/presence/spring';

const area = { width: 1000, height: 800 };

/**
 * `run` steps `spring` every `frame` ms from `start` until it settles,
 * and returns the positions it passed through.
 */
function run(spring: SpringPoint, start: number, frame: number) {
  const xs: Array<number> = [];
  let now = start;
  let frames = 0;
  while (frames < 1000) {
    now += frame;
    frames++;
    const moving = spring.step(now);
    xs.push(spring.x);
    if (!moving) break;
  }
  return { xs, frames, now };
}

describe('SpringPoint', () => {
  it('jumps to its first target and does not move', () => {
    const s = new SpringPoint();
    expect(s.visible).toBe(false);
    s.setTarget(100, 50, 0, { area });
    expect([s.x, s.y]).toEqual([100, 50]);
    expect(s.visible).toBe(true);
    expect(s.step(16)).toBe(false);
  });

  it('converges on a new target within a second', () => {
    const s = new SpringPoint();
    s.setTarget(0, 0, 0, { area });
    s.setTarget(200, 100, 0, { area });
    expect(s.x).toBe(0);
    const { frames } = run(s, 0, 1000 / 60);
    expect([s.x, s.y]).toEqual([200, 100]);
    expect(frames).toBeGreaterThan(5);
    expect(frames).toBeLessThan(60);
  });

  it('does not overshoot at 60, 30 or 10 fps', () => {
    for (const frame of [1000 / 60, 1000 / 30, 100]) {
      const s = new SpringPoint();
      s.setTarget(0, 0, 0, { area });
      s.setTarget(240, 0, 0, { area });
      const { xs } = run(s, 0, frame);
      expect(Math.max(...xs)).toBeLessThanOrEqual(240 + 1e-6);
      // And it only ever moves forward.
      for (let i = 1; i < xs.length; i++) {
        expect(xs[i]).toBeGreaterThanOrEqual(xs[i - 1] - 1e-9);
      }
    }
  });

  it('moves in even steps at the capped frame rate', () => {
    const s = new SpringPoint();
    s.setTarget(0, 0, 0, { area });
    s.setTarget(240, 0, 0, { area });
    const { xs } = run(s, 0, 1000 / 30);
    const deltas = xs.map((x, i) => x - (i ? xs[i - 1] : 0));
    // The steps grow, then shrink, and never grow again: no frame stands
    // still between two long ones. The last step, the settling snap
    // shorter than `settleDistance`, is left out.
    const peak = deltas.indexOf(Math.max(...deltas));
    expect(deltas.length).toBeGreaterThan(peak + 5);
    for (let i = peak + 1; i < deltas.length - 1; i++) {
      expect(deltas[i]).toBeLessThanOrEqual(deltas[i - 1] + 1e-9);
    }
  });

  it('turns smoothly when the target moves mid-flight', () => {
    const s = new SpringPoint();
    s.setTarget(0, 0, 0, { area });
    s.setTarget(100, 0, 0, { area });
    let now = 0;
    for (let i = 0; i < 5; i++) s.step((now += 16));
    const x = s.x;
    s.setTarget(100, 100, now, { area });
    // The new target does not reset the position.
    expect(s.x).toBe(x);
    run(s, now, 16);
    expect([s.x, s.y]).toEqual([100, 100]);
  });

  it('snaps on a jump longer than a quarter of the diagonal', () => {
    const s = new SpringPoint();
    s.setTarget(0, 0, 0, { area });
    // The diagonal is about 1281; a quarter is about 320.
    s.setTarget(300, 0, 0, { area });
    expect(s.x).toBe(0);
    const t = new SpringPoint();
    t.setTarget(0, 0, 0, { area });
    t.setTarget(330, 0, 0, { area });
    expect(t.x).toBe(330);
    expect(t.step(16)).toBe(false);
  });

  it('snaps when asked to and under reduced motion', () => {
    const s = new SpringPoint();
    s.setTarget(0, 0, 0);
    s.setTarget(10, 10, 0, { snap: true });
    expect([s.x, s.y]).toEqual([10, 10]);

    const r = new SpringPoint({ reducedMotion: true });
    r.setTarget(0, 0, 0, { area });
    r.setTarget(50, 60, 0, { area });
    expect([r.x, r.y]).toEqual([50, 60]);
    expect(r.step(16)).toBe(false);
  });

  it('snaps when the cursor reappears after being cleared', () => {
    const s = new SpringPoint();
    s.setTarget(0, 0, 0, { area });
    s.setTarget(100, 0, 0, { area });
    s.step(16);
    s.clear();
    expect(s.visible).toBe(false);
    expect(s.step(32)).toBe(false);
    s.setTarget(20, 20, 48, { area });
    expect([s.x, s.y]).toEqual([20, 20]);
    expect(s.visible).toBe(true);
  });

  it('caps the step after a long pause', () => {
    const s = new SpringPoint();
    s.setTarget(0, 0, 0, { area });
    s.setTarget(200, 0, 0, { area });
    const capped = new SpringPoint();
    capped.setTarget(0, 0, 0, { area });
    capped.setTarget(200, 0, 0, { area });
    // A backgrounded tab resumes 10 s later: one capped step, not a fling.
    s.step(10_000);
    capped.step(maxStep * 1000);
    expect(s.x).toBeCloseTo(capped.x, 9);
    expect(s.x).toBeLessThan(200);
  });
});
