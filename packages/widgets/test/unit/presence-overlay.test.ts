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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  overlayZIndex,
  PresenceOverlay,
  type OverlayOptions,
  type OverlayUpdate,
} from '../../src/presence/overlay';
import type { PeerEntry } from '../../src/presence/model';

// jsdom has no layout and no animation frames: the clock, the frames and
// every rect are driven by hand.
let now = 0;
let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
let strokes = 0;
let visibility: DocumentVisibilityState = 'visible';
let made: Array<PresenceOverlay> = [];

/**
 * `advance` moves the clock by `ms`, running frames every 16 ms.
 */
function advance(ms: number): void {
  for (let left = ms; left > 0; left -= 16) {
    const step = Math.min(16, left);
    now += step;
    vi.advanceTimersByTime(step);
    const due = [...frames.values()];
    frames.clear();
    for (const cb of due) cb(now);
  }
}

/**
 * `setRect` gives `el` a fixed client rect.
 */
function setRect(
  el: Element,
  { left = 0, top = 0, width = 0, height = 0 },
): void {
  el.getBoundingClientRect = () =>
    ({
      left,
      top,
      width,
      height,
      x: left,
      y: top,
      right: left + width,
      bottom: top + height,
    }) as DOMRect;
}

/**
 * `addArea` appends a `main` of the given size to the body.
 */
function addArea(width = 1000, height = 1000): HTMLElement {
  const main = document.createElement('main');
  setRect(main, { width, height });
  document.body.append(main);
  return main;
}

/**
 * `make` creates an overlay over `main`, recording what it sends.
 */
function make(options: Partial<OverlayOptions> = {}) {
  const sent: Array<OverlayUpdate> = [];
  const onDrawEnd = vi.fn();
  const overlay = new PresenceOverlay({
    area: () => document.querySelector('main') ?? undefined,
    color: '#e11d48',
    quiet: false,
    ink: true,
    send: (update) => sent.push(update),
    onDrawEnd,
    ...options,
  });
  made.push(overlay);
  const shadow = document.querySelector('yorkie-presence-layer')!.shadowRoot!;
  return {
    overlay,
    sent,
    onDrawEnd,
    root: shadow.lastElementChild as HTMLElement,
    capture: shadow.querySelector<HTMLElement>('.capture')!,
    canvas: shadow.querySelector('canvas')!,
  };
}

/**
 * `pointer` dispatches a mouse pointer event of `type` at (`x`, `y`).
 */
function pointer(type: string, x: number, y: number, target: EventTarget) {
  target.dispatchEvent(
    new PointerEvent(type, {
      clientX: x,
      clientY: y,
      button: 0,
      pointerType: 'mouse',
      bubbles: true,
      composed: true,
      cancelable: true,
    }),
  );
}

const move = (x: number, y: number) => pointer('pointermove', x, y, document);
const cursors = (sent: Array<OverlayUpdate>) =>
  sent.filter((u) => 'cursor' in u).map((u) => u.cursor);
const inks = (sent: Array<OverlayUpdate>) =>
  sent.filter((u) => 'ink' in u).map((u) => u.ink);

/**
 * `peer` is one other visitor with no cursor and the given stroke.
 */
function peer(points?: Array<number>): Array<PeerEntry> {
  return [
    {
      clientID: 'b',
      presence: {
        name: 'Blue Heron',
        color: '#2563eb',
        cursor: null,
        ink: points ? { points } : null,
      },
    },
  ];
}

const stroke = [1000, 1000, 2000, 2000, 3000, 1500, 4000, 2500];

