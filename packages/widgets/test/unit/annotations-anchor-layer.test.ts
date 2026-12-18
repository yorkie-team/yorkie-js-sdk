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
  AnnotationsLayer,
  type LayerOptions,
  type PostInput,
} from '../../src/annotations/layer';
import {
  addNote,
  type AnnotationsRoot,
  type NoteInput,
  readNotes,
  type Stroke,
} from '../../src/annotations/model';
import { penColors } from '../../src/annotations/pens';

// jsdom has no layout and no animation frames: the clock, the frames and
// every rect are driven by hand, as in annotations-layer.test.ts.
let now = 0;
let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
let made: Array<AnnotationsLayer> = [];
let drawn: Array<[string, number, number]> = [];
let observed = new Set<Element>();
let resizeCallbacks: Array<() => void> = [];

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
 * `flush` lets queued microtasks, such as a MutationObserver's, run.
 */
async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

type Rect = { left?: number; top?: number; width?: number; height?: number };

/**
 * `setRect` gives `el` a fixed client rect.
 */
function setRect(el: Element, rect: Rect): void {
  const { left = 0, top = 0, width = 0, height = 0 } = rect;
  // A real DOMRect, whose fields are getters on its prototype: code that
  // copies it with a spread gets an empty object.
  el.getBoundingClientRect = () => new DOMRect(left, top, width, height);
}

const coral = penColors[0].color;
const sky = penColors[1].color;

const stroke = (points: Array<number>): Stroke => ({
  color: coral,
  size: 4,
  points,
  dts: points.filter((_, i) => i % 2 === 0).map((_, i) => (i ? 16 : 0)),
});

const note = (over: Partial<NoteInput> = {}): NoteInput => ({
  id: 'note-1',
  author: 'other',
  name: 'Ada',
  color: sky,
  text: 'Move this button left',
  createdAt: 1_700_000_000_000,
  x: 50000,
  y: 25000,
  w: 1000,
  strokes: [],
  ...over,
});

/**
 * `notesOf` reads `inputs` back as the layer gets them.
 */
function notesOf(...inputs: Array<Partial<NoteInput>>) {
  const root = {} as AnnotationsRoot;
  for (const input of inputs) addNote(root, note(input));
  return readNotes(root, 'me');
}

/**
 * `hits` makes `document.elementsFromPoint` answer with what `stack`
 * returns for the point asked, topmost first; jsdom has no hit testing.
 */
function hits(stack: (x: number, y: number) => Array<Element>) {
  const spy = vi.fn((x: number, y: number) => stack(x, y));
  Object.defineProperty(document, 'elementsFromPoint', {
    configurable: true,
    value: spy,
  });
  return spy;
}

/**
 * `make` creates a layer over a 1000 x 1000 `main` holding a paragraph
 * `#para` at (200, 350), 400 x 100.
 */
function make(options: Partial<LayerOptions> = {}) {
  const main = document.createElement('main');
  setRect(main, { width: 1000, height: 1000 });
  const para = document.createElement('p');
  para.id = 'para';
  main.append(para);
  setRect(para, { left: 200, top: 350, width: 400, height: 100 });
  const strip = document.createElement('div');
  setRect(strip, { left: 2000, top: 0, width: 200, height: 30 });
  document.body.append(main, strip);
  const posts: Array<PostInput> = [];
  const layer = new AnnotationsLayer({
    area: () => document.querySelector('main') ?? undefined,
    strip,
    canDraw: true,
    sendDraft: () => undefined,
    post: (input) => {
      posts.push(input);
      return true;
    },
    reply: () => true,
    resolve: () => true,
    remove: () => true,
    names: () => ({ saved: '', fallback: 'Amber Otter' }),
    onAnnotateEnd: vi.fn(),
    onMark: vi.fn(),
    focusStrip: vi.fn(),
    say: vi.fn(),
    ...options,
  });
  made.push(layer);
  advance(16);
  const shadow = layer.host.shadowRoot!;
  const $ = <T extends Element>(s: string) => shadow.querySelector<T>(s)!;
  return {
    layer,
    main,
    para,
    strip,
    posts,
    shadow,
    $,
    capture: $<HTMLElement>('.capture'),
    marker: () => $<HTMLElement>('.markers li'),
  };
}

