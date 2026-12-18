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
import { AreaLayer } from '../area-layer';
import { el } from '../dom';
import { textOn } from '../presence/names';
import { AnchorWatch, findAnchor, resolveAnchor, spotIn } from './anchor';
import { ComposeCard, composing, NoteCard } from './card';
import { layerStyles } from './layer-styles';
import {
  type Anchor,
  anchorOf,
  boundsOf,
  type Bounds,
  type Draft,
  drift,
  driftLimit,
  encodeDraft,
  type SentDraft,
  fromUnit,
  maxPoints,
  maxStrokes,
  type NoteView,
  type Stroke,
  textMax,
  toUnit,
  type Visitor,
} from './model';
import { defaultPen, type Pen } from './pens';
import {
  type Box,
  drawStroke,
  type Timeline,
  timelineOf,
  touchesStroke,
} from './sketch';

// The whole lazy chunk: the element loads it once and reaches the model
// through it, so a page without annotations never downloads either.
export {
  addNote,
  addReply,
  readNotes,
  readVisitor,
  removeNote,
  setResolved,
  StrokeCache,
} from './model';

// A draft goes to presence at most this often (ms), like presence ink.
const sendInterval = 80;
// Points closer than this (px) to the last one are skipped.
const pointSpacing = 2;
// A press that moves less than this (px) is a click: a pin, not a stroke.
const clickSlop = 4;
// A finger rolls more than a mouse does: its tap may move this far (px).
const touchSlop = 10;
// The eraser takes strokes this close (px) to the pointer.
const eraserReach = 8;
// Arrow keys move the keyboard pin this far (px), Shift five times as far.
const keyStep = 10;
// A second Escape within this long (ms) discards a draft with work in it.
const armedFor = 4000;
// Below this viewport width, cards dock to the bottom of the screen.
export const dockWidth = 560;
// A card opens this far (px) beside its marker.
const cardGap = 22;
// Space (px) kept around a sketch's box when a card or a scroll avoids it.
const sketchPad = 8;
// Space (px) kept between the viewport's edges and a card or a tag.
const edge = 8;
// How far (px) right of its anchor a peer's "is annotating" tag starts.
const tagGap = 10;
// A sketch's marker sits this far (px) outside its box's top-right corner.
const sketchOffset = 12;
// Half a marker (px): markers are kept this far inside the area.
const markerRadius = 14;
// While `area` matches nothing, it is looked up again after this long
// (ms), doubling up to `areaRetryMax`.
const areaRetryFirst = 300;
const areaRetryMax = 5000;

/**
 * `PostInput` is a note the visitor posts from the compose card.
 */
export type PostInput = {
  name: string;
  text: string;
  x: number;
  y: number;
  w: number;
  // The element the note's spot was on, when there was one.
  anchor?: Anchor;
  strokes: Array<Stroke>;
};

export type LayerOptions = {
  // Finds the element notes are pinned over, or undefined while it is not
  // on the page.
  area: () => Element | undefined;
  // The widget's element: pointer events over it pass through the capture
  // layer, so its toggles work while annotating.
  strip: Element;
  // The strip's boxes on screen, when it draws outside its element (the
  // pen popover hangs below it); the element's box by default. Annotate
  // mode cuts them out of the capture layer, and cards keep off them.
  stripBoxes?: () => Array<{
    left: number;
    top: number;
    right: number;
    bottom: number;
  }>;
  // Whether drags draw when the layer starts: a fine pointer. Without one,
  // annotate mode takes a tap as a pin and leaves drags to scroll the page,
  // until the widget turns drawing on with `setDrawing`.
  canDraw: boolean;
  sendDraft: (draft: SentDraft) => void;
  post: (input: PostInput) => boolean;
  reply: (noteId: string, text: string, name: string) => boolean;
  resolve: (noteId: string, resolved: boolean) => boolean;
  remove: (noteId: string) => boolean;
  // The name saved in this browser ('' before the first post) and the
  // visitor's random one.
  names: () => { saved: string; fallback: string };
  // The layer left annotate mode: Escape with no draft.
  onAnnotateEnd: () => void;
  // The visitor started a stroke or dropped a pin while annotating.
  onMark?: () => void;
  // Moves focus to the widget's strip, when what held it went away.
  focusStrip: () => void;
  say: (text: string) => void;
};

type Live = {
  stroke: Stroke;
  pointerId: number;
  last: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  moved: boolean;
  // How far the press may move and still be a click (px), and whether it
  // is a finger's.
  slop: number;
  touch: boolean;
};

// A press in pin-only mode: a tap, unless it moves or the page scrolls.
type Tap = { pointerId: number; x: number; y: number; slop: number };

type Marker = { li: HTMLLIElement; button: HTMLButtonElement };

/**
 * `Frame` is the box, in area pixels, that a note's `scale` units map onto.
 * The area's own box is the frame of a note at its fractions of the area.
 */
type Frame = { left: number; top: number; width: number; height: number };

/**
 * `Placement` is where a note lands now, in area pixels: its spot (`x`,
 * `y`) and the frame its sketch is drawn in. A note that found its anchored
 * element is `anchored`, in place by construction: its spot is on the
 * element, and its sketch keeps the size it was drawn at, moved so its spot
 * is there. One that did not, or has none, stays at its fractions of the
 * area, which drift with the area's width.
 */
type Placement = {
  x: number;
  y: number;
  frame: Frame;
  anchored: boolean;
  element?: Element;
};

/**
 * `AnnotationsLayer` draws the notes over `area` and lets the visitor add
 * one. It lives in a host on `document.body` (see `AreaLayer`):
 *
 * - a canvas fixed to the viewport for every sketch, sized only while
 *   there is one to draw, since a canvas as tall as a long page would cost
 *   hundreds of megabytes;
 * - numbered marker buttons in a list, in note order, placed at each
 *   note's anchor, and a dashed one for the visitor's unposted pin;
 * - while annotating, a capture layer over the area that takes the pen
 *   (or, without a fine pointer, a tap as a pin), lets the widget's strip
 *   through, and takes arrow keys and Enter to drop a pin from the
 *   keyboard;
 * - the note card and the compose card, non-modal dialogs.
 *
 * One animation loop places the host, sends the draft, runs the replay
 * and redraws the canvas, and stops when nothing changes.
 */
export class AnnotationsLayer {
  private readonly options: LayerOptions;
  private readonly layer: AreaLayer;
  private readonly root: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly capture: HTMLElement;
  private readonly crosshair: HTMLElement;
  private readonly list: HTMLOListElement;
  private readonly pending: HTMLElement;
  private readonly noteCard: NoteCard;
  private readonly compose: ComposeCard;

  private notes: Array<NoteView> = [];
  private byId = new Map<string, NoteView>();
  // A posted sketch never changes, and the stroke cache hands back the
  // same array for it, so its box is measured once.
  private bounds = new WeakMap<Array<Stroke>, Bounds | undefined>();
  // Where each note lands, worked out once per placed frame.
  private placements = new Map<string, Placement>();
  private readonly anchors: AnchorWatch;
  // The element each anchored note's selector found, kept until an element
  // is added or removed inside the area, so a scroll frame only reads boxes.
  private found = new Map<string, { key: string; element: Element }>();
  private foundArea?: Element;
  // The draft's anchor, taken while its spot was on screen.
  private draftAnchor?: { x: number; y: number; anchor?: Anchor };
  private markers = new Map<string, Marker>();
  private visitors: Array<{ clientID: string; visitor: Visitor }> = [];
  private tags = new Map<string, HTMLElement>();
  private shown = true;
  private annotating = false;
  private pen: Pen = defaultPen;
  // Whether drags draw; else a tap pins and a drag scrolls the page.
  private drawing: boolean;
  private draft?: Draft;
  private live?: Live;
  private tap?: Tap;
  // The fingers down on the capture surface: a second one is a pinch or a
  // palm, not a pen.
  private fingers = new Set<number>();
  // Strokes taken off the draft by undo, the last one on top, for redo.
  private undone: Array<Stroke> = [];
  // What the visitor changed last, so Cmd+Z in the note's text field
  // undoes typing there and a stroke after drawing.
  private lastEdit: 'stroke' | 'text' = 'stroke';
  private armed = false;
  private armTimer?: ReturnType<typeof setTimeout>;
  private erasing?: number;
  private lastEnd = 0;
  private draftDirty = false;
  private sentAt = -Infinity;
  private fullSaid = false;
  private openId?: string;
  private replay?: { id: string; timeline: Timeline; start: number; t: number };
  private reducedMotion: boolean;
  private motion?: MediaQueryList;
  private keyPin?: { x: number; y: number };
  private passing = false;
  private frame = 0;
  private placeQueued = true;
  private canvasDirty = true;
  private areaRetry?: ReturnType<typeof setTimeout>;
  private areaRetryMs = areaRetryFirst;
  private destroyed = false;