describe('PresenceOverlay', () => {
  beforeEach(() => {
    now = 1000;
    frames = new Map();
    strokes = 0;
    visibility = 'visible';
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.set(nextFrame, cb);
      return nextFrame++;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
    const ctx = new Proxy(
      {},
      {
        get: (_, key) => (key === 'stroke' ? () => strokes++ : () => undefined),
        set: () => true,
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => ctx as CanvasRenderingContext2D,
    );
  });

  afterEach(() => {
    for (const overlay of made) overlay.destroy();
    made = [];
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends null when the tab hides, and the first move back at once', () => {
    addArea();
    const { sent } = make();
    move(500, 500);
    // The cursor rests: the loop has stopped when the tab hides, and a
    // hidden tab runs no frames to catch up.
    advance(400);
    expect(cursors(sent)).toEqual([{ x: 5000, y: 5000 }]);
    expect(frames.size).toBe(0);

    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(sent.at(-1)).toEqual({ cursor: null });
    advance(1000);

    // Back to the very spot it left: still sent, on the next frame.
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    move(500, 500);
    advance(16);
    expect(cursors(sent).at(-1)).toEqual({ x: 5000, y: 5000 });
  });

  it('removes every listener, the observer and the host on destroy', () => {
    addArea();
    const observers: Array<{ disconnected: boolean }> = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        disconnected = false;
        /** Records the observer. */
        constructor() {
          observers.push(this);
        }
        /** Does nothing. */
        observe() {}
        /** Does nothing. */
        unobserve() {}
        /** Records the disconnect. */
        disconnect() {
          this.disconnected = true;
        }
      },
    );
    const targets = [window, document] as const;
    const added: Array<[EventTarget, string, unknown]> = [];
    const removed: Array<[EventTarget, string, unknown]> = [];
    for (const target of targets) {
      const add = target.addEventListener.bind(target);
      const remove = target.removeEventListener.bind(target);
      vi.spyOn(target, 'addEventListener').mockImplementation(
        (type: string, fn: unknown, opts?: unknown) => {
          added.push([target, type, fn]);
          add(type, fn as EventListener, opts as AddEventListenerOptions);
        },
      );
      vi.spyOn(target, 'removeEventListener').mockImplementation(
        (type: string, fn: unknown, opts?: unknown) => {
          removed.push([target, type, fn]);
          remove(type, fn as EventListener, opts as EventListenerOptions);
        },
      );
    }
    const { overlay, sent } = make();
    expect(added.length).toBeGreaterThan(0);
    overlay.destroy();

    for (const [target, type, fn] of added) {
      expect(
        removed.some(([t, ty, f]) => t === target && ty === type && f === fn),
        `${type} listener removed`,
      ).toBe(true);
    }
    expect(observers.every((o) => o.disconnected)).toBe(true);
    expect(document.querySelector('yorkie-presence-layer')).toBeNull();
    move(500, 500);
    advance(200);
    expect(sent).toEqual([]);
    expect(frames.size).toBe(0);
  });

  it('leaves draw mode on Escape only while drawing', () => {
    addArea();
    const { overlay, onDrawEnd } = make();
    const escape = () => {
      const event = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      document.body.dispatchEvent(event);
      return event;
    };
    expect(escape().defaultPrevented).toBe(false);
    expect(onDrawEnd).not.toHaveBeenCalled();

    overlay.setDrawing(true);
    escape();
    expect(onDrawEnd).toHaveBeenCalledTimes(1);
  });

  it('does not bring back ink dropped after its time to live', () => {
    addArea();
    const { overlay, canvas } = make();
    overlay.setPeers(peer(stroke));
    advance(16);
    expect(strokes).toBeGreaterThan(0);
    advance(3500);
    expect(frames.size).toBe(0);
    expect(canvas.width).toBe(0);

    // Every presence event carries the same stale stroke.
    strokes = 0;
    overlay.setPeers(peer(stroke));
    advance(100);
    overlay.setPeers(peer(stroke));
    advance(100);
    expect(strokes).toBe(0);
    expect(frames.size).toBe(0);

    // A changed stroke draws again.
    overlay.setPeers(peer([...stroke, 5000, 3000]));
    advance(16);
    expect(strokes).toBeGreaterThan(0);
  });

  it('stops the loop after the idle timer hides a resting cursor', () => {
    addArea();
    const { sent } = make();
    move(500, 500);
    advance(400);
    expect(cursors(sent)).toEqual([{ x: 5000, y: 5000 }]);
    expect(frames.size).toBe(0);
    expect(vi.getTimerCount()).toBe(1);

    advance(5000);
    expect(cursors(sent).at(-1)).toBeNull();
    advance(200);
    expect(frames.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores pointer moves while Quiet', () => {
    addArea();
    const { sent } = make({ quiet: true });
    move(500, 500);
    expect(frames.size).toBe(0);
    advance(400);
    expect(sent).toEqual([]);
  });

  it('draws peers’ ink only when the page opted into ink', () => {
    addArea();
    const { overlay, canvas } = make({ ink: false });
    overlay.setPeers(peer(stroke));
    advance(100);
    expect(strokes).toBe(0);
    expect(canvas.width).toBe(0);

    overlay.setInk(true);
    overlay.setPeers(peer([...stroke, 5000, 3000]));
    advance(16);
    expect(strokes).toBeGreaterThan(0);
  });

  it('lets the strip take the pointer in draw mode', () => {
    addArea();
    const strip = document.createElement('div');
    const button = document.createElement('button');
    const clicked = vi.fn();
    button.addEventListener('click', clicked);
    strip.attachShadow({ mode: 'open' }).append(button);
    strip.shadowRoot!.elementFromPoint = () => button;
    setRect(strip, { left: 0, top: 0, width: 200, height: 40 });
    document.body.append(strip);
    const { overlay, sent, root, capture } = make({ strip });
    overlay.setDrawing(true);

    move(10, 10);
    expect(root.classList.contains('pass')).toBe(true);
    move(500, 500);
    expect(root.classList.contains('pass')).toBe(false);

    // A press on the strip with no hover first is handed to its toggle.
    pointer('pointerdown', 10, 10, capture);
    advance(100);
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(inks(sent)).toEqual([]);

    pointer('pointerdown', 500, 500, capture);
    advance(100);
    expect(inks(sent).length).toBeGreaterThan(0);
  });

  it('waits for an area that is missing, and follows one replaced', () => {
    const { sent } = make();
    move(500, 500);
    advance(100);
    expect(sent).toEqual([]);

    addArea();
    advance(300);
    move(500, 500);
    advance(32);
    expect(cursors(sent).at(-1)).toEqual({ x: 5000, y: 5000 });

    // A single-page app swaps in a wider main.
    document.querySelector('main')!.remove();
    addArea(2000, 1000);
    advance(300);
    move(500, 500);
    advance(100);
    expect(cursors(sent).at(-1)).toEqual({ x: 2500, y: 5000 });
  });

  it.each([
    ['a window pointerup', () => pointer('pointerup', 0, 0, window)],
    [
      'a lost pointer capture',
      (capture: HTMLElement) => pointer('lostpointercapture', 0, 0, capture),
    ],
    ['a window blur', () => window.dispatchEvent(new Event('blur'))],
  ])('ends a stroke on %s', (_, release) => {
    addArea();
    const { overlay, sent, capture } = make();
    overlay.setDrawing(true);
    pointer('pointerdown', 100, 100, capture);
    pointer('pointermove', 200, 200, capture);
    release(capture);
    advance(2500);
    expect(inks(sent).at(-1)).toBeNull();
    expect(frames.size).toBe(0);
  });

  it('takes its z-index from the widget element', () => {
    addArea();
    const strip = document.createElement('div');
    document.body.append(strip);
    make({ strip }).overlay.destroy();
    const host = () =>
      document.querySelector<HTMLElement>('yorkie-presence-layer')!;

    strip.style.setProperty('--yorkie-overlay-z-index', '5');
    const { overlay } = make({ strip });
    expect(host().style.zIndex).toBe('5');
    overlay.destroy();

    strip.style.setProperty('--yorkie-overlay-z-index', 'auto');
    make({ strip });
    expect(host().style.zIndex).toBe(String(overlayZIndex));
  });
});
