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
  ComposeCard,
  namePlaceholder,
  NoteCard,
} from '../../src/annotations/card';
import {
  AnnotationsLayer,
  type LayerOptions,
  type PostInput,
} from '../../src/annotations/layer';
import { layerStyles } from '../../src/annotations/layer-styles';
import {
  addNote,
  addReply,
  type AnnotationsRoot,
  maxStrokes,
  type NoteInput,
  readNotes,
  type SentDraft,
  setResolved,
  type Stroke,
} from '../../src/annotations/model';
import { penColors } from '../../src/annotations/pens';
import { textOn } from '../../src/presence/names';

// jsdom has no layout and no animation frames: the clock, the frames and
// every rect are driven by hand.
let now = 0;
let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
let strokes = 0;
let made: Array<AnnotationsLayer> = [];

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
  strokes: [stroke([10000, 10000, 20000, 20000])],
  ...over,
});

/**
 * `withViewport` runs `run` with the window sized `width` x `height`.
 */
function withViewport(width: number, height: number, run: () => void) {
  const saved = {
    innerWidth: Object.getOwnPropertyDescriptor(window, 'innerWidth'),
    innerHeight: Object.getOwnPropertyDescriptor(window, 'innerHeight'),
  };
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: width,
  });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    value: height,
  });
  try {
    run();
  } finally {
    for (const [name, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(window, name, descriptor);
      else delete (window as unknown as Record<string, unknown>)[name];
    }
  }
}

/**
 * `notesOf` reads `inputs` back as the layer gets them.
 */
function notesOf(...inputs: Array<Partial<NoteInput>>) {
  const root = {} as AnnotationsRoot;
  for (const input of inputs) addNote(root, note(input));
  return readNotes(root, 'me');
}

/**
 * `sized` gives a card a laid-out size, which jsdom does not have.
 */
function sized(card: HTMLElement, width = 320, height = 200): void {
  Object.defineProperty(card, 'offsetWidth', { value: width });
  Object.defineProperty(card, 'offsetHeight', { value: height });
}

/**
 * `make` creates a layer over a 1000 x 1000 `main`, recording what it
 * sends.
 */
function make(options: Partial<LayerOptions> = {}) {
  const main = document.createElement('main');
  setRect(main, { width: 1000, height: 1000 });
  const strip = document.createElement('div');
  setRect(strip, { left: 2000, top: 0, width: 200, height: 30 });
  document.body.append(main, strip);
  const sent: Array<SentDraft> = [];
  const posts: Array<PostInput> = [];
  const hooks = {
    resolve: vi.fn(() => true),
    remove: vi.fn(() => true),
    reply: vi.fn(() => true),
    onAnnotateEnd: vi.fn(),
    onMark: vi.fn(),
    focusStrip: vi.fn(),
    say: vi.fn(),
  };
  const layer = new AnnotationsLayer({
    area: () => document.querySelector('main') ?? undefined,
    strip,
    canDraw: true,
    sendDraft: (draft) => sent.push(draft),
    post: (input) => {
      posts.push(input);
      return true;
    },
    names: () => ({ saved: '', fallback: 'Amber Otter' }),
    ...hooks,
    ...options,
  });
  made.push(layer);
  advance(16);
  const shadow = layer.host.shadowRoot!;
  const $ = <T extends Element>(s: string) => shadow.querySelector<T>(s)!;
  return {
    layer,
    sent,
    posts,
    hooks,
    shadow,
    $,
    root: $<HTMLElement>('.root'),
    capture: $<HTMLElement>('.capture'),
  };
}

/**
 * `pointer` dispatches a pointer event of `type` at (`x`, `y`), a mouse's
 * unless `pointerType` says otherwise; `init` adds the pointer's id and
 * whether it is the primary one.
 */
function pointer(
  type: string,
  x: number,
  y: number,
  target: EventTarget,
  pointerType = 'mouse',
  init: PointerEventInit = {},
) {
  target.dispatchEvent(
    new PointerEvent(type, {
      clientX: x,
      clientY: y,
      button: 0,
      pointerType,
      bubbles: true,
      composed: true,
      cancelable: true,
      ...init,
    }),
  );
}

/**
 * `draw` drags the pen through `points`, pairs of client pixels.
 */
function draw(capture: HTMLElement, ...points: Array<[number, number]>) {
  const [first, ...rest] = points;
  pointer('pointerdown', first[0], first[1], capture);
  for (const [x, y] of rest) {
    advance(16);
    pointer('pointermove', x, y, capture);
  }
  pointer('pointerup', points.at(-1)![0], points.at(-1)![1], capture);
}

/**
 * `key` dispatches a keydown from `target`, by default the focused element
 * as a browser would.
 */
const key = (
  k: string,
  target: EventTarget = document.activeElement ?? document,
  shiftKey = false,
) =>
  target.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: k,
      shiftKey,
      bubbles: true,
      composed: true,
      cancelable: true,
    }),
  );

/**
 * `chord` presses Cmd+`k` (Ctrl on other systems), with Shift if asked,
 * from the focused element, inside shadow roots too, and reports whether
 * the layer took it.
 */