  constructor(options: LayerOptions) {
    this.options = options;
    this.drawing = options.canDraw;
    this.motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    this.reducedMotion = !!this.motion?.matches;
    // Elements added or removed under the area, or anchored ones resized:
    // every note is placed again next frame, and the canvas is redrawn when
    // a sketch moved.
    this.anchors = new AnchorWatch(() => {
      this.found.clear();
      this.queuePlace();
    }, this.queuePlace);
    this.layer = new AreaLayer({
      tag: 'yorkie-annotations-layer',
      styles: layerStyles,
      area: options.area,
      strip: options.strip,
      onQueue: this.queuePlace,
    });
    this.root = el('div', 'root');
    this.canvas = el('canvas');
    this.canvas.setAttribute('aria-hidden', 'true');
    this.capture = el('div', 'capture');
    this.capture.setAttribute('role', 'application');
    this.capture.setAttribute('aria-roledescription', 'note position');
    this.capture.setAttribute(
      'aria-label',
      'Where to pin a note. Arrow keys move the pin, Enter drops it, Escape stops annotating.',
    );
    this.capture.tabIndex = -1;
    this.crosshair = el('span', 'crosshair');
    this.crosshair.hidden = true;
    this.capture.append(this.crosshair);
    this.list = el('ol', 'markers');
    this.list.setAttribute('aria-label', 'Notes on this page');
    // The unposted pin: announced when dropped, and the compose card is
    // its dialog, so it is drawn only.
    this.pending = el('span', 'pending');
    this.pending.setAttribute('aria-hidden', 'true');
    this.pending.hidden = true;
    this.noteCard = new NoteCard({
      close: () => this.closeCard(true),
      replay: (play) => this.setReplay(play),
      resolve: (resolved) => this.resolve(resolved),
      remove: () => this.remove(),
      reply: (text, name) =>
        this.openId ? this.options.reply(this.openId, text, name) : false,
      step: (direction) => {
        if (!this.openNext(direction)) this.options.say('No other open notes.');
      },
      names: () => this.options.names(),
      say: (text) => this.options.say(text),
    });
    this.noteCard.el.id = 'note-card';
    this.compose = new ComposeCard({
      post: (name, text) => this.post(name, text),
      discard: () => this.discard(true),
    });
    this.compose.el.addEventListener('input', () => (this.lastEdit = 'text'));
    this.root.classList.toggle('pins', !this.drawing);
    this.root.append(
      this.canvas,
      this.capture,
      this.list,
      this.pending,
      this.noteCard.el,
      this.compose.el,
    );
    this.layer.shadow.append(this.root);

    window.addEventListener('resize', this.onResize);
    window.addEventListener('scroll', this.onScroll, {
      capture: true,
      passive: true,
    });
    window.addEventListener('pointerup', this.onUp, true);
    window.addEventListener('blur', this.onBlur);
    this.motion?.addEventListener?.('change', this.onMotion);
    document.addEventListener('keydown', this.onKey);
    document.addEventListener('pointerdown', this.onAnyDown, true);
    document.addEventListener('pointermove', this.onHover, {
      capture: true,
      passive: true,
    });
    this.capture.addEventListener('pointerdown', this.onDown);
    this.capture.addEventListener('pointermove', this.onMove);
    this.capture.addEventListener('pointerup', this.onUp);
    this.capture.addEventListener('pointercancel', this.onUp);
    this.capture.addEventListener('lostpointercapture', this.onUp);
    this.capture.addEventListener('keydown', this.onCaptureKey);
    this.capture.addEventListener('focus', this.onCaptureFocus);
    this.capture.addEventListener('blur', () => (this.crosshair.hidden = true));
    this.kick();
  }

  /**
   * `host` is the layer's element on the page.
   */
  get host(): HTMLElement {
    return this.layer.host;
  }

  /**
   * `setNotes` takes the notes, read through `readNotes`, and redraws.
   */
  setNotes(notes: Array<NoteView>): void {
    if (this.destroyed) return;
    this.notes = notes;
    this.byId = new Map(notes.map((n) => [n.id, n]));
    this.refreshPlacements();
    for (const note of notes) {
      if (!this.bounds.has(note.strokes)) {
        this.bounds.set(note.strokes, boundsOf(note.strokes));
      }
    }
    this.renderMarkers();
    if (this.openId) {
      const open = this.byId.get(this.openId);
      if (open) {
        this.showCard(open);
      } else {
        this.closeCard(false);
        this.options.say('The note was deleted.');
      }
    }
    this.canvasDirty = true;
    this.kick();
  }

  /**
   * `setVisitors` takes the other visitors, read through `readVisitor`,
   * and draws the notes they are sketching now.
   */
  setVisitors(visitors: Array<{ clientID: string; visitor: Visitor }>): void {
    if (this.destroyed) return;
    this.visitors = visitors;
    const seen = new Set<string>();
    for (const { clientID, visitor } of visitors) {
      if (!visitor.draft) continue;
      seen.add(clientID);
      let tag = this.tags.get(clientID);
      if (!tag) {
        tag = el('span', 'tag');
        tag.setAttribute('aria-hidden', 'true');
        this.tags.set(clientID, tag);
        this.root.insertBefore(tag, this.noteCard.el);
      }
      tag.textContent = `${visitor.name} is annotating`;
      tag.style.setProperty('--c', visitor.color);
      tag.style.setProperty('--t', textOn(visitor.color));
    }
    for (const [id, tag] of this.tags) {
      if (seen.has(id)) continue;
      tag.remove();
      this.tags.delete(id);
    }
    this.placeTags();
    this.canvasDirty = true;
    this.kick();
  }

  /**
   * `setShown` shows or hides every note and peers' sketches. The
   * visitor's own draft stays.
   */
  setShown(shown: boolean): void {
    this.shown = shown;
    this.root.classList.toggle('hide-notes', !shown);
    if (!shown && this.openId) this.closeCard(false);
    this.canvasDirty = true;
    this.kick();
  }

  /**
   * `setAnnotating` turns the capture layer on or off. With `focus`, it
   * takes keyboard focus for the keyboard pin. Without a fine pointer it
   * takes taps as pins only.
   */
  setAnnotating(annotating: boolean, focus = false): void {
    if (annotating !== this.annotating) {
      this.annotating = annotating;
      this.root.classList.toggle('annotating', annotating);
      this.capture.tabIndex = annotating ? 0 : -1;
      // The strip and what hangs below it are cut out only while
      // annotating: place the cut next frame.
      this.queuePlace();
      if (!annotating) {
        this.endStroke();
        this.erasing = undefined;
        this.tap = undefined;
        this.fingers.clear();
        // The next time starts from the middle of the screen again.
        this.keyPin = undefined;
        this.setPassing(false);
      }
    }
    if (annotating && focus) this.capture.focus({ preventScroll: true });
  }

  /**
   * `setDrawing` turns drawing on or off for a finger: on, a drag draws and
   * a tap pins; off, a tap pins and a drag scrolls the page. The capture
   * surface takes the drag away from the page (`touch-action: none`) only
   * while drawing.
   */
  setDrawing(drawing: boolean): void {
    if (drawing === this.drawing) return;
    this.drawing = drawing;
    this.root.classList.toggle('pins', !drawing);
    // A press under way belongs to the mode it began in.
    this.endStroke();
    this.erasing = undefined;
    this.tap = undefined;
  }

  /**
   * `setPen` picks what the next stroke draws with.
   */
  setPen(pen: Pen): void {
    this.pen = pen;
    this.root.classList.toggle('eraser', pen.tool === 'eraser');
  }

  /**
   * `setTheme` copies the widget's board tokens, so a host's theme on the
   * widget reaches the cards.
   */
  setTheme(vars: Record<string, string>): void {
    for (const [name, value] of Object.entries(vars)) {
      if (value) this.root.style.setProperty(name, value);
    }
  }

