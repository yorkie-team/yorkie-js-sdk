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
import { CursorSender } from '../../src/presence/sender';

describe('CursorSender', () => {
  it('sends the first position at once', () => {
    const s = new CursorSender();
    expect(s.tick(0)).toBeUndefined();
    s.move(100, 200, 0);
    expect(s.tick(0)).toEqual({ cursor: { x: 100, y: 200 } });
    expect(s.tick(1)).toBeUndefined();
  });

  it('sends at most once per interval', () => {
    const s = new CursorSender();
    s.move(0, 0, 0);
    expect(s.tick(0)).toBeDefined();
    s.move(500, 0, 10);
    expect(s.tick(10)).toBeUndefined();
    s.move(1000, 0, 79);
    expect(s.tick(79)).toBeUndefined();
    // The newest position goes out, not the first one held.
    expect(s.tick(80)).toEqual({ cursor: { x: 1000, y: 0 } });
  });

  it('holds small moves back until they add up', () => {
    const s = new CursorSender();
    s.move(0, 0, 0);
    s.tick(0);
    s.move(10, 0, 80);
    expect(s.tick(80)).toBeUndefined();
    s.move(19, 0, 160);
    expect(s.tick(160)).toBeUndefined();
    s.move(20, 0, 170);
    expect(s.tick(170)).toEqual({ cursor: { x: 20, y: 0 } });
  });

  it('flushes the exact position once the pointer rests', () => {
    const s = new CursorSender();
    s.move(0, 0, 0);
    s.tick(0);
    s.move(5, 5, 100);
    expect(s.tick(100)).toBeUndefined();
    expect(s.tick(199)).toBeUndefined();
    expect(s.tick(200)).toEqual({ cursor: { x: 5, y: 5 } });
    // Nothing more while it stays put.
    expect(s.tick(400)).toBeUndefined();
  });

  it('drops a rest at the position already sent', () => {
    const s = new CursorSender();
    s.move(50, 50, 0);
    s.tick(0);
    s.move(50, 50, 100);
    expect(s.tick(300)).toBeUndefined();
    expect(s.tick(400)).toBeUndefined();
  });

  it('sends null once on leave, after the interval', () => {
    const s = new CursorSender();
    s.move(10, 10, 0);
    s.tick(0);
    s.leave();
    expect(s.tick(40)).toBeUndefined();
    expect(s.tick(80)).toEqual({ cursor: null });
    expect(s.tick(200)).toBeUndefined();
    // Coming back shows the cursor at once, under the threshold or not.
    s.move(10, 10, 300);
    expect(s.tick(300)).toEqual({ cursor: { x: 10, y: 10 } });
  });

  it('sends nothing on leave when the cursor was never shown', () => {
    const s = new CursorSender();
    s.leave();
    expect(s.tick(1000)).toBeUndefined();
  });

  it('hides the cursor after 5 s idle', () => {
    const s = new CursorSender();
    s.move(10, 10, 0);
    s.tick(0);
    expect(s.tick(4999)).toBeUndefined();
    expect(s.tick(5000)).toEqual({ cursor: null });
    expect(s.tick(9000)).toBeUndefined();
    s.move(12, 10, 9100);
    expect(s.tick(9100)).toEqual({ cursor: { x: 12, y: 10 } });
  });

  it('takes its timing from the options', () => {
    const s = new CursorSender({ interval: 40, threshold: 2, idleDelay: 1000 });
    s.move(0, 0, 0);
    s.tick(0);
    s.move(3, 0, 40);
    expect(s.tick(40)).toEqual({ cursor: { x: 3, y: 0 } });
    expect(s.tick(1040)).toEqual({ cursor: null });
  });
});