/**
 * `pointer` dispatches a mouse pointer event at (`x`, `y`).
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

/**
 * `submit` posts the compose card with `text`.
 */
function submit(shadow: ShadowRoot, text: string): void {
  shadow.querySelector<HTMLTextAreaElement>('#compose-text')!.value = text;
  shadow
    .querySelector('.compose form')!
    .dispatchEvent(new Event('submit', { cancelable: true }));
}

const anchor = { sel: '#para', fx: 25000, fy: 50000 };

describe('anchored notes in the layer', () => {
  beforeEach(() => {
    now = 1000;
    frames = new Map();
    drawn = [];
    observed = new Set();
    resizeCallbacks = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.set(nextFrame, cb);
      return nextFrame++;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    vi.stubGlobal(
      'ResizeObserver',
      class {
        /** `constructor` records the callback for the test to fire. */
        constructor(cb: () => void) {
          resizeCallbacks.push(cb);
        }
        /** `observe` records the element. */
        observe(el: Element) {
          observed.add(el);
        }
        /** `unobserve` forgets the element. */
        unobserve(el: Element) {
          observed.delete(el);
        }
        /** `disconnect` forgets every element. */
        disconnect() {
          observed.clear();
        }
      },
    );
    const ctx = new Proxy(
      {},
      {
        get: (_, k) =>
          k === 'moveTo' || k === 'lineTo'
            ? (x: number, y: number) => drawn.push([String(k), x, y])
            : () => undefined,
        set: () => true,
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => ctx as CanvasRenderingContext2D,
    );
  });

  afterEach(() => {
    for (const layer of made) layer.destroy();
    made = [];
    document.body.replaceChildren();
    Reflect.deleteProperty(document, 'elementsFromPoint');
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('placing', () => {
    it('puts a marker on its element, and keeps it there when the page reflows', () => {
      const { layer, para, marker } = make();
      layer.setNotes(notesOf({ anchor }));
      advance(16);
      // A quarter across, halfway down the paragraph (200..600, 350..450).
      expect(marker().style.transform).toBe('translate(300px, 400px)');
      // Narrower and lower, as when the text reflows at a smaller width.
      setRect(para, { left: 20, top: 700, width: 100, height: 240 });
      window.dispatchEvent(new Event('resize'));
      advance(16);
      expect(marker().style.transform).toBe('translate(45px, 820px)');
    });

    it('keeps a note at its fractions of the area without an anchor', () => {
      const { layer, marker } = make();
      layer.setNotes(notesOf({}));
      advance(16);
      expect(marker().style.transform).toBe('translate(500px, 250px)');
    });

    it('translates a sketch with its element, and never scales it', () => {
      const { layer, main, para } = make();
      // Drawn on a 1000 x 1000 area: the sketch runs (100, 100) to
      // (200, 200), its top-right corner, the note's spot, is (200, 100),
      // and the anchor is the paragraph's top middle.
      layer.setNotes(
        notesOf({
          x: 20000,
          y: 10000,
          strokes: [stroke([10000, 10000, 20000, 20000])],
          anchor: { sel: '#para', fx: 50000, fy: 0, h: 1000 },
        }),
      );
      advance(16);
      // The paragraph's top middle is (400, 350): the spot moves by
      // (+200, +250), and so does the whole sketch.
      expect(drawn.slice(-2)).toEqual([
        ['moveTo', 300, 350],
        ['lineTo', 400, 450],
      ]);
      // The page reflowed into half the width and 80% of the height: the
      // paragraph is half as wide and the spot moves with it, but the
      // sketch keeps its 100 x 100.
      drawn = [];
      setRect(main, { width: 500, height: 800 });
      setRect(para, { left: 200, top: 350, width: 200, height: 100 });
      window.dispatchEvent(new Event('resize'));
      advance(16);
      expect(drawn.slice(-2)).toEqual([
        ['moveTo', 200, 350],
        ['lineTo', 300, 450],
      ]);
    });

    it('draws a sketch posted without the area’s height at the area’s scale', () => {
      const { layer, main, para } = make();
      layer.setNotes(
        notesOf({
          x: 20000,
          y: 10000,
          strokes: [stroke([10000, 10000, 20000, 20000])],
          anchor: { sel: '#para', fx: 50000, fy: 0 },
        }),
      );
      setRect(main, { width: 500, height: 800 });
      setRect(para, { left: 200, top: 350, width: 200, height: 100 });
      window.dispatchEvent(new Event('resize'));
      advance(16);
      // Scaled with the area as an unanchored sketch is, then moved so its
      // spot, (100, 80) in a 500 x 800 area, is on the paragraph's (300, 350).
      expect(drawn.slice(-2)).toEqual([
        ['moveTo', 250, 350],
        ['lineTo', 300, 430],
      ]);
    });

    it('draws an unanchored sketch where its fractions put it', () => {
      const { layer } = make();
      layer.setNotes(
        notesOf({ strokes: [stroke([10000, 10000, 20000, 20000])] }),
      );
      advance(16);
      expect(drawn.slice(-2)).toEqual([
        ['moveTo', 100, 100],
        ['lineTo', 200, 200],
      ]);
    });

    it('opens a card beside the marker where the element is now', () => {
      const { layer, para, marker, $ } = make();
      layer.setNotes(notesOf({ anchor }));
      advance(16);
      marker().querySelector('button')!.click();
      const card = $<HTMLElement>('.note');
      const before = card.style.top;
      setRect(para, { left: 200, top: 600, width: 400, height: 100 });
      window.dispatchEvent(new Event('resize'));
      advance(16);
      expect(marker().style.transform).toBe('translate(300px, 650px)');
      expect(card.style.top).not.toBe(before);
    });
  });

  describe('falling back', () => {
    it('returns to the area fractions, and the drift notice, when the element goes', async () => {
      const { layer, para, marker, $ } = make();
      layer.setNotes(notesOf({ w: 600, anchor }));
      advance(16);
      // Anchored: in place by construction, whatever width it was drawn at.
      expect(marker().style.transform).toBe('translate(300px, 400px)');
      const button = marker().querySelector('button')!;
      expect(button.classList.contains('drift')).toBe(false);
      button.click();
      expect($<HTMLElement>('.drift-note').hidden).toBe(true);
      para.remove();
      // The page changed under the layer: it places itself again.
      await flush();
      advance(16);
      expect(marker().style.transform).toBe('translate(500px, 250px)');
      expect(button.classList.contains('drift')).toBe(true);
      expect($<HTMLElement>('.drift-note').hidden).toBe(false);
    });

    it('falls back for an element with no box', () => {
      const { layer, para, marker } = make();
      layer.setNotes(notesOf({ anchor }));
      setRect(para, {});
      window.dispatchEvent(new Event('resize'));
      advance(16);
      expect(marker().style.transform).toBe('translate(500px, 250px)');
    });

    it('does not run a hostile selector, and still shows the note', () => {
      const { layer, main, marker } = make();
      const find = vi.spyOn(main, 'querySelector');
      layer.setNotes(
        notesOf(
          { id: 'a', anchor: { sel: 'p:has(> b)', fx: 1, fy: 1 } },
          { id: 'b', anchor: { sel: '*', fx: 1, fy: 1 } },
          { id: 'c', anchor: { sel: ':scope > ((', fx: 1, fy: 1 } },
          {
            id: 'd',
            anchor: { sel: 'div '.repeat(40).trim(), fx: 1, fy: 1 },
          },
        ),
      );
      advance(16);
      expect(find).not.toHaveBeenCalled();
      expect([...document.querySelectorAll('main')].length).toBe(1);
      const markers = layer.host.shadowRoot!.querySelectorAll('.markers li');
      expect(markers).toHaveLength(4);
      expect(marker().style.transform).toBe('translate(500px, 250px)');
    });

    it('does not throw when the lookup does', () => {
      const { layer, main, marker } = make();
      vi.spyOn(main, 'querySelector').mockImplementation(() => {
        throw new SyntaxError('invalid selector');
      });
      expect(() => {
        layer.setNotes(notesOf({ anchor }));
        advance(16);
      }).not.toThrow();
      expect(marker().style.transform).toBe('translate(500px, 250px)');
    });

    it('waits for an area that is not on the page yet', () => {
      const page: { area?: Element } = {};
      const { layer, main, marker } = make({ area: () => page.area });
      layer.setNotes(notesOf({ anchor }));
      advance(16);
      page.area = main;
      advance(400);
      expect(marker().style.transform).toBe('translate(300px, 400px)');
    });
  });

  describe('following the page', () => {
    it('places again when elements are added or removed under the area', async () => {
      const { layer, para, main, marker } = make();
      layer.setNotes(notesOf({ anchor }));
      advance(16);
      // A banner pushes the paragraph down; nothing is resized or scrolled.
      const banner = document.createElement('div');
      main.prepend(banner);
      setRect(para, { left: 200, top: 450, width: 400, height: 100 });
      await flush();
      advance(16);
      expect(marker().style.transform).toBe('translate(300px, 500px)');
    });

    it('redraws a sketch when only the page under it changed', async () => {
      const { layer, para, main } = make();
      layer.setNotes(
        notesOf({
          x: 20000,
          y: 10000,
          strokes: [stroke([10000, 10000, 20000, 20000])],
          anchor: { sel: '#para', fx: 50000, fy: 0, h: 1000 },
        }),
      );
      advance(16);
      drawn = [];
      main.prepend(document.createElement('div'));
      setRect(para, { left: 200, top: 450, width: 400, height: 100 });
      await flush();
      advance(16);
      expect(drawn.slice(-2)).toEqual([
        ['moveTo', 300, 450],
        ['lineTo', 400, 550],
      ]);
    });

    it('places again when an anchored element is resized', () => {
      const { layer, para, marker } = make();
      layer.setNotes(notesOf({ anchor }));
      advance(16);
      expect(observed.has(para)).toBe(true);
      setRect(para, { left: 200, top: 350, width: 800, height: 100 });
      // The area and the body did not change size; only the paragraph did.
      for (const cb of resizeCallbacks) cb();
      advance(16);
      expect(marker().style.transform).toBe('translate(400px, 400px)');
    });

    it('works out a frame’s placements once, however many mutations land', async () => {
      const { layer, para, main } = make();
      layer.setNotes(notesOf({ id: 'a', anchor }, { id: 'b', anchor }));
      advance(16);
      const rect = vi.fn(para.getBoundingClientRect.bind(para));
      para.getBoundingClientRect = rect;
      main.append(document.createElement('div'));
      await flush();
      advance(16);
      const once = rect.mock.calls.length;
      expect(once).toBeGreaterThan(0);
      rect.mockClear();
      for (let i = 0; i < 20; i++) main.append(document.createElement('div'));
      await flush();
      advance(16);
      expect(rect.mock.calls.length).toBe(once);
    });

    it('reads only boxes on a scroll frame, and looks selectors up after a mutation', async () => {
      const { layer, main } = make();
      layer.setNotes(notesOf({ id: 'a', anchor }, { id: 'b', anchor }));
      advance(16);
      const lookup = vi.spyOn(main, 'querySelector');
      window.dispatchEvent(new Event('scroll'));
      advance(16);
      window.dispatchEvent(new Event('scroll'));
      advance(16);
      expect(lookup).not.toHaveBeenCalled();
      main.append(document.createElement('div'));
      await flush();
      advance(16);
      expect(lookup).toHaveBeenCalledTimes(2);
    });

    it('stops watching when destroyed', async () => {
      const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
      const { layer, para, main } = make();
      layer.setNotes(notesOf({ anchor }));
      advance(16);
      expect(observed.has(para)).toBe(true);
      const before = disconnect.mock.calls.length;
      layer.destroy();
      expect(disconnect.mock.calls.length).toBeGreaterThan(before);
      expect(observed.size).toBe(0);
      main.append(document.createElement('div'));
      await flush();
      expect(frames.size).toBe(0);
    });
  });

  describe('posting', () => {
    it('anchors a pin dropped with the mouse', () => {
      const { layer, capture, posts, shadow, main, para } = make();
      const host = layer.host;
      const spy = hits(() => [host, para, main, document.body]);
      layer.setAnnotating(true);
      pointer('pointerdown', 300, 400, capture);
      pointer('pointerup', 300, 400, capture);
      submit(shadow, 'Typo here');
      expect(spy).toHaveBeenCalledWith(300, 400);
      // A quarter across the paragraph, halfway down it; the area
      // fractions stay as the fallback.
      expect(posts).toEqual([
        {
          name: '',
          text: 'Typo here',
          x: 30000,
          y: 40000,
          w: 1000,
          anchor: { sel: '#para', fx: 25000, fy: 50000, h: 1000 },
          strokes: [],
        },
      ]);
    });

    it('keeps the anchor taken on screen when the spot scrolls away before Post', () => {
      const { layer, capture, posts, shadow, main, para } = make();
      const host = layer.host;
      const spy = hits(() => [host, para, main, document.body]);
      layer.setAnnotating(true);
      pointer('pointerdown', 300, 400, capture);
      pointer('pointerup', 300, 400, capture);
      // Typing raised the keyboard and scrolled: nothing is hit there now.
      spy.mockImplementation(() => []);
      submit(shadow, 'Typo here');
      expect(posts[0].anchor).toEqual({
        sel: '#para',
        fx: 25000,
        fy: 50000,
        h: 1000,
      });
    });

    it('anchors a pin dropped by touch', () => {
      const { layer, capture, posts, shadow, main, para } = make({
        canDraw: false,
      });
      hits(() => [layer.host, para, main]);
      layer.setAnnotating(true);
      pointer('pointerdown', 400, 425, capture);
      pointer('pointerup', 400, 425, capture);
      submit(shadow, 'Typo here');
      expect(posts[0].anchor).toEqual({
        sel: '#para',
        fx: 50000,
        fy: 75000,
        h: 1000,
      });
    });

    it('anchors a pin dropped from the keyboard', () => {
      const { layer, capture, posts, shadow, main, para } = make();
      const spy = hits(() => [layer.host, para, main]);
      layer.setAnnotating(true, true);
      // The pin starts in the middle of the visible area (500, 384) and
      // moves down to the paragraph.
      for (let i = 0; i < 4; i++) {
        capture.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'ArrowDown',
            bubbles: true,
            cancelable: true,
          }),
        );
      }
      capture.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
        }),
      );
      submit(shadow, 'Typo here');
      expect(spy).toHaveBeenCalledWith(500, 424);
      expect(posts[0].anchor).toEqual({
        sel: '#para',
        fx: 75000,
        fy: 74000,
        h: 1000,
      });
    });

    it('anchors a sketch by its spot, the top-right corner', () => {
      const { layer, capture, posts, shadow, main, para } = make();
      const spy = hits(() => [layer.host, para, main]);
      layer.setAnnotating(true);
      pointer('pointerdown', 250, 360, capture);
      pointer('pointermove', 300, 400, capture);
      pointer('pointermove', 400, 440, capture);
      pointer('pointerup', 400, 440, capture);
      advance(16);
      submit(shadow, '');
      expect(spy).toHaveBeenLastCalledWith(400, 360);
      expect(posts[0].anchor).toEqual({
        sel: '#para',
        fx: 50000,
        fy: 10000,
        h: 1000,
      });
      expect(posts[0].strokes).toHaveLength(1);
    });

    it('posts no anchor where nothing but the area is under the spot', () => {
      const { layer, capture, posts, shadow, main } = make();
      hits(() => [layer.host, main, document.body]);
      layer.setAnnotating(true);
      pointer('pointerdown', 900, 900, capture);
      pointer('pointerup', 900, 900, capture);
      submit(shadow, 'Typo here');
      expect(posts).toHaveLength(1);
      expect('anchor' in posts[0]).toBe(false);
    });

    it('posts the note when the page has no hit testing at all', () => {
      const { layer, capture, posts, shadow } = make();
      layer.setAnnotating(true);
      pointer('pointerdown', 300, 400, capture);
      pointer('pointerup', 300, 400, capture);
      submit(shadow, 'Typo here');
      expect(posts).toHaveLength(1);
      expect('anchor' in posts[0]).toBe(false);
    });
  });
});