  /**
   * `refreshArea` looks `area` up again, after its selector changed.
   */
  refreshArea(): void {
    this.layer.currentArea(true);
    this.queuePlace();
  }

  /**
   * `encodedDraft` is the draft as presence carries it, or null.
   */
  encodedDraft(): SentDraft {
    const draft = this.currentDraft();
    return draft ? encodeDraft(draft) : null;
  }

  /**
   * `restore` puts a note the server refused back as the draft, with its
   * text in the compose card, and reports whether it did: a draft the
   * visitor is drawing now is never overwritten.
   */
  restore(input: PostInput): boolean {
    if (this.draft || this.live) return false;
    this.draft = { x: input.x, y: input.y, strokes: input.strokes };
    this.draftAnchor = { x: input.x, y: input.y, anchor: input.anchor };
    this.undone = [];
    this.draftDirty = true;
    this.openCompose(false);
    if (!this.compose.text) this.compose.text = input.text;
    this.placePending();
    this.canvasDirty = true;
    this.kick();
    return true;
  }

  /**
   * `openNext` opens the next open note after the one shown, or with -1
   * the one before, in number order and round from the end, scrolls it
   * into view and focuses its card. It reports false when there is no
   * open note, or while notes are hidden.
   */
  openNext(direction: 1 | -1): boolean {
    if (this.destroyed || !this.shown) return false;
    const open = this.notes.filter((note) => !note.resolved);
    if (open.length === 0) return false;
    const from = this.openId ? this.byId.get(this.openId)?.number : undefined;
    let next: NoteView | undefined;
    if (from === undefined) {
      next = direction === 1 ? open[0] : open[open.length - 1];
    } else if (direction === 1) {
      next = open.find((note) => note.number > from) ?? open[0];
    } else {
      next =
        [...open].reverse().find((note) => note.number < from) ?? open.at(-1);
    }
    if (!next) return false;
    this.openCard(next.id, true, true);
    return true;
  }