function chord(k: string, shiftKey = false): boolean {
  let target = document.activeElement ?? undefined;
  while (target?.shadowRoot?.activeElement) {
    target = target.shadowRoot.activeElement;
  }
  const event = new KeyboardEvent('keydown', {
    key: shiftKey ? k.toUpperCase() : k,
    metaKey: true,
    shiftKey,
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  (target ?? document).dispatchEvent(event);
  return event.defaultPrevented;
}

describe('AnnotationsLayer', () => {
  beforeEach(() => {
    now = 1000;
    frames = new Map();
    strokes = 0;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.set(nextFrame, cb);
      return nextFrame++;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const ctx = new Proxy(
      {},
      {
        get: (_, k) => (k === 'stroke' ? () => strokes++ : () => undefined),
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
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('lists markers in note order, placed at their anchors', () => {
    const { layer, shadow } = make();
    layer.setNotes(
      notesOf(
        { id: 'b', createdAt: 2, text: 'Second', strokes: [] },
        { id: 'a', createdAt: 1, text: 'First' },
      ),
    );
    advance(16);
    const markers = [...shadow.querySelectorAll('.marker')];
    expect(markers.map((m) => m.textContent)).toEqual(['1', '2']);
    expect(markers[0].getAttribute('aria-label')).toBe('Note 1 by Ada: First');
    // A pin sits on its spot; a sketch's marker beside its box.
    const items = [...shadow.querySelectorAll<HTMLElement>('.markers li')];
    expect(items[1].style.transform).toBe('translate(500px, 250px)');
    expect(items[0].style.transform).toBe('translate(512px, 238px)');
    expect(strokes).toBeGreaterThan(0);
  });

  it('opens a note as a dialog and closes it with Escape', () => {
    const { layer, shadow, hooks, $ } = make();
    layer.setNotes(notesOf({}));
    advance(16);
    const marker = $<HTMLButtonElement>('.marker');
    marker.click();
    const card = $<HTMLElement>('.note');
    expect(card.hidden).toBe(false);
    expect(card.getAttribute('role')).toBe('dialog');
    expect(shadow.activeElement).toBe(card);
    expect(marker.getAttribute('aria-expanded')).toBe('true');
    expect($('.note .text').textContent).toBe('Move this button left');
    expect($('.note .who').textContent).toBe('Ada');
    expect($<HTMLElement>('.note .delete').hidden).toBe(true);

    $<HTMLButtonElement>('.resolve').click();
    expect(hooks.resolve).toHaveBeenCalledWith('note-1', true);

    key('Escape');
    expect(card.hidden).toBe(true);
    expect(shadow.activeElement).toBe(marker);
    expect(marker.getAttribute('aria-expanded')).toBe('false');
  });

  it('offers Delete to the author, behind a second press', () => {
    const { layer, hooks, $ } = make();
    layer.setNotes(notesOf({ author: 'me' }));
    advance(16);
    $<HTMLButtonElement>('.marker').click();
    const del = $<HTMLButtonElement>('.note .delete');
    expect(del.hidden).toBe(false);
    del.click();
    expect(hooks.remove).not.toHaveBeenCalled();
    expect(del.textContent).toBe('Confirm');
    del.click();
    expect(hooks.remove).toHaveBeenCalledWith('note-1');
    expect($<HTMLElement>('.note').hidden).toBe(true);
  });

  it('sends replies and shows how many earlier ones are left out', () => {
    const { layer, hooks, $ } = make();
    layer.setNotes(notesOf({}));
    advance(16);
    $<HTMLButtonElement>('.marker').click();
    const form = $<HTMLFormElement>('.reply-form');
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(hooks.reply).not.toHaveBeenCalled();
    expect($('.note .error').textContent).toBe('Write a reply first.');
    $<HTMLTextAreaElement>('#reply-text').value = 'Agreed';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    // With its name field left empty, the strip picks the name.
    expect(hooks.reply).toHaveBeenCalledWith('note-1', 'Agreed', '');
    expect($<HTMLTextAreaElement>('#reply-text').value).toBe('');
  });

  it('subdues a marker drawn at another width and says why', () => {
    const { layer, $ } = make();
    layer.setNotes(notesOf({ w: 600 }));
    advance(16);
    const marker = $<HTMLButtonElement>('.marker');
    expect(marker.classList.contains('drift')).toBe(true);
    marker.click();
    expect($<HTMLElement>('.drift-note').hidden).toBe(false);
    expect($('.drift-note').textContent).toContain('600px');
  });

  it('hides Replay when the visitor prefers reduced motion', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('reduced-motion'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const { layer, $ } = make();
    layer.setNotes(notesOf({}));
    advance(16);
    $<HTMLButtonElement>('.marker').click();
    expect($<HTMLElement>('.replay').hidden).toBe(true);
  });

  it('replays a sketch stroke by stroke, then stops', () => {
    const { layer, $ } = make();
    layer.setNotes(notesOf({}));
    advance(16);
    $<HTMLButtonElement>('.marker').click();
    const replay = $<HTMLButtonElement>('.replay');
    expect(replay.hidden).toBe(false);
    replay.click();
    expect(replay.textContent).toBe('Stop');
    advance(200);
    expect(replay.textContent).toBe('Replay');
  });

  it('drops a pin on a click and posts it with its text', () => {
    const { layer, capture, sent, posts, hooks, root, shadow, $ } = make();
    layer.setAnnotating(true);
    pointer('pointerdown', 300, 400, capture);
    pointer('pointerup', 300, 400, capture);
    // The press, and the pin it became: the strip's cue to drop its caption.
    expect(hooks.onMark).toHaveBeenCalledTimes(2);
    const compose = $<HTMLElement>('.compose');
    expect(compose.hidden).toBe(false);
    expect($<HTMLInputElement>('#compose-name').placeholder).toBe(
      namePlaceholder('Amber Otter'),
    );
    advance(16);
    expect(sent.at(-1)).toEqual({ x: 30000, y: 40000, strokes: [] });

    $<HTMLTextAreaElement>('#compose-text').value = 'Typo here';
    compose
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { cancelable: true }));
    expect(posts).toEqual([
      { name: '', text: 'Typo here', x: 30000, y: 40000, w: 1000, strokes: [] },
    ]);
    expect(compose.hidden).toBe(true);
    // Annotate mode stays on for the next note, focus on the page.
    expect(hooks.onAnnotateEnd).not.toHaveBeenCalled();
    expect(root.classList.contains('annotating')).toBe(true);
    expect(shadow.activeElement).toBe(capture);
    pointer('pointerdown', 500, 500, capture);
    pointer('pointerup', 500, 500, capture);
    expect(compose.hidden).toBe(false);
  });

  it('refuses to post an empty pin', () => {
    const { layer, capture, posts, $ } = make();
    layer.setAnnotating(true);
    pointer('pointerdown', 300, 400, capture);
    pointer('pointerup', 300, 400, capture);
    $<HTMLElement>('.compose form').dispatchEvent(
      new Event('submit', { cancelable: true }),
    );
    expect(posts).toEqual([]);
    expect($('.compose .error').textContent).toBe('Write a note first.');
  });

  it('sends a sketch while it grows, and null once discarded', () => {
    const { layer, capture, sent, hooks } = make();
    layer.setAnnotating(true);
    pointer('pointerdown', 100, 100, capture);
    expect(hooks.onMark).toHaveBeenCalledTimes(1);
    advance(16);
    pointer('pointermove', 150, 120, capture);
    advance(100);
    // The stroke being drawn already travels.
    const growing = sent.at(-1)!;
    expect(growing!.strokes).toHaveLength(1);
    expect(growing!.strokes[0].points).toBe('10000,10000,15000,12000');
    pointer('pointermove', 200, 150, capture);
    pointer('pointerup', 200, 150, capture);
    advance(100);
    const done = sent.at(-1)!;
    expect(done!.strokes[0].points).toBe('10000,10000,15000,12000,20000,15000');
    // Anchored at the box's top-right corner.
    expect([done!.x, done!.y]).toEqual([20000, 10000]);

    // A sketch is work: the first Escape asks, the second discards.
    key('Escape');
    key('Escape');
    advance(100);
    expect(sent.at(-1)).toBeNull();
    expect(hooks.say).toHaveBeenCalledWith('Note discarded.');
    // With no draft left, Escape leaves annotate mode.
    key('Escape');
    expect(hooks.onAnnotateEnd).toHaveBeenCalled();
  });

  it('posts a sketch with its strokes, timings and area width', () => {
    const { layer, capture, posts, $ } = make();
    layer.setAnnotating(true);
    draw(capture, [100, 100], [150, 120], [200, 150]);
    $<HTMLElement>('.compose form').dispatchEvent(
      new Event('submit', { cancelable: true }),
    );
    expect(posts).toHaveLength(1);
    const [posted] = posts;
    expect(posted.w).toBe(1000);
    expect(posted.strokes).toEqual([
      {
        color: coral,
        size: 4,
        points: [10000, 10000, 15000, 12000, 20000, 15000],
        dts: [0, 16, 16],
      },
    ]);
  });

  it('erases strokes of the unposted sketch only', () => {
    const { layer, capture, sent } = make();
    layer.setAnnotating(true);
    draw(capture, [100, 100], [200, 100]);
    draw(capture, [100, 500], [200, 500]);
    advance(100);
    expect(sent.at(-1)!.strokes).toHaveLength(2);
    layer.setPen({ tool: 'eraser', color: coral, size: 4 });
    pointer('pointerdown', 150, 502, capture);
    pointer('pointerup', 150, 502, capture);
    advance(100);
    expect(sent.at(-1)!.strokes).toHaveLength(1);
    expect(sent.at(-1)!.strokes[0].points).toBe('10000,10000,20000,10000');
  });

  it('stops a note at the stroke limit and says so', () => {
    const { layer, capture, sent, hooks } = make();
    layer.setAnnotating(true);
    for (let i = 0; i <= maxStrokes; i++) {
      draw(capture, [10, 10 + i * 10], [60, 10 + i * 10]);
    }
    advance(100);
    expect(sent.at(-1)!.strokes).toHaveLength(maxStrokes);
    expect(hooks.say).toHaveBeenCalledWith('This note is full.');
  });

  it('drops a pin from the keyboard', () => {
    const { layer, capture, shadow, sent, $ } = make();
    layer.setAnnotating(true, true);
    expect(shadow.activeElement).toBe(capture);
    expect($<HTMLElement>('.crosshair').hidden).toBe(false);
    // The middle of the part of the area on screen (jsdom: 1024 x 768).
    key('ArrowRight', capture);
    key('ArrowDown', capture, true);
    key('Enter', capture);
    expect(shadow.activeElement).toBe($('#compose-text'));
    advance(16);
    expect(sent.at(-1)).toEqual({ x: 51000, y: 43400, strokes: [] });
  });

  it('shows who else is annotating, and drops them when they stop', () => {
    const { layer, $, shadow } = make();
    const draft = { x: 50000, y: 50000, strokes: [] };
    layer.setVisitors([
      { clientID: 'b', visitor: { name: 'Blue Heron', color: sky, draft } },
      { clientID: 'c', visitor: { name: 'Quiet Fox', color: sky } },
    ]);
    expect($('.tag').textContent).toBe('Blue Heron is annotating');
    expect(shadow.querySelectorAll('.tag')).toHaveLength(1);
    layer.setVisitors([]);
    expect(shadow.querySelectorAll('.tag')).toHaveLength(0);
  });

  it('hides every note but the visitor’s own draft', () => {
    const { layer, root, $ } = make();
    layer.setNotes(notesOf({}));
    advance(16);
    $<HTMLButtonElement>('.marker').click();
    layer.setShown(false);
    expect(root.classList.contains('hide-notes')).toBe(true);
    expect($<HTMLElement>('.note').hidden).toBe(true);
  });

  it('closes the card of a note deleted elsewhere', () => {
    const { layer, hooks, $ } = make();
    layer.setNotes(notesOf({}));
    advance(16);
    $<HTMLButtonElement>('.marker').click();
    layer.setNotes([]);
    expect($<HTMLElement>('.note').hidden).toBe(true);
    expect(hooks.say).toHaveBeenCalledWith('The note was deleted.');
  });

  it('puts a refused note back as the draft', () => {
    const { layer, sent, $ } = make();
    layer.restore({
      name: 'Ada',
      text: 'Lost',
      x: 1000,
      y: 2000,
      w: 1000,
      strokes: [],
    });
    expect($<HTMLElement>('.compose').hidden).toBe(false);
    expect($<HTMLTextAreaElement>('#compose-text').value).toBe('Lost');
    advance(16);
    expect(sent.at(-1)).toEqual({ x: 1000, y: 2000, strokes: [] });
  });

  it('waits for an area that is not on the page yet', () => {
    const { layer, $ } = make({
      area: () => document.querySelector('#later') ?? undefined,
    });
    layer.setNotes(notesOf({}));
    advance(16);
    expect($<HTMLElement>('.markers').hidden).toBe(true);
    const later = document.createElement('section');
    later.id = 'later';
    setRect(later, { width: 800, height: 400 });
    document.body.append(later);
    advance(400);
    expect($<HTMLElement>('.markers').hidden).toBe(false);
  });

  it('leaves Escape in the host page’s own fields alone', () => {
    const { layer, capture, sent, $ } = make();
    const search = document.createElement('input');
    document.body.append(search);
    layer.setAnnotating(true);
    pointer('pointerdown', 300, 400, capture);
    pointer('pointerup', 300, 400, capture);
    advance(16);
    search.focus();
    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    search.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect($<HTMLElement>('.compose').hidden).toBe(false);
    advance(100);
    expect(sent.at(-1)).not.toBeNull();
  });

  it('closes a card opened by a click that left focus on the body', () => {
    // Safari and Firefox on macOS do not focus a clicked button.
    const { layer, $ } = make();
    layer.setNotes(notesOf({ id: 'a', createdAt: 1 }));
    advance(16);
    layer.host.shadowRoot!.querySelector<HTMLButtonElement>('.marker')!.click();
    expect($<HTMLElement>('.note').hidden).toBe(false);
    (layer.host.shadowRoot!.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    key('Escape', document.body);
    expect($<HTMLElement>('.note').hidden).toBe(true);
  });

  it('keeps a draft on Escape from the bare page outside annotate mode', () => {
    const { layer, capture, $ } = make();
    layer.setAnnotating(true);
    pointer('pointerdown', 300, 400, capture);
    pointer('pointerup', 300, 400, capture);
    advance(16);
    layer.setAnnotating(false);
    (layer.host.shadowRoot!.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    // Meant for a host overlay: the unposted note stays.
    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect($<HTMLElement>('.compose').hidden).toBe(false);
  });

  it('cuts the strip and its pen row out of the capture surface', () => {
    // The strip sits inside the area, its pen row hanging below it.
    const boxes = [
      { left: 100, top: 40, right: 400, bottom: 70 },
      { left: 100, top: 74, right: 300, bottom: 106 },
    ];
    const { layer, capture } = make({ stripBoxes: () => boxes });
    expect(capture.style.getPropertyValue('--strip-holes')).toBe('');
    layer.setAnnotating(true);
    advance(16);
    const holes = capture.style.getPropertyValue('--strip-holes');
    expect(holes).toMatch(/^polygon\(evenodd, 0 0, 100% 0, 100% 100%, 0 100%/);
    expect(holes).toContain('100px 40px, 400px 40px, 400px 70px, 100px 70px');
    expect(holes).toContain('100px 74px, 300px 74px, 300px 106px, 100px 106px');
    layer.setAnnotating(false);
    advance(16);
    expect(capture.style.getPropertyValue('--strip-holes')).toBe('');
  });

  it('keeps a peer’s tag inside the viewport at the area’s right edge', () => {
    const { layer, $ } = make();
    const visitors = [
      {
        clientID: 'b',
        visitor: {
          name: 'Blue Heron',
          color: sky,
          draft: { x: 100000, y: 50000, strokes: [] },
        },
      },
    ];
    layer.setVisitors(visitors);
    const tag = $<HTMLElement>('.tag');
    Object.defineProperty(tag, 'offsetWidth', { value: 140 });
    Object.defineProperty(tag, 'offsetHeight', { value: 20 });
    layer.setVisitors(visitors);
    advance(16);
    // The anchor is at 986 px; the viewport is 1024 px wide.
    expect(tag.style.left).toBe(`${1024 - 8 - 140}px`);
    expect(tag.style.top).toBe('480px');
  });

  it('opens a card beside its sketch, not over it', () => {
    const { layer, $ } = make();
    // A sketch from 600 to 900 px across, too near the right to have the
    // card on that side of a 1024 px viewport.
    layer.setNotes(
      notesOf({
        x: 90000,
        y: 10000,
        strokes: [stroke([60000, 10000, 90000, 20000])],
      }),
    );
    advance(16);
    layer.host.shadowRoot!.querySelector<HTMLButtonElement>('.marker')!.click();
    const card = $<HTMLElement>('.note');
    expect(parseFloat(card.style.left) + 320).toBeLessThanOrEqual(600);
  });

  it('opens a card below its sketch when neither side has room', () => {
    withViewport(700, 768, () => {
      const { layer, $ } = make();
      // 150 to 650 px across, 100 to 200 down.
      layer.setNotes(
        notesOf({
          x: 65000,
          y: 10000,
          strokes: [stroke([15000, 10000, 65000, 20000])],
        }),
      );
      advance(16);
      const card = $<HTMLElement>('.note');
      sized(card);
      layer.host
        .shadowRoot!.querySelector<HTMLButtonElement>('.marker')!
        .click();
      expect(card.classList.contains('docked')).toBe(false);
      // No room above it either, near the top of the page.
      expect(parseFloat(card.style.top)).toBeGreaterThanOrEqual(200);
    });
  });

  it('opens a card above its sketch, by its marker, when there is room', () => {
    withViewport(700, 768, () => {
      const { layer, $ } = make();
      // 150 to 650 px across, 400 to 500 down; the marker at its top.
      layer.setNotes(
        notesOf({
          x: 65000,
          y: 40000,
          strokes: [stroke([15000, 40000, 65000, 50000])],
        }),
      );
      advance(16);
      const card = $<HTMLElement>('.note');
      sized(card);
      $<HTMLButtonElement>('.marker').click();
      // Its bottom clears the marker's top, 374 px.
      expect(parseFloat(card.style.top) + 200).toBeLessThanOrEqual(374);
    });
  });

  it('keeps a card off the strip and its pen popover', () => {
    withViewport(800, 768, () => {
      // The strip and its popover over the top-left of the area.
      const boxes = [
        { left: 40, top: 40, right: 640, bottom: 80 },
        { left: 40, top: 84, right: 300, bottom: 110 },
      ];
      const { layer, $ } = make({ stripBoxes: () => boxes });
      // 440 to 680 px across, 95 to 245 down: left of it, level with the
      // marker, the card would cover the strip.
      layer.setNotes(
        notesOf({
          x: 68000,
          y: 9500,
          strokes: [stroke([44000, 9500, 68000, 24500])],
        }),
      );
      advance(16);
      const card = $<HTMLElement>('.note');
      sized(card);
      $<HTMLButtonElement>('.marker').click();
      const left = parseFloat(card.style.left);
      const top = parseFloat(card.style.top);
      for (const box of boxes) {
        const apart =
          left >= box.right ||
          left + 320 <= box.left ||
          top >= box.bottom ||
          top + 200 <= box.top;
        expect(apart).toBe(true);
      }
      // Below the sketch, not over it.
      expect(top).toBeGreaterThanOrEqual(245);
    });
  });

  it('scrolls a sketch above a docked card and shrinks the card in replay', () => {
    withViewport(390, 800, () => {
      const scroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
      try {
        const { layer, $ } = make();
        const card = $<HTMLElement>('.note');
        setRect(card, { left: 8, top: 500, width: 374, height: 292 });
        // 100 to 300 px across, 600 to 700 down: under the docked card.
        layer.setNotes(
          notesOf({
            x: 30000,
            y: 60000,
            strokes: [stroke([10000, 60000, 30000, 70000])],
          }),
        );
        advance(16);
        layer.host
          .shadowRoot!.querySelector<HTMLButtonElement>('.marker')!
          .click();
        expect(card.classList.contains('docked')).toBe(true);
        // The sketch's padded bottom, 708 px, goes 8 px above the card.
        expect(scroll).toHaveBeenCalledWith({ top: 216, behavior: 'smooth' });
        $<HTMLButtonElement>('.replay').click();
        expect(card.classList.contains('playing')).toBe(true);
      } finally {
        scroll.mockRestore();
      }
    });
  });

  it('moves focus to the strip when the open note is deleted elsewhere', () => {
    const { layer, hooks, $ } = make();
    layer.setNotes(
      notesOf({ id: 'a', createdAt: 1 }, { id: 'b', createdAt: 2 }),
    );
    advance(16);
    const [first, second] = [
      ...layer.host.shadowRoot!.querySelectorAll<HTMLButtonElement>('.marker'),
    ];
    // A peer deletes an earlier note: the focused later marker keeps focus.
    second.focus();
    layer.setNotes(notesOf({ id: 'b', createdAt: 2 }));
    expect(layer.host.shadowRoot!.activeElement).toBe(second);
    expect(first.isConnected).toBe(false);
    // The open note goes while focus is in its card.
    second.click();
    expect(layer.host.shadowRoot!.activeElement).toBe($('.note'));
    layer.setNotes([]);
    expect(hooks.focusStrip).toHaveBeenCalled();
  });

  it('puts the keyboard pin back on screen after the page scrolled', () => {
    const { layer, capture, $ } = make();
    const crosshair = $<HTMLElement>('.crosshair');
    layer.setAnnotating(true, true);
    key('ArrowDown', capture, true);
    key('Enter', capture);
    key('Escape');
    // Leaving annotate mode, the strip takes focus back.
    capture.blur();
    layer.setAnnotating(false);
    // The page scrolls 5000 px down a 10000 px area.
    setRect(document.querySelector('main')!, {
      top: -5000,
      width: 1000,
      height: 10000,
    });
    window.dispatchEvent(new Event('scroll'));
    advance(16);
    layer.setAnnotating(true, true);
    // The middle of the part on screen (jsdom: 1024 x 768).
    expect(crosshair.style.transform).toBe('translate(500px, 5384px)');
    // Left in place while it stays on screen, moved back once it is not.
    key('ArrowRight', capture);
    capture.blur();
    capture.focus();
    expect(crosshair.style.transform).toBe('translate(510px, 5384px)');
    capture.blur();
    setRect(document.querySelector('main')!, {
      top: -8000,
      width: 1000,
      height: 10000,
    });
    capture.focus();
    expect(crosshair.style.transform).toBe('translate(500px, 8384px)');
  });

  it('shows an unposted pin as a dashed marker until it is posted', () => {
    const { layer, capture, $ } = make();
    const pending = $<HTMLElement>('.pending');
    layer.setAnnotating(true);
    expect(pending.hidden).toBe(true);
    pointer('pointerdown', 300, 400, capture);
    pointer('pointerup', 300, 400, capture);
    expect(pending.hidden).toBe(false);
    expect(pending.getAttribute('aria-hidden')).toBe('true');
    expect(pending.style.transform).toBe('translate(300px, 400px)');
    // An empty pin goes with one Escape.
    key('Escape');
    expect(pending.hidden).toBe(true);
    pointer('pointerdown', 300, 400, capture);
    pointer('pointerup', 300, 400, capture);
    $<HTMLTextAreaElement>('#compose-text').value = 'Typo';
    $<HTMLElement>('.compose form').dispatchEvent(
      new Event('submit', { cancelable: true }),
    );
    expect(pending.hidden).toBe(true);
  });

  it('asks before Escape discards a note with work in it', () => {
    const setArmed = vi.spyOn(ComposeCard.prototype, 'setArmed');
    const { layer, capture, hooks, $ } = make();
    const compose = $<HTMLElement>('.compose');
    layer.setAnnotating(true);
    pointer('pointerdown', 300, 400, capture);
    pointer('pointerup', 300, 400, capture);
    $<HTMLTextAreaElement>('#compose-text').value = 'Typo';
    key('Escape');
    expect(compose.hidden).toBe(false);
    expect(setArmed).toHaveBeenLastCalledWith(true);
    expect(hooks.say).toHaveBeenCalledWith(
      'Press Esc again to discard the note.',
    );
    // Holding Escape is one press: its repeats discard nothing.
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        repeat: true,
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
    expect(compose.hidden).toBe(false);
    // Typing on disarms it.
    key('s');
    expect(setArmed).toHaveBeenLastCalledWith(false);
    key('Escape');
    expect(compose.hidden).toBe(false);
    // So does waiting.
    advance(4100);
    expect(setArmed).toHaveBeenLastCalledWith(false);
    key('Escape');
    expect(compose.hidden).toBe(false);
    key('Escape');
    expect(compose.hidden).toBe(true);
    expect(hooks.say).toHaveBeenCalledWith('Note discarded.');
  });

  it('undoes and redoes the draft’s last stroke', () => {
    const { layer, capture, sent, $ } = make();
    layer.setAnnotating(true);
    draw(capture, [100, 100], [200, 100]);
    draw(capture, [100, 500], [200, 500]);
    advance(100);
    expect(sent.at(-1)!.strokes).toHaveLength(2);
    expect(chord('z')).toBe(true);
    advance(100);
    expect(sent.at(-1)!.strokes).toHaveLength(1);
    expect(chord('z', true)).toBe(true);
    advance(100);
    expect(sent.at(-1)!.strokes).toHaveLength(2);
    // Undoing every stroke leaves a pin where the sketch was.
    chord('z');
    chord('z');
    advance(100);
    expect(sent.at(-1)).toEqual({ x: 20000, y: 10000, strokes: [] });
    expect($<HTMLElement>('.pending').hidden).toBe(false);
    // After typing, the text field's own undo runs.
    chord('z', true);
    const text = $<HTMLTextAreaElement>('#compose-text');
    text.focus();
    text.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    expect(chord('z')).toBe(false);
  });

  it('steps through the open notes in number order', () => {
    const show = vi.spyOn(NoteCard.prototype, 'show');
    const scroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    const { layer, shadow, $ } = make();
    const root = {} as AnnotationsRoot;
    addNote(root, note({ id: 'a', createdAt: 1, y: 10000, strokes: [] }));
    addNote(root, note({ id: 'b', createdAt: 2, y: 50000, strokes: [] }));
    addNote(root, note({ id: 'c', createdAt: 3, y: 90000, strokes: [] }));
    setResolved(root, 'b', true);
    layer.setNotes(readNotes(root, 'me'));
    advance(16);
    const card = $<HTMLElement>('.note');

    expect(layer.openNext(1)).toBe(true);
    expect(card.querySelector('.num')!.textContent).toBe('1');
    expect(shadow.activeElement).toBe(card);
    expect(show.mock.lastCall![1]).toMatchObject({
      position: { index: 1, total: 2 },
    });
    // On screen already: no scroll.
    expect(scroll).not.toHaveBeenCalled();

    // Past the resolved note 2, to note 3 below the fold, scrolled to the
    // middle of the viewport.
    expect(layer.openNext(1)).toBe(true);
    expect(card.querySelector('.num')!.textContent).toBe('3');
    expect(scroll).toHaveBeenCalledWith({ top: 516, behavior: 'smooth' });
    expect(show.mock.lastCall![1]).toMatchObject({
      position: { index: 2, total: 2 },
    });
    // Round from the end, both ways.
    layer.openNext(1);
    expect(card.querySelector('.num')!.textContent).toBe('1');
    layer.openNext(-1);
    expect(card.querySelector('.num')!.textContent).toBe('3');

    setResolved(root, 'a', true);
    setResolved(root, 'c', true);
    layer.setNotes(readNotes(root, 'me'));
    expect(layer.openNext(1)).toBe(false);
  });

  it('opens no note while notes are hidden', () => {
    const { layer, $ } = make();
    layer.setNotes(notesOf({}));
    layer.setShown(false);
    expect(layer.openNext(1)).toBe(false);
    expect($<HTMLElement>('.note').hidden).toBe(true);
  });

  it('counts replies on a marker and in its label', () => {
    const { layer, $ } = make();
    const root = {} as AnnotationsRoot;
    addNote(root, note({ name: 'Ana', text: '' }));
    for (const id of ['r1', 'r2', 'r3']) {
      addReply(root, 'note-1', {
        id,
        author: 'other',
        name: 'Bo',
        text: 'Yes',
        createdAt: 1_700_000_100_000,
      });
    }
    layer.setNotes(readNotes(root, 'me'));
    const marker = $<HTMLButtonElement>('.marker');
    expect(marker.querySelector('.badge')!.textContent).toBe('3');
    expect(marker.querySelector('.badge')!.getAttribute('aria-hidden')).toBe(
      'true',
    );
    expect(marker.getAttribute('aria-label')).toBe(
      'Note 1 by Ana, 3 replies, a sketch',
    );
    layer.setNotes(notesOf({}));
    expect(marker.querySelector('.badge')).toBeNull();
  });

  it('takes a tap as a pin, and leaves drags to the page, on touch', () => {
    const { layer, capture, root, sent, $ } = make({ canDraw: false });
    const compose = $<HTMLElement>('.compose');
    layer.setAnnotating(true);
    expect(root.classList.contains('annotating')).toBe(true);
    expect(root.classList.contains('pins')).toBe(true);
    // A drag scrolls the page.
    pointer('pointerdown', 100, 100, capture, 'touch');
    pointer('pointermove', 100, 200, capture, 'touch');
    pointer('pointerup', 100, 200, capture, 'touch');
    expect(compose.hidden).toBe(true);
    // So does one the browser took over to scroll.
    pointer('pointerdown', 100, 100, capture, 'touch');
    pointer('pointercancel', 100, 100, capture, 'touch');
    expect(compose.hidden).toBe(true);
    pointer('pointerdown', 300, 400, capture, 'touch');
    pointer('pointerup', 300, 400, capture, 'touch');
    expect(compose.hidden).toBe(false);
    advance(16);
    expect(sent.at(-1)).toEqual({ x: 30000, y: 40000, strokes: [] });
  });

  describe('drawing with a finger', () => {
    const one = { pointerId: 1, isPrimary: true };
    const two = { pointerId: 2, isPrimary: false };

    /**
     * `drag` moves one finger through `points`, pairs of client pixels, and
     * lifts it.
     */
    function drag(
      capture: HTMLElement,
      points: Array<[number, number]>,
      init: PointerEventInit = one,
    ) {
      const [first, ...rest] = points;
      pointer('pointerdown', first[0], first[1], capture, 'touch', init);
      for (const [x, y] of rest) {
        advance(16);
        pointer('pointermove', x, y, capture, 'touch', init);
      }
      const last = points.at(-1)!;
      pointer('pointerup', last[0], last[1], capture, 'touch', init);
      advance(100);
    }

    it('draws one-finger drags with the same stroke as a mouse', () => {
      const { layer, capture, root, sent, $ } = make({ canDraw: false });
      layer.setAnnotating(true);
      layer.setDrawing(true);
      expect(root.classList.contains('pins')).toBe(false);
      drag(capture, [
        [100, 100],
        [150, 120],
        [200, 150],
      ]);
      expect($<HTMLElement>('.compose').hidden).toBe(false);
      const touched = sent.at(-1)!.strokes;
      expect(touched).toHaveLength(1);
      expect(touched[0].points).toBe('10000,10000,15000,12000,20000,15000');
      // The mouse's stroke over the same path encodes the same.
      draw(capture, [100, 100], [150, 120], [200, 150]);
      advance(100);
      expect(sent.at(-1)!.strokes[1].points).toBe(touched[0].points);
      expect(sent.at(-1)!.strokes[1].size).toBe(touched[0].size);
    });

    it('keeps the keyboard down after a stroke, so the next one lands', () => {
      const { layer, capture, shadow, $ } = make({ canDraw: false });
      layer.setAnnotating(true);
      layer.setDrawing(true);
      drag(capture, [
        [100, 100],
        [200, 200],
      ]);
      expect($<HTMLElement>('.compose').hidden).toBe(false);
      expect(shadow.activeElement).not.toBe($('#compose-text'));
    });

    it('still takes a tap as a pin while drawing', () => {
      const { layer, capture, shadow, sent, $ } = make({ canDraw: false });
      layer.setAnnotating(true);
      layer.setDrawing(true);
      // A finger rolls a few pixels on a tap.
      pointer('pointerdown', 300, 400, capture, 'touch', one);
      pointer('pointermove', 306, 404, capture, 'touch', one);
      pointer('pointerup', 306, 404, capture, 'touch', one);
      expect($<HTMLElement>('.compose').hidden).toBe(false);
      // A pin is for writing: the note's text takes focus.
      expect(shadow.activeElement).toBe($('#compose-text'));
      advance(100);
      expect(sent.at(-1)).toEqual({ x: 30000, y: 40000, strokes: [] });
    });

    it('goes back to scrolling when drawing is turned off', () => {
      const { layer, capture, root, $ } = make({ canDraw: false });
      layer.setAnnotating(true);
      layer.setDrawing(true);
      layer.setDrawing(false);
      expect(root.classList.contains('pins')).toBe(true);
      drag(capture, [
        [100, 100],
        [100, 300],
      ]);
      expect($<HTMLElement>('.compose').hidden).toBe(true);
    });

    it('draws nothing from a pinch: a second finger cancels the stroke', () => {
      const { layer, capture, sent, $ } = make({ canDraw: false });
      layer.setAnnotating(true);
      layer.setDrawing(true);
      pointer('pointerdown', 100, 100, capture, 'touch', one);
      advance(16);
      pointer('pointermove', 150, 150, capture, 'touch', one);
      advance(100);
      expect(sent.at(-1)!.strokes).toHaveLength(1);
      pointer('pointerdown', 300, 300, capture, 'touch', two);
      advance(100);
      expect(sent.at(-1)).toBeNull();
      pointer('pointermove', 90, 90, capture, 'touch', one);
      pointer('pointermove', 320, 320, capture, 'touch', two);
      pointer('pointerup', 90, 90, capture, 'touch', one);
      // Neither the finger left down nor one that joins it starts a stroke.
      const three = { pointerId: 3, isPrimary: false };
      pointer('pointerdown', 50, 50, capture, 'touch', three);
      pointer('pointermove', 80, 80, capture, 'touch', three);
      pointer('pointerup', 80, 80, capture, 'touch', three);
      pointer('pointermove', 340, 340, capture, 'touch', two);
      pointer('pointerup', 340, 340, capture, 'touch', two);
      advance(100);
      expect(sent.at(-1)).toBeNull();
      expect($<HTMLElement>('.compose').hidden).toBe(true);
      // Once every finger is up, one finger draws again.
      drag(capture, [
        [100, 100],
        [200, 200],
      ]);
      expect(sent.at(-1)!.strokes).toHaveLength(1);
    });

    it('drops a tap that turns into a second finger', () => {
      const { layer, capture, $ } = make({ canDraw: false });
      layer.setAnnotating(true);
      pointer('pointerdown', 100, 100, capture, 'touch', one);
      pointer('pointerdown', 120, 120, capture, 'touch', two);
      pointer('pointerup', 120, 120, capture, 'touch', two);
      pointer('pointerup', 100, 100, capture, 'touch', one);
      expect($<HTMLElement>('.compose').hidden).toBe(true);
    });

    it('lets a pen go on drawing when a palm lands', () => {
      const { layer, capture, sent } = make({ canDraw: false });
      layer.setAnnotating(true);
      layer.setDrawing(true);
      const pen = { pointerId: 3, isPrimary: true };
      pointer('pointerdown', 100, 100, capture, 'pen', pen);
      advance(16);
      pointer('pointerdown', 400, 400, capture, 'touch', {
        pointerId: 4,
        isPrimary: true,
      });
      pointer('pointermove', 200, 200, capture, 'pen', pen);
      pointer('pointerup', 200, 200, capture, 'pen', pen);
      advance(100);
      expect(sent.at(-1)!.strokes).toHaveLength(1);
    });

    it('draws no stroke from a touch the browser cancelled', () => {
      const { layer, capture, sent, $ } = make({ canDraw: false });
      layer.setAnnotating(true);
      layer.setDrawing(true);
      pointer('pointerdown', 100, 100, capture, 'touch', one);
      advance(16);
      pointer('pointermove', 200, 200, capture, 'touch', one);
      pointer('pointercancel', 200, 200, capture, 'touch', one);
      advance(100);
      expect(sent.at(-1)).toBeNull();
      expect($<HTMLElement>('.compose').hidden).toBe(true);
    });
  });

  it('stops passing presses to the strip once a pen lifts off it', () => {
    const boxes = [{ left: 100, top: 40, right: 400, bottom: 70 }];
    const { layer, capture, root } = make({ stripBoxes: () => boxes });
    layer.setAnnotating(true);
    pointer('pointerdown', 150, 50, capture, 'pen');
    expect(root.classList.contains('pass')).toBe(true);
    pointer('pointerup', 150, 50, capture, 'pen');
    expect(root.classList.contains('pass')).toBe(false);
  });

  it('removes the host and its listeners on destroy', () => {
    const { layer } = make();
    const host = layer.host;
    layer.destroy();
    expect(host.isConnected).toBe(false);
    expect(() => key('Escape')).not.toThrow();
  });

  describe('markers', () => {
    const violet = penColors[3].color;

    /**
     * `rules` lists the layer stylesheet's rules as selector and
     * declarations, flattening media blocks, for what jsdom cannot
     * cascade: a shadow root's own sheet, and :hover or :focus-visible.
     */
    function rules() {
      const style = document.createElement('style');
      style.textContent = layerStyles;
      document.head.append(style);
      const sheet = style.sheet!;
      const out: Array<{ selector: string; style: CSSStyleDeclaration }> = [];
      const walk = (list: CSSRuleList) => {
        for (const rule of [...list]) {
          const r = rule as CSSStyleRule & { cssRules?: CSSRuleList };
          if (r.selectorText) {
            out.push({
              selector: r.selectorText.replace(/\s+/g, ' '),
              style: r.style,
            });
          }
          if (r.cssRules) walk(r.cssRules);
        }
      };
      walk(sheet.cssRules);
      style.remove();
      return out;
    }

    it('fills a marker with its first stroke’s color, not the author’s', () => {
      const { layer, $ } = make();
      // Ada is sky; her sketch is violet, then coral.
      layer.setNotes(
        notesOf({
          color: sky,
          strokes: [
            { ...stroke([10000, 10000, 20000, 20000]), color: violet },
            stroke([30000, 30000, 40000, 40000]),
          ],
        }),
      );
      const marker = $<HTMLButtonElement>('.marker');
      expect(marker.style.getPropertyValue('--c')).toBe(violet);
      expect(marker.style.getPropertyValue('--t')).toBe(textOn(violet));
      // Authorship stays in the label.
      expect(marker.getAttribute('aria-label')).toContain('by Ada');
    });

    it('keeps the author’s color on a text-only pin', () => {
      const { layer, $ } = make();
      layer.setNotes(notesOf({ color: sky, strokes: [] }));
      const marker = $<HTMLButtonElement>('.marker');
      expect(marker.style.getPropertyValue('--c')).toBe(sky);
      expect(marker.style.getPropertyValue('--t')).toBe(textOn(sky));
    });

    it('follows the first stroke when the note changes', () => {
      const { layer, $ } = make();
      layer.setNotes(notesOf({ color: sky, strokes: [] }));
      const marker = $<HTMLButtonElement>('.marker');
      expect(marker.style.getPropertyValue('--c')).toBe(sky);
      layer.setNotes(notesOf({ color: sky }));
      expect(marker.style.getPropertyValue('--c')).toBe(coral);
    });

    it('collapses a resolved marker to a 12px hollow dot', () => {
      const collapsed = rules().find(
        ({ selector }) =>
          selector.includes('.marker.resolved') && selector.includes(':not('),
      );
      expect(collapsed).toBeDefined();
      const { style, selector } = collapsed!;
      // Open it and the dot is a full marker: hover, keyboard focus and
      // the open card each take the dot's rule off.
      for (const state of [
        ':hover',
        ':focus-visible',
        "[aria-expanded='true']",
      ]) {
        expect(selector).toContain(state);
      }
      expect(style.width).toBe('12px');
      expect(style.height).toBe('12px');
      expect(style.background || style.backgroundColor).toBe('transparent');
      expect(style.color).toBe('transparent');
      expect(style.border).toContain('2px solid');
      expect(style.border).toContain('var(--c)');
    });

    it('animates the dot over 160ms on the house ease, and not under reduced motion', () => {
      const all = rules();
      const marker = all.find(({ selector }) => selector === '.marker');
      const transition = marker!.style.transition;
      for (const property of ['width', 'height', 'transform']) {
        expect(transition).toMatch(
          new RegExp(`${property} 160ms var\\(--ease\\)`),
        );
      }
      // The reduced-motion block takes every transition off, over any
      // rule's own.
      const calm = all.find(
        ({ selector, style }) =>
          selector === '*, *::before, *::after' &&
          style.getPropertyValue('transition') === 'none',
      );
      expect(calm).toBeDefined();
      expect(layerStyles).toMatch(
        /prefers-reduced-motion: reduce\)[^@]*transition: none !important/,
      );
    });

    it('keeps a resolved marker a labeled button the keyboard reaches', () => {
      const root = {} as AnnotationsRoot;
      addNote(root, note({ id: 'a', name: 'Ana', text: 'Fix this' }));
      setResolved(root, 'a', true);
      const { layer, shadow, $ } = make();
      layer.setNotes(readNotes(root, 'me'));
      const marker = $<HTMLButtonElement>('.marker');
      expect(marker.classList.contains('resolved')).toBe(true);
      expect(marker.tagName).toBe('BUTTON');
      expect(marker.tabIndex).toBe(0);
      expect(marker.getAttribute('aria-label')).toBe(
        'Note 1 by Ana, resolved: Fix this',
      );
      // Its number stays in the DOM for the card, the dot only hides it.
      expect(marker.textContent).toBe('1');
      marker.focus();
      expect(shadow.activeElement).toBe(marker);
    });

    it('opens a resolved marker at full size with its card', () => {
      const root = {} as AnnotationsRoot;
      addNote(root, note({ id: 'a' }));
      setResolved(root, 'a', true);
      const { layer, $ } = make();
      layer.setNotes(readNotes(root, 'me'));
      const marker = $<HTMLButtonElement>('.marker');
      expect(marker.getAttribute('aria-expanded')).toBe('false');
      marker.click();
      expect(marker.getAttribute('aria-expanded')).toBe('true');
      marker.click();
      expect(marker.getAttribute('aria-expanded')).toBe('false');
    });
  });
});