  /**
   * `destroy` removes the layer and every listener.
   */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    cancelAnimationFrame(this.frame);
    clearTimeout(this.areaRetry);
    clearTimeout(this.armTimer);
    this.anchors.destroy();
    this.found.clear();
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('scroll', this.onScroll, true);
    window.removeEventListener('pointerup', this.onUp, true);
    window.removeEventListener('blur', this.onBlur);
    this.motion?.removeEventListener?.('change', this.onMotion);
    document.removeEventListener('keydown', this.onKey);
    document.removeEventListener('pointerdown', this.onAnyDown, true);
    document.removeEventListener('pointermove', this.onHover, true);
    this.noteCard.hide();
    this.layer.destroy();
  }

  // --- Markers and cards ---------------------------------------------

  private renderMarkers(): void {
    // Stale markers go first: moving a focused marker past them to reorder
    // the list would drop its focus.
    const seen = new Set(this.notes.map((note) => note.id));
    for (const [id, marker] of this.markers) {
      if (seen.has(id)) continue;
      const focused = marker.li.contains(this.layer.shadow.activeElement);
      marker.li.remove();
      this.markers.delete(id);
      if (focused) this.options.focusStrip();
    }
    this.notes.forEach((note, index) => {
      let marker = this.markers.get(note.id);
      if (!marker) {
        const li = el('li');
        const button = el('button', 'marker');
        button.type = 'button';
        button.setAttribute('aria-controls', 'note-card');
        button.addEventListener('click', (event) => {
          if (this.openId === note.id) this.closeCard(false);
          else this.openCard(note.id, event.detail === 0);
        });
        li.append(button);
        marker = { li, button };
        this.markers.set(note.id, marker);
      }
      const { li, button } = marker;
      const replies = note.replies.length + note.earlier;
      button.replaceChildren(String(note.number));
      if (replies > 0) {
        const badge = el(
          'span',
          'badge',
          replies > 99 ? '99+' : String(replies),
        );
        badge.setAttribute('aria-hidden', 'true');
        button.append(badge);
      }
      // A marker wears its sketch's color, the first stroke's, so the two
      // read as one object; a pin with no sketch keeps its author's.
      const fill = note.strokes[0]?.color ?? note.color;
      button.style.setProperty('--c', fill);
      button.style.setProperty('--t', textOn(fill));
      button.classList.toggle('resolved', note.resolved);
      button.setAttribute('aria-expanded', String(this.openId === note.id));
      const excerpt = note.text
        ? `: ${[...note.text].slice(0, 80).join('')}`
        : ', a sketch';
      const count =
        replies === 0
          ? ''
          : `, ${replies} ${replies === 1 ? 'reply' : 'replies'}`;
      button.setAttribute(
        'aria-label',
        `Note ${note.number} by ${note.name}${note.resolved ? ', resolved' : ''}${count}${excerpt}`,
      );
      button.title = note.text
        ? [...note.text].slice(0, 120).join('')
        : `Sketch by ${note.name}`;
      const at = this.list.children[index];
      if (at !== li) this.list.insertBefore(li, at ?? null);
    });
    this.placeMarkers();
  }

  /**
   * `markerPoint` is where a marker sits for a spot (`x`, `y`) in `scale`
   * units, in area pixels: at the spot, or beside a sketch's box, kept
   * inside the area.
   */
  private markerPoint(x: number, y: number, sketch: boolean) {
    const { width, height } = this.layer;
    return this.markerAt(fromUnit(x, width), fromUnit(y, height), sketch);
  }

  /**
   * `notePoint` is where a note's marker sits: at its anchored element's
   * spot while it is found, else at its fractions of the area.
   */
  private notePoint(note: NoteView) {
    const { x, y } = this.placementOf(note);
    return this.markerAt(x, y, note.strokes.length > 0);
  }

  /**
   * `markerAt` keeps a marker for the spot (`x`, `y`), in area pixels,
   * inside the area.
   */
  private markerAt(x: number, y: number, sketch: boolean) {
    const { width, height } = this.layer;
    let px = x + (sketch ? sketchOffset : 0);
    let py = y - (sketch ? sketchOffset : 0);
    px = Math.min(
      Math.max(px, markerRadius),
      Math.max(markerRadius, width - markerRadius),
    );
    py = Math.min(
      Math.max(py, markerRadius),
      Math.max(markerRadius, height - markerRadius),
    );
    return { x: px, y: py };
  }

  private placeMarkers(): void {
    const width = this.layer.width;
    this.list.hidden = !(width > 0);
    for (const note of this.notes) {
      const marker = this.markers.get(note.id);
      if (!marker) continue;
      const at = this.notePoint(note);
      marker.li.style.transform = `translate(${at.x}px, ${at.y}px)`;
      marker.button.classList.toggle('drift', this.drifts(note));
    }
    this.placePending();
    this.placeTags();
    this.placeCards();
  }

  /**
   * `placementOf` is where `note` lands in this frame: on its anchored
   * element's spot while the selector finds an element with a box inside
   * the area, else at its fractions of the area.
   */
  private placementOf(note: NoteView): Placement {
    let placed = this.placements.get(note.id);
    if (!placed) {
      placed = this.placeNote(note, this.layer.rect());
      this.placements.set(note.id, placed);
    }
    return placed;
  }

  private placeNote(
    note: NoteView,
    rect: { left: number; top: number },
  ): Placement {
    const { width, height } = this.layer;
    const area = this.layer.area;
    const found =
      note.anchor && width > 0 && area?.isConnected
        ? this.resolveFor(note.id, note.anchor, area)
        : undefined;
    if (!found) {
      const frame = { left: 0, top: 0, width, height };
      return {
        x: fromUnit(note.x, width),
        y: fromUnit(note.y, height),
        frame,
        anchored: false,
      };
    }
    const at = { x: found.x - rect.left, y: found.y - rect.top };
    // The sketch is translated, never scaled: drawn in the size the area
    // had when it was posted, which the note and its anchor kept, with its
    // spot moved onto the element's. A note without them is drawn at the
    // area's scale, as an unanchored one is.
    const drawn = {
      width: note.w > 0 && note.anchor?.h ? note.w : width,
      height: note.w > 0 && note.anchor?.h ? note.anchor.h : height,
    };
    return {
      ...at,
      frame: {
        left: at.x - fromUnit(note.x, drawn.width),
        top: at.y - fromUnit(note.y, drawn.height),
        ...drawn,
      },
      anchored: true,
      element: found.element,
    };
  }

  /**
   * `resolveFor` finds where note `id`'s anchor lands, looking its selector
   * up again only when nothing was kept for it: the area changed, an
   * element was added or removed inside it, or the kept one left it.
   */
  private resolveFor(id: string, anchor: Anchor, area: Element) {
    if (area !== this.foundArea) {
      this.found.clear();
      this.foundArea = area;
    }
    const key = `${anchor.sel}|${anchor.k ?? ''}`;
    const kept = this.found.get(id);
    if (
      kept &&
      kept.key === key &&
      kept.element.isConnected &&
      area.contains(kept.element)
    ) {
      return spotIn(kept.element, anchor);
    }
    const resolved = resolveAnchor(area, anchor);
    if (resolved) this.found.set(id, { key, element: resolved.element });
    else this.found.delete(id);
    return resolved;
  }

  /**
   * `refreshPlacements` works out every note's placement again, once per
   * placed frame, so the markers, cards and sketches of a frame agree. It
   * redraws the canvas when a sketch moved, and follows the anchored
   * elements for resizes.
   */
  private refreshPlacements(): void {
    const before = this.placements;
    const rect = this.layer.rect();
    this.placements = new Map();
    const elements = new Set<Element>();
    for (const note of this.notes) {
      const placed = this.placeNote(note, rect);
      this.placements.set(note.id, placed);
      if (placed.element) elements.add(placed.element);
      const was = before.get(note.id);
      if (
        note.strokes.length > 0 &&
        !(was && sameFrame(was.frame, placed.frame))
      ) {
        this.canvasDirty = true;
      }
    }
    this.anchors.update(this.layer.area, elements);
    // The open card says whether its note may not line up, which a note
    // that found or lost its element changes without the area resizing.
    const open = this.openId ? this.byId.get(this.openId) : undefined;
    const was = open ? before.get(open.id) : undefined;
    if (
      open &&
      was &&
      was.anchored !== this.placements.get(open.id)?.anchored
    ) {
      this.showCard(open);
    }
  }

  /**
   * `drifts` reports whether a note may not line up: it fell back to its
   * fractions of an area whose width is not the one it was drawn at. An
   * anchored note is in place by construction.
   */
  private drifts(note: NoteView): boolean {
    return (
      !this.placementOf(note).anchored &&
      drift(note.w, this.layer.width) > driftLimit
    );
  }

  /**
   * `pinAnchor` anchors a draft's spot to the page element under it, or is
   * undefined when there is none (the spot is off screen, or only the area
   * is there).
   */
  private pinAnchor(draft: Draft): Anchor | undefined {
    const area = this.layer.area;
    const rect = this.layer.rect();
    if (!area?.isConnected || !(rect.width > 0 && rect.height > 0)) {
      return undefined;
    }
    const found = findAnchor(
      area,
      rect.left + fromUnit(draft.x, rect.width),
      rect.top + fromUnit(draft.y, rect.height),
      [this.layer.host, this.options.strip],
    );
    // The area's height goes with the anchor, as its width goes with the
    // note, so a sketch keeps its size on a page that reflows.
    return found && { ...found, h: Math.round(rect.height) };
  }

  /**
   * `placePending` shows the dashed marker of an unposted pin at its spot,
   * so the visitor sees where the note goes before posting it. A sketch
   * shows itself.
   */
  private placePending(): void {
    // A stroke being drawn is never a pin.
    const draft = this.live ? undefined : this.draft;
    const pin = !!draft && draft.strokes.length === 0 && this.layer.width > 0;
    this.pending.hidden = !pin;
    if (!pin) return;
    const at = this.markerPoint(draft.x, draft.y, false);
    this.pending.style.transform = `translate(${at.x}px, ${at.y}px)`;
  }

  /**
   * `placeTags` puts each "is annotating" tag above and right of its
   * draft's anchor, kept inside the viewport: across always, and up and
   * down while the anchor is on screen, so a tag still follows a draft
   * scrolled away.
   */
  private placeTags(): void {
    const rect = this.layer.rect();
    const view = viewport();
    for (const { clientID, visitor } of this.visitors) {
      const tag = this.tags.get(clientID);
      if (!tag || !visitor.draft) continue;
      const { x, y } = visitor.draft;
      const at = this.markerPoint(x, y, visitor.draft.strokes.length > 0);
      const width = tag.offsetWidth;
      const height = tag.offsetHeight;
      const left = clamp(
        at.x + tagGap,
        edge - rect.left,
        view.width - edge - rect.left - width,
      );
      let top = at.y - height;
      const anchorY = rect.top + at.y;
      if (anchorY >= 0 && anchorY <= view.height) {
        top = clamp(
          top,
          edge - rect.top,
          view.height - edge - rect.top - height,
        );
      }
      tag.style.left = `${left}px`;
      tag.style.top = `${top}px`;
    }
  }

  /**
   * `openCard` opens a note's card. With `scroll`, the note is brought on
   * screen too; otherwise only a sketch under a docked card is revealed.
   */
  private openCard(id: string, focus: boolean, scroll = false): void {
    const note = this.byId.get(id);
    if (!note) return;
    if (this.openId && this.openId !== id) {
      this.markers
        .get(this.openId)
        ?.button.setAttribute('aria-expanded', 'false');
    }
    this.openId = id;
    this.replay = undefined;
    this.markers.get(id)?.button.setAttribute('aria-expanded', 'true');
    this.showCard(note);
    this.placeCards();
    if (scroll) this.scrollToNote(note);
    else this.revealSketch(note);
    this.canvasDirty = true;
    this.kick();
    // A dialog takes focus when it opens; a pointer click leaves the
    // marker focused for a second click to close.
    if (focus) this.noteCard.el.focus({ preventScroll: true });
  }

  /**
   * `sketchBox` is the box around `strokes` in area pixels, padded, or
   * undefined for a pin. The strokes are in the area's frame, unless the
   * sketch of an anchored note is drawn in its own.
   */
  private sketchBox(strokes: Array<Stroke>, frame?: Frame): Bounds | undefined {
    const units = this.bounds.get(strokes) ?? boundsOf(strokes);
    if (!units) return undefined;
    const { left, top, width, height } = frame ?? {
      left: 0,
      top: 0,
      width: this.layer.width,
      height: this.layer.height,
    };
    return {
      minX: left + fromUnit(units.minX, width) - sketchPad,
      minY: top + fromUnit(units.minY, height) - sketchPad,
      maxX: left + fromUnit(units.maxX, width) + sketchPad,
      maxY: top + fromUnit(units.maxY, height) + sketchPad,
    };
  }

  /**
   * `noteBox` is `sketchBox` of a posted note, where it is placed now.
   */
  private noteBox(note: NoteView): Bounds | undefined {
    return this.sketchBox(note.strokes, this.placementOf(note).frame);
  }

  /**
   * `revealSketch` scrolls a sketch that a docked card covers up into the
   * space above the card, as far as the page scrolls and without moving
   * the sketch's top off screen. What it cannot reveal, the card's shrink
   * during replay does.
   */
  private revealSketch(note: NoteView): void {
    const card = this.noteCard.el;
    if (card.hidden || !card.classList.contains('docked')) return;
    const box = this.noteBox(note);
    if (!box) return;
    const rect = this.layer.rect();
    const free = card.getBoundingClientRect().top - edge;
    const delta = Math.min(
      rect.top + box.maxY - free,
      rect.top + box.minY - edge,
    );
    if (!(delta > 0)) return;
    window.scrollBy({
      top: delta,
      behavior: this.reducedMotion ? 'auto' : 'smooth',
    });
  }

  /**
   * `scrollToNote` scrolls a note's marker and sketch into the middle of
   * the space its card leaves free, keeping its top on screen, unless it
   * is on screen already.
   */
  private scrollToNote(note: NoteView): void {
    const rect = this.layer.rect();
    const at = this.notePoint(note);
    const box = this.noteBox(note);
    const top = rect.top + Math.min(at.y - markerRadius, box?.minY ?? Infinity);
    const bottom =
      rect.top + Math.max(at.y + markerRadius, box?.maxY ?? -Infinity);
    const card = this.noteCard.el;
    const freeTop = edge;
    const freeBottom = card.classList.contains('docked')
      ? card.getBoundingClientRect().top - edge
      : viewport().height - edge;
    if (top >= freeTop && bottom <= freeBottom) return;
    const delta = Math.min(
      (top + bottom) / 2 - (freeTop + freeBottom) / 2,
      top - freeTop,
    );
    window.scrollBy({
      top: delta,
      behavior: this.reducedMotion ? 'auto' : 'smooth',
    });
  }

  private showCard(note: NoteView): void {
    const width = this.layer.width;
    const open = this.notes.filter((n) => !n.resolved);
    this.noteCard.show(note, {
      playing: this.replay?.id === note.id,
      canReplay: note.strokes.length > 0 && !this.reducedMotion,
      drift: this.drifts(note) ? { drawn: note.w, now: width } : undefined,
      // Its place among the open notes, from 1; 0 for a resolved note.
      position: {
        index: open.findIndex((n) => n.id === note.id) + 1,
        total: open.length,
      },
    });
  }

  /**
   * `closeCard` closes the note card, and with `refocus` moves focus back
   * to its marker.
   */
  private closeCard(refocus: boolean): void {
    const id = this.openId;
    if (!id) return;
    const inside = this.noteCard.el.contains(this.layer.shadow.activeElement);
    this.openId = undefined;
    this.replay = undefined;
    this.noteCard.hide();
    const marker = this.markers.get(id)?.button;
    marker?.setAttribute('aria-expanded', 'false');
    if (refocus || inside) {
      // A note deleted by someone else has no marker left to return to.
      if (marker) marker.focus({ preventScroll: true });
      else this.options.focusStrip();
    }
    this.canvasDirty = true;
    this.kick();
  }

  /**
   * `placeCards` puts each open card beside its anchor, flipped to the
   * other side when it would leave the viewport, or docked to the bottom
   * of a phone's screen.
   */
  private placeCards(): void {
    const docked = window.innerWidth < dockWidth;
    const rect = this.layer.rect();
    const note = this.openId ? this.byId.get(this.openId) : undefined;
    if (note) {
      const at = this.notePoint(note);
      const box = this.noteBox(note);
      this.placeCard(this.noteCard.el, at, box, rect, docked);
    }
    const draft = this.currentDraft();
    if (this.compose.isOpen && draft) {
      const at = this.markerPoint(draft.x, draft.y, draft.strokes.length > 0);
      const box = this.sketchBox(draft.strokes);
      this.placeCard(this.compose.el, at, box, rect, docked);
    }
  }

  /**
   * `placeCard` puts a card beside its marker, clear of its sketch's `box`
   * and of the widget's strip and pen popover: beside both, on the side
   * nearer the marker first (a sketch's marker sits at its top-right
   * corner), else above or below the sketch, the end nearer the marker
   * first. Only when none fits does it cover the sketch, and even then it
   * moves off the strip. All in area pixels, kept inside the viewport.
   */
  private placeCard(
    card: HTMLElement,
    at: { x: number; y: number },
    box: Bounds | undefined,
    rect: { left: number; top: number },
    docked: boolean,
  ): void {
    card.classList.toggle('docked', docked);
    if (docked) {
      card.style.left = '';
      card.style.top = '';
      return;
    }
    const view = viewport();
    const width = card.offsetWidth || 320;
    const height = card.offsetHeight;
    // The marker's own circle counts as part of what to keep clear.
    const keep = {
      minX: Math.min(at.x - markerRadius, box?.minX ?? Infinity),
      minY: Math.min(at.y - markerRadius, box?.minY ?? Infinity),
      maxX: Math.max(at.x + markerRadius, box?.maxX ?? -Infinity),
      maxY: Math.max(at.y + markerRadius, box?.maxY ?? -Infinity),
    };
    const minLeft = edge - rect.left;
    const maxLeft = view.width - edge - rect.left - width;
    const minTop = edge - rect.top;
    const maxTop = view.height - edge - rect.top - height;
    // Beside the sketch: kept inside the viewport, so a pin dropped near
    // the bottom does not open its card below the fold, but always level
    // with its marker, so it scrolls away with the marker instead of
    // jumping.
    let level = clamp(at.y - 16, minTop, maxTop);
    level = Math.min(at.y - 16, Math.max(level, at.y + 16 - height));
    const across = clamp(at.x + cardGap, minLeft, maxLeft);
    const right = keep.maxX + cardGap - markerRadius;
    const left = keep.minX - cardGap + markerRadius - width;
    const below = keep.maxY + sketchPad;
    const above = keep.minY - sketchPad - height;
    const sides = [
      { x: right, y: level, fits: right <= maxLeft },
      { x: left, y: level, fits: left >= minLeft },
    ];
    const ends = [
      { x: across, y: below, fits: below <= maxTop },
      { x: across, y: above, fits: above >= minTop },
    ];
    if (at.x < (keep.minX + keep.maxX) / 2) sides.reverse();
    if (at.y < (keep.minY + keep.maxY) / 2) ends.reverse();
    const strip = this.stripRects().map((r) => ({
      left: r.left - rect.left - edge,
      top: r.top - rect.top - edge,
      right: r.right - rect.left + edge,
      bottom: r.bottom - rect.top + edge,
    }));
    const covers = (x: number, y: number) =>
      strip.find(
        (r) =>
          x < r.right &&
          x + width > r.left &&
          y < r.bottom &&
          y + height > r.top,
      );
    let spot = [...sides, ...ends].find((p) => p.fits && !covers(p.x, p.y));
    if (!spot) {
      // Over the sketch, but moved below the strip, or above it.
      let y = level;
      const under = covers(across, y);
      if (under) {
        y = under.bottom <= maxTop ? under.bottom : under.top - height;
      }
      spot = { x: across, y, fits: true };
    }
    card.style.left = `${clamp(spot.x, minLeft, maxLeft)}px`;
    card.style.top = `${spot.y}px`;
  }

  private setReplay(play: boolean): void {
    const note = this.openId ? this.byId.get(this.openId) : undefined;
    if (!play || !note || note.strokes.length === 0 || this.reducedMotion) {
      this.replay = undefined;
      this.noteCard.setPlaying(false);
    } else {
      this.replay = {
        id: note.id,
        timeline: timelineOf(note.strokes),
        start: performance.now(),
        t: 0,
      };
      this.noteCard.setPlaying(true);
      this.revealSketch(note);
    }
    this.canvasDirty = true;
    this.kick();
  }

  private resolve(resolved: boolean): void {
    const id = this.openId;
    if (!id) return;
    if (!this.options.resolve(id, resolved)) {
      this.noteCard.setError('Couldn’t change the note. Try again.');
      return;
    }
    this.options.say(resolved ? 'Note resolved.' : 'Note reopened.');
  }

  private remove(): boolean {
    const id = this.openId;
    if (!id || !this.options.remove(id)) return false;
    this.closeCard(false);
    this.options.say('Note deleted.');
    this.options.focusStrip();
    return true;
  }

  // --- The draft -----------------------------------------------------

  /**
   * `currentDraft` is the draft with the stroke being drawn, if any.
   */
  private currentDraft(): Draft | undefined {
    const live = this.live?.stroke;
    if (!live) return this.draft;
    const strokes = [...(this.draft?.strokes ?? []), live];
    const anchor = anchorOf(strokes)!;
    return { x: anchor.x, y: anchor.y, strokes };
  }

  private pointCount(): number {
    let n = this.live ? this.live.stroke.points.length / 2 : 0;
    for (const s of this.draft?.strokes ?? []) n += s.points.length / 2;
    return n;
  }

  private full(): void {
    if (this.fullSaid) return;
    this.fullSaid = true;
    this.compose.setError(
      `A note holds ${maxStrokes} strokes and ${maxPoints} points at most. Post it, or erase some strokes.`,
    );
    this.options.say('This note is full.');
  }

  private changed(): void {
    this.draftDirty = true;
    this.canvasDirty = true;
    this.rememberAnchor();
    this.placePending();
    this.kick();
  }

  /**
   * `rememberAnchor` takes the draft's anchor when its spot moved, while
   * the spot is still on screen to be hit-tested; `post` uses it.
   */
  private rememberAnchor(): void {
    const draft = this.draft;
    if (!draft) {
      this.draftAnchor = undefined;
      return;
    }
    const kept = this.draftAnchor;
    if (kept?.anchor && kept.x === draft.x && kept.y === draft.y) return;
    this.draftAnchor = {
      x: draft.x,
      y: draft.y,
      anchor: this.pinAnchor(draft),
    };
  }

  /**
   * `setStrokes` replaces the draft's strokes. Taking the last one off
   * leaves a pin where the sketch was.
   */
  private setStrokes(strokes: Array<Stroke>): void {
    const draft = this.draft;
    if (!draft) return;
    const anchor = anchorOf(strokes) ?? { x: draft.x, y: draft.y };
    this.draft = { x: anchor.x, y: anchor.y, strokes };
    this.fullSaid = false;
    this.compose.setError('');
    this.changed();
  }

  /**
   * `openCompose` shows the compose card beside the draft and, with
   * `focus`, moves focus to its text.
   */
  private openCompose(focus: boolean): void {
    const wasOpen = this.compose.isOpen;
    const { saved, fallback } = this.options.names();
    this.compose.open(saved, fallback);
    this.placeCards();
    if (focus && !wasOpen) this.compose.focus();
  }

  private post(name: string, text: string): boolean {
    const draft = this.currentDraft();
    if (!draft) return false;
    if (text.length > textMax) {
      this.compose.setError(
        `Shorten your note to ${textMax} characters first.`,
      );
      return false;
    }
    if (draft.strokes.length === 0 && !text.trim()) {
      this.compose.setError('Write a note first.');
      this.compose.focus();
      return false;
    }
    // The spot may have scrolled off screen while the text was typed: the
    // anchor taken while it was on screen stands.
    const kept = this.draftAnchor;
    const anchor =
      (kept?.x === draft.x && kept.y === draft.y ? kept.anchor : undefined) ??
      this.pinAnchor(draft);
    const posted = this.options.post({
      name,
      text,
      x: draft.x,
      y: draft.y,
      w: Math.round(this.layer.width),
      ...(anchor ? { anchor } : {}),
      strokes: draft.strokes,
    });
    if (!posted) {
      this.compose.setError('Couldn’t post your note. Try again.');
      return false;
    }
    // The post cleared the draft from presence in the same update.
    const inside = this.compose.el.contains(this.layer.shadow.activeElement);
    this.draft = undefined;
    this.draftAnchor = undefined;
    this.live = undefined;
    this.undone = [];
    this.draftDirty = false;
    this.fullSaid = false;
    this.disarm();
    this.compose.close();
    this.placePending();
    this.canvasDirty = true;
    this.kick();
    // Annotate mode stays on with the same pen, ready for the next note.
    if (inside) this.refocus();
    return true;
  }

  /**
   * `discard` drops the draft and its compose card.
   */
  private discard(announce: boolean): void {
    if (!this.draft && !this.live) return;
    const inside = this.compose.el.contains(this.layer.shadow.activeElement);
    this.draft = undefined;
    this.draftAnchor = undefined;
    this.live = undefined;
    this.undone = [];
    this.erasing = undefined;
    this.fullSaid = false;
    this.disarm();
    this.compose.close();
    this.changed();
    if (announce) this.options.say('Note discarded.');
    if (inside) this.refocus();
  }

  /**
   * `refocus` moves focus off the closed compose card: to the page while
   * annotating, for the next pin, else to the strip.
   */
  private refocus(): void {
    if (this.annotating) this.capture.focus({ preventScroll: true });
    else this.options.focusStrip();
  }

  /**
   * `isEmpty` reports whether the draft holds no work: a pin with no text.
   */
  private isEmpty(): boolean {
    const draft = this.currentDraft();
    return !draft?.strokes.length && !this.compose.text.trim();
  }

  /**
   * `arm` makes the next Escape, within `armedFor`, discard the draft.
   */
  private arm(): void {
    this.armed = true;
    this.compose.setArmed(true);
    this.options.say('Press Esc again to discard the note.');
    clearTimeout(this.armTimer);
    this.armTimer = setTimeout(() => this.disarm(), armedFor);
  }

  private disarm(): void {
    clearTimeout(this.armTimer);
    if (!this.armed) return;
    this.armed = false;
    this.compose.setArmed(false);
  }

  /**
   * `undo` takes the draft's last stroke off, or with `redo` puts the
   * last one taken back, and reports whether there was one.
   */
  private undo(redo: boolean): boolean {
    const strokes = this.draft?.strokes ?? [];
    if (this.live) return false;
    if (redo) {
      const stroke = this.undone.pop();
      if (!stroke || !this.draft) return false;
      this.setStrokes([...strokes, stroke]);
      this.options.say('Stroke restored.');
    } else {
      if (strokes.length === 0) return false;
      this.undone.push(strokes[strokes.length - 1]);
      this.setStrokes(strokes.slice(0, -1));
      this.options.say('Stroke removed.');
    }
    this.lastEdit = 'stroke';
    return true;
  }

  // --- Pointer and keyboard ------------------------------------------

  /**
   * `overStrip` reports whether a point lies on the widget's own boxes.
   */
  private overStrip(x: number, y: number): boolean {
    return this.stripRects().some(
      (r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom,
    );
  }

  private stripRects() {
    return (
      this.options.stripBoxes?.() ?? [
        this.options.strip.getBoundingClientRect(),
      ]
    );
  }

  /**
   * `clipStrip` cuts the widget's own boxes, the strip and its pen row,
   * out of the capture surface while annotating, so wherever they sit over
   * `area` they take hover, focus and clicks natively, and
   * `elementFromPoint` finds them. The hover hand-off in `onHover` and
   * `onDown` covers the frame before the cut is placed.
   */
  private clipStrip(): void {
    const style = this.capture.style;
    if (!this.annotating) {
      style.removeProperty('--strip-holes');
      return;
    }
    const area = this.layer.rect();
    const { width, height } = this.layer;
    const holes: Array<string> = [];
    for (const r of this.stripRects()) {
      const left = Math.max(0, r.left - area.left);
      const top = Math.max(0, r.top - area.top);
      const right = Math.min(width, r.right - area.left);
      const bottom = Math.min(height, r.bottom - area.top);
      if (!(right > left && bottom > top)) continue;
      // Each hole is a second ring; even-odd filling leaves it out.
      holes.push(
        `${left}px ${top}px, ${right}px ${top}px, ${right}px ${bottom}px, ` +
          `${left}px ${bottom}px, ${left}px ${top}px, 0 0`,
      );
    }
    if (holes.length === 0) {
      style.removeProperty('--strip-holes');
    } else {
      style.setProperty(
        '--strip-holes',
        `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${holes.join(', ')})`,
      );
    }
  }

  private setPassing(passing: boolean): void {
    if (passing === this.passing) return;
    this.passing = passing;
    this.root.classList.toggle('pass', passing);
  }

  private onHover = (event: PointerEvent) => {
    if (this.annotating && !this.live && this.erasing === undefined) {
      this.setPassing(this.overStrip(event.clientX, event.clientY));
    }
  };

  // Any press is new input: an armed Escape no longer discards.
  private onAnyDown = () => this.disarm();

  /**
   * `areaPoint` is a pointer's position in area pixels, kept inside it.
   */
  private areaPoint(event: { clientX: number; clientY: number }) {
    const rect = this.layer.rect();
    return {
      x: Math.min(rect.width, Math.max(0, event.clientX - rect.left)),
      y: Math.min(rect.height, Math.max(0, event.clientY - rect.top)),
      width: rect.width,
      height: rect.height,
    };
  }

  /**
   * `secondFinger` notes a finger going down and tells whether it is not
   * the only one: a pinch or a palm. It cancels the stroke or tap a finger
   * had under way, and the fingers after it draw and pin nothing until all
   * are up. A pen's stroke goes on under a palm.
   */
  private secondFinger(event: PointerEvent): boolean {
    if (event.pointerType !== 'touch') return false;
    // The first finger of a gesture: ids still held are stale.
    if (event.isPrimary) this.fingers.clear();
    this.fingers.add(event.pointerId);
    if (this.fingers.size < 2) return false;
    this.tap = undefined;
    if (this.erasing !== undefined && this.fingers.has(this.erasing)) {
      this.erasing = undefined;
    }
    if (this.live && this.fingers.has(this.live.pointerId)) {
      this.live = undefined;
      this.changed();
    }
    return true;
  }

  private onDown = (event: PointerEvent) => {
    if (!this.annotating || event.button !== 0) return;
    if (this.secondFinger(event) || this.live) return;
    if (this.overStrip(event.clientX, event.clientY)) {
      // A press with no hover before it, such as a pen tap: pass the
      // following ones through, and hand this one to the toggle under it.
      event.preventDefault();
      this.setPassing(true);
      const root = this.options.strip.shadowRoot;
      const target = root?.elementFromPoint?.(event.clientX, event.clientY);
      target?.closest<HTMLElement>('button')?.click();
      return;
    }
    const at = this.areaPoint(event);
    if (!(at.width > 0)) return;
    // No compatibility mouse events: their mousedown would focus the
    // capture layer away from the compose card a tap opens.
    event.preventDefault();
    const touch = event.pointerType === 'touch';
    const slop = touch ? touchSlop : clickSlop;
    if (!this.drawing) {
      this.tap = { pointerId: event.pointerId, x: at.x, y: at.y, slop };
      return;
    }
    this.capture.setPointerCapture?.(event.pointerId);
    if (this.pen.tool === 'eraser') {
      this.erasing = event.pointerId;
      this.eraseAt(at.x, at.y);
      return;
    }
    if (
      (this.draft?.strokes.length ?? 0) >= maxStrokes ||
      this.pointCount() >= maxPoints
    ) {
      this.full();
      return;
    }
    const now = performance.now();
    const gap = this.draft?.strokes.length ? now - this.lastEnd : 0;
    this.live = {
      stroke: {
        color: this.pen.color,
        size: this.pen.size,
        points: [toUnit(at.x, at.width), toUnit(at.y, at.height)],
        dts: [Math.round(gap)],
      },
      pointerId: event.pointerId,
      last: now,
      startX: at.x,
      startY: at.y,
      lastX: at.x,
      lastY: at.y,
      moved: false,
      slop,
      touch,
    };
    this.changed();
    this.options.onMark?.();
  };

  private onMove = (event: PointerEvent) => {
    const tap = this.tap;
    if (tap?.pointerId === event.pointerId) {
      const at = this.areaPoint(event);
      if (Math.hypot(at.x - tap.x, at.y - tap.y) > tap.slop) {
        this.tap = undefined;
      }
      return;
    }
    if (this.erasing === event.pointerId) {
      const at = this.areaPoint(event);
      this.eraseAt(at.x, at.y);
      return;
    }
    const live = this.live;
    if (!live || live.pointerId !== event.pointerId) return;
    const coalesced = event.getCoalescedEvents?.() ?? [];
    const now = performance.now();
    for (const e of coalesced.length ? coalesced : [event]) {
      const at = this.areaPoint(e);
      if (Math.hypot(at.x - live.lastX, at.y - live.lastY) < pointSpacing) {
        continue;
      }
      if (Math.hypot(at.x - live.startX, at.y - live.startY) > live.slop) {
        live.moved = true;
      }
      if (this.pointCount() >= maxPoints) {
        this.full();
        break;
      }
      live.stroke.points.push(toUnit(at.x, at.width), toUnit(at.y, at.height));
      live.stroke.dts.push(Math.round(now - live.last));
      live.last = now;
      live.lastX = at.x;
      live.lastY = at.y;
    }
    this.changed();
  };

  private onUp = (event: Event) => {
    const { pointerId: id, pointerType } = event as PointerEvent;
    if (id !== undefined) this.fingers.delete(id);
    // A pen or a finger lifted off the strip is not hovering it any more.
    if (pointerType && pointerType !== 'mouse' && !this.live) {
      this.setPassing(false);
    }
    const tap = this.tap;
    if (tap && (id === undefined || id === tap.pointerId)) {
      this.tap = undefined;
      // A drag that scrolled the page ends in pointercancel: no pin.
      if (event.type === 'pointerup') this.dropTap(tap);
    }
    if (
      this.erasing !== undefined &&
      (id === undefined || id === this.erasing)
    ) {
      this.erasing = undefined;
    }
    if (!this.live || (id !== undefined && id !== this.live.pointerId)) return;
    if (event.type === 'pointercancel' && this.live.touch) {
      // The browser took the finger over, as for a system gesture: no
      // stroke, and no pin, from a touch that did not end.
      this.live = undefined;
      this.changed();
      return;
    }
    this.endStroke();
  };

  /**
   * `dropPin` makes the draft a pin at (`x`, `y`), in units, unless it is
   * a sketch: a pin on a sketch adds nothing.
   */
  private dropPin(x: number, y: number): void {
    if (this.draft?.strokes.length) return;
    this.draft = { x, y, strokes: [] };
    this.undone = [];
    this.changed();
    this.options.onMark?.();
  }

  private dropTap(tap: Tap): void {
    const { width, height } = this.layer;
    if (!this.annotating || !(width > 0)) return;
    this.dropPin(toUnit(tap.x, width), toUnit(tap.y, height));
    this.openCompose(true);
    this.options.say('Pin dropped. Write your note.');
  }

  private onBlur = () => {
    this.erasing = undefined;
    this.fingers.clear();
    this.endStroke();
  };

  /**
   * `endStroke` finishes the stroke being drawn. A press that never moved
   * drops a pin on an empty draft and a dot on a sketch.
   */
  private endStroke(): void {
    const live = this.live;
    if (!live) return;
    this.live = undefined;
    this.lastEnd = performance.now();
    const stroke = live.stroke;
    if (!live.moved) {
      if (!this.draft || this.draft.strokes.length === 0) {
        this.dropPin(stroke.points[0], stroke.points[1]);
        this.openCompose(true);
        this.options.say('Pin dropped. Write your note.');
        return;
      }
      stroke.points = stroke.points.slice(0, 2);
      stroke.dts = stroke.dts.slice(0, 1);
    }
    const strokes = [...(this.draft?.strokes ?? []), stroke];
    const anchor = anchorOf(strokes)!;
    this.draft = { x: anchor.x, y: anchor.y, strokes };
    this.undone = [];
    this.lastEdit = 'stroke';
    this.changed();
    // A finger's stroke leaves the soft keyboard down, which would cover
    // the sketch and move the page under the next stroke.
    this.openCompose(!live.touch);
  }

  private eraseAt(x: number, y: number): void {
    const draft = this.draft;
    if (!draft || draft.strokes.length === 0) return;
    const { width, height } = this.layer;
    const kept = draft.strokes.filter(
      (s) => !touchesStroke(s, x, y, width, height, eraserReach),
    );
    if (kept.length === draft.strokes.length) return;
    this.undone = [];
    this.lastEdit = 'stroke';
    this.setStrokes(kept);
  }

  /**
   * `onCaptureFocus` shows the keyboard pin where it was left, or in the
   * middle of the part of the area on screen when it is new or that spot
   * has scrolled away.
   */
  private onCaptureFocus = () => {
    const rect = this.layer.rect();
    const left = Math.max(0, -rect.left);
    const top = Math.max(0, -rect.top);
    const right = Math.min(rect.width, window.innerWidth - rect.left);
    const bottom = Math.min(rect.height, window.innerHeight - rect.top);
    const pin = this.keyPin;
    if (
      !pin ||
      pin.x < left ||
      pin.x > right ||
      pin.y < top ||
      pin.y > bottom
    ) {
      this.keyPin = {
        x: Math.max(0, (left + right) / 2),
        y: Math.max(0, (top + bottom) / 2),
      };
    }
    this.placeCrosshair();
    this.crosshair.hidden = false;
  };

  private placeCrosshair(): void {
    if (!this.keyPin) return;
    this.crosshair.style.transform = `translate(${this.keyPin.x}px, ${this.keyPin.y}px)`;
  }

  private onCaptureKey = (event: KeyboardEvent) => {
    if (!this.annotating || !this.keyPin) return;
    const step = event.shiftKey ? keyStep * 5 : keyStep;
    const { width, height } = this.layer;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      this.keyPin = {
        x: Math.min(width, Math.max(0, this.keyPin.x + move[0])),
        y: Math.min(height, Math.max(0, this.keyPin.y + move[1])),
      };
      this.placeCrosshair();
      return;
    }
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    this.dropPin(toUnit(this.keyPin.x, width), toUnit(this.keyPin.y, height));
    this.openCompose(false);
    this.compose.focus();
  };

  /**
   * `onKey` takes the keys that belong to the widget: from the layer, the
   * strip or its pen popover, or with focus nowhere while annotating.
   * Escape closes an open note card, else discards an empty draft or arms
   * the discard of one with work in it, else leaves annotate mode.
   * Cmd/Ctrl+Z takes the draft's last stroke off, and Shift puts it back.
   * Keys in the host page's own fields and dialogs are theirs.
   */
  private onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || composing(event)) return;
    if (event.key !== 'Escape') this.disarm();
    const path = event.composedPath();
    const inside =
      path.includes(this.layer.host) || path.includes(this.options.strip);
    // Safari and Firefox on macOS do not focus a clicked button, so a card
    // opened with the mouse leaves focus on the body. From there, Escape
    // closes the card, which loses nothing, but discards a draft only
    // while annotating: a host overlay may be what it was meant for.
    const idle =
      !document.activeElement || document.activeElement === document.body;
    if (!inside && !(idle && (this.annotating || this.openId))) return;
    if (event.key !== 'Escape') {
      this.onUndoKey(event, path[0]);
      return;
    }
    // A held Escape repeats: only a fresh press may take the next step, or
    // one long press would close a card, arm and discard the note.
    if (event.repeat) {
      if (inside) event.preventDefault();
      return;
    }
    if (this.openId) {
      // Left for the host too when it came from the bare page.
      if (inside) event.preventDefault();
      // Focus goes back to the marker only from inside the card.
      this.closeCard(false);
    } else if (this.draft || this.live) {
      event.preventDefault();
      if (this.armed || this.isEmpty()) this.discard(true);
      else this.arm();
    } else if (this.annotating) {
      event.preventDefault();
      this.options.onAnnotateEnd();
    }
  };

  /**
   * `onUndoKey` undoes or redoes a stroke of the draft while annotating.
   * In the compose card's fields after typing, and in any other field, the
   * field's own undo runs.
   */
  private onUndoKey(event: KeyboardEvent, target: EventTarget): void {
    if (!this.annotating || event.altKey) return;
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') {
      return;
    }
    const field =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement;
    if (
      field &&
      (this.lastEdit === 'text' || !this.compose.el.contains(target))
    ) {
      return;
    }
    if (this.undo(event.shiftKey)) event.preventDefault();
  }

  // --- Frames --------------------------------------------------------

  private queuePlace = () => {
    if (this.destroyed) return;
    this.placeQueued = true;
    this.kick();
  };

  private onResize = () => {
    this.queuePlace();
    this.canvasDirty = true;
  };

  private onScroll = () => {
    this.queuePlace();
    this.canvasDirty = true;
  };

  private onMotion = () => {
    this.reducedMotion = !!this.motion?.matches;
    if (this.reducedMotion) this.setReplay(false);
    const open = this.openId ? this.byId.get(this.openId) : undefined;
    if (open) this.showCard(open);
  };

  private kick(): void {
    if (this.destroyed || this.frame) return;
    this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.frame = 0;
    if (this.destroyed) return;
    if (this.placeQueued) {
      this.placeQueued = false;
      const resized = this.layer.place();
      this.refreshPlacements();
      this.placeMarkers();
      this.clipStrip();
      // An area that is not on the page yet is looked up again soon.
      if (this.layer.area) {
        this.areaRetryMs = areaRetryFirst;
      } else if (!this.areaRetry) {
        this.areaRetry = setTimeout(() => {
          this.areaRetry = undefined;
          this.queuePlace();
        }, this.areaRetryMs);
        this.areaRetryMs = Math.min(areaRetryMax, this.areaRetryMs * 2);
      }
      if (resized) {
        this.canvasDirty = true;
        const open = this.openId ? this.byId.get(this.openId) : undefined;
        if (open) this.showCard(open);
      }
    }
    let more = this.pump(now);
    if (this.replay) {
      const t = now - this.replay.start;
      if (t >= this.replay.timeline.duration) {
        this.replay = undefined;
        this.noteCard.setPlaying(false);
      } else {
        this.replay.t = t;
        more = true;
      }
      this.canvasDirty = true;
    }
    if (this.canvasDirty) this.draw();
    if (more) this.kick();
  };

  /**
   * `pump` sends the draft when it changed, at most every `sendInterval`,
   * and reports whether it needs more frames.
   */
  private pump(now: number): boolean {
    if (!this.draftDirty) return false;
    if (now - this.sentAt < sendInterval) return true;
    this.draftDirty = false;
    this.sentAt = now;
    this.options.sendDraft(this.encodedDraft());
    return false;
  }

  // --- Drawing -------------------------------------------------------

  private hasSketch(): boolean {
    if (this.live || this.draft?.strokes.length) return true;
    if (!this.shown) return false;
    if (
      this.notes.some(
        (n) => n.strokes.length && (!n.resolved || n.id === this.openId),
      )
    ) {
      return true;
    }
    return this.visitors.some((v) => v.visitor.draft?.strokes.length);
  }

  /**
   * `draw` redraws every sketch on screen: the notes (a resolved one only
   * while its card is open, the open one up to its replay time), peers'
   * drafts, then the visitor's own. The canvas is released when there is
   * nothing to draw.
   */
  private draw(): void {
    this.canvasDirty = false;
    const canvas = this.canvas;
    const rect = this.layer.rect();
    if (!(rect.width > 0) || !this.hasSketch()) {
      canvas.width = 0;
      canvas.height = 0;
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (canvas.width !== Math.round(w * dpr))
      canvas.width = Math.round(w * dpr);
    if (canvas.height !== Math.round(h * dpr)) {
      canvas.height = Math.round(h * dpr);
    }
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.left, rect.top, rect.width, rect.height);
    ctx.clip();
    const box: Box = rect;
    if (this.shown) {
      for (const note of this.notes) {
        const open = note.id === this.openId;
        if (note.resolved && !open) continue;
        // An anchored sketch moves with its element, at its own size.
        const { frame } = this.placementOf(note);
        const shifted: Box = {
          left: box.left + frame.left,
          top: box.top + frame.top,
          width: frame.width,
          height: frame.height,
        };
        if (!this.onScreen(this.bounds.get(note.strokes), shifted, w, h)) {
          continue;
        }
        const replay = this.replay?.id === note.id ? this.replay : undefined;
        note.strokes.forEach((stroke, i) =>
          drawStroke(
            ctx,
            stroke,
            shifted,
            replay?.timeline.times[i],
            replay?.t,
          ),
        );
      }
      for (const { visitor } of this.visitors) {
        for (const stroke of visitor.draft?.strokes ?? []) {
          drawStroke(ctx, stroke, box);
        }
      }
    }
    for (const stroke of this.currentDraft()?.strokes ?? []) {
      drawStroke(ctx, stroke, box);
    }
    ctx.restore();
  }

  /**
   * `onScreen` reports whether a sketch's box, plus a thick stroke's
   * margin, meets the viewport.
   */
  private onScreen(
    bounds: Bounds | undefined,
    box: Box,
    w: number,
    h: number,
  ): boolean {
    if (!bounds) return false;
    const pad = 8;
    const left = box.left + fromUnit(bounds.minX, box.width) - pad;
    const right = box.left + fromUnit(bounds.maxX, box.width) + pad;
    const top = box.top + fromUnit(bounds.minY, box.height) - pad;
    const bottom = box.top + fromUnit(bounds.maxY, box.height) + pad;
    return right >= 0 && left <= w && bottom >= 0 && top <= h;
  }
}

/**
 * `sameFrame` reports whether two frames put a sketch in the same place, to
 * a hundredth of a pixel.
 */
function sameFrame(a: Frame, b: Frame): boolean {
  return (
    Math.abs(a.left - b.left) < 0.01 &&
    Math.abs(a.top - b.top) < 0.01 &&
    Math.abs(a.width - b.width) < 0.01 &&
    Math.abs(a.height - b.height) < 0.01
  );
}

/**
 * `clamp` keeps `value` within `min` and `max`, preferring `min` when the
 * range is empty.
 */
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

/**
 * `viewport` is the visible size of the page, without scrollbars.
 */
function viewport(): { width: number; height: number } {
  const root = document.documentElement;
  return {
    width: root.clientWidth || window.innerWidth,
    height: root.clientHeight || window.innerHeight,
  };
}
