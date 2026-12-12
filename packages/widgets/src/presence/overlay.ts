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
import { CursorSender } from './sender';
import { SpringPoint } from './spring';
import { dequantize, fadeMs, FadingStroke, quantize, strokePath } from './ink';
import type { PeerEntry, PresenceState } from './model';
import { textOn } from './names';

// At most this many remote cursors draw at once, the most recently moved.
export const maxCursors = 8;

// The overlay sits above nearly any host UI (sticky headers, modals) but a
// step under the 32-bit maximum that browser extensions reach for.
export const overlayZIndex = 2147483000;

// A peer's ink that has not changed for this long is dropped here. Its
// sender trims and re-sends it every frame it fades, so a stroke this old
// was left behind by a stalled or hostile client.
const inkTtl = fadeMs * 2;

// After the last pointer move, the loop runs this long (ms) for the
// sender's rest flush (100 ms) to go out, then waits on a timer for idle.
const moveTail = 300;
const idleDelay = 5000;
// One presence update at most this often (ms), cursor and ink together.
const sendInterval = 80;
const strokeWidth = 3;

export type OverlayUpdate = Partial<Pick<PresenceState, 'cursor' | 'ink'>>;

export type OverlayOptions = {
  // The element cursor and ink coordinates are relative to.
  area: Element;
  // The visitor's own color, for the local stroke.
  color: string;
  quiet: boolean;
  send: (update: OverlayUpdate) => void;
  // Escape left draw mode.
  onDrawEnd: () => void;
};

type Peer = {
  name: string;
  color: string;
  // In ink units, as received.
  cursor: PresenceState['cursor'];
  ink?: Array<number>;
  movedAt: number;
  inkAt: number;
  spring: SpringPoint;
  node?: HTMLElement;
  label?: HTMLElement;
};

// A pen, its nib at the bottom left (the hotspot), drawn in board ink on a
// flap-white edge so it reads on light and dark pages.
const penCursor = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22"><path d="M14.5 3.5l4 4L8 18l-5 1 1-5z" fill="#16181b" stroke="#f1f0ea" stroke-width="1.5" stroke-linejoin="round"/></svg>',
)}") 3 19, crosshair`;

const arrow = `<svg class="arrow" width="18" height="22" viewBox="0 0 18 22" aria-hidden="true"><path d="M2 1.5v15.6l4.3-3.9 2.9 6.6 2.8-1.2-2.9-6.5h5.9z" fill="var(--c)" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>`;

const styles = `
:host {
  all: initial;
}
.cursor {
  position: absolute;
  left: 0;
  top: 0;
  will-change: transform;
}
.cursor[hidden] {
  display: none;
}
.arrow {
  position: absolute;
  left: -2px;
  top: -1.5px;
  display: block;
  overflow: visible;
}
.tag {
  position: absolute;
  left: 13px;
  top: 19px;
  padding: 3px 6px;
  border-radius: 4px;
  background: var(--c);
  color: var(--t);
  font: 600 12px/1.2 ui-sans-serif, system-ui, -apple-system, 'Segoe UI',
    Roboto, sans-serif;
  letter-spacing: 0.01em;
  white-space: nowrap;
}
/* Near the right edge the tag hangs left of the arrow, inside the area. */
.cursor.flip .tag {
  left: auto;
  right: -2px;
}
canvas {
  position: fixed;
  left: 0;
  top: 0;
  pointer-events: none;
}
.capture {
  position: absolute;
  inset: 0;
  display: none;
}
.drawing .capture {
  display: block;
  pointer-events: auto;
  touch-action: none;
  cursor: ${penCursor};
}
@media (forced-colors: active) {
  .tag {
    border: 1px solid CanvasText;
  }
}
`;

/**
 * `PresenceOverlay` draws other visitors' cursors and ink over the `area`
 * element and sends the visitor's own. It lives outside the widget's box,
 * in a host element appended to `document.body` with its own shadow root:
 * `pointer-events: none` and `aria-hidden`, so it never takes a click or
 * reaches a screen reader, except for the capture layer while drawing.
 *
 * Cursors are placed in the host, which tracks `area`'s document rect, so
 * they scroll with the page for free. Ink draws on one canvas fixed to the
 * viewport and clipped to `area`, sized only while there is ink: a canvas
 * as tall as a long article would cost hundreds of megabytes at 2x.
 *
 * One animation loop runs everything (springs, the send pump, the fade)
 * and stops once nothing moves; an idle timer wakes it to hide a resting
 * cursor after 5 s.
 */
export class PresenceOverlay {
  private host: HTMLElement;
  private root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private capture: HTMLElement;
  private area: Element;
  private readonly color: string;
  private readonly send: (update: OverlayUpdate) => void;
  private readonly onDrawEnd: () => void;

  private peers = new Map<string, Peer>();
  private shown: Array<Peer> = [];
  private quiet: boolean;
  private drawing = false;
  // Coarse pointers watch but never send.
  private readonly sending: boolean;
  private reducedMotion: boolean;
  private motion?: MediaQueryList;

  private sender = new CursorSender({ interval: sendInterval });
  private sentAt = -Infinity;
  private lastMove = -Infinity;
  private leaving = false;
  // Whether peers see a cursor of ours right now, as far as we sent.
  private cursorOut = false;
  private stroke?: FadingStroke;
  private down = false;
  private inkDirty = false;
  private canvasDirty = false;

  // The host's offset from its containing block, corrected each placement.
  private left = 0;
  private top = 0;
  private width = 0;
  private height = 0;
  private placeQueued = false;
  private resize?: ResizeObserver;
  private frame = 0;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private destroyed = false;

  constructor(options: OverlayOptions) {
    this.area = options.area;
    this.color = options.color;
    this.quiet = options.quiet;
    this.send = options.send;
    this.onDrawEnd = options.onDrawEnd;
    this.sending = !window.matchMedia?.('(pointer: coarse)').matches;
    this.motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    this.reducedMotion = !!this.motion?.matches;

    // An unknown custom tag: host page CSS aimed at divs leaves it alone,
    // and the inline !important rules beat the rest.
    this.host = document.createElement('yorkie-presence-layer');
    this.host.setAttribute('aria-hidden', 'true');
    this.host.style.cssText = [
      'position:absolute!important',
      'left:0',
      'top:0',
      'width:0',
      'height:0',
      'margin:0!important',
      'padding:0!important',
      'border:0!important',
      'pointer-events:none!important',
      `z-index:${overlayZIndex}!important`,
      'overflow:clip!important',
      'display:block!important',
    ].join(';');
    const shadow = this.host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = styles;
    this.root = document.createElement('div');
    this.canvas = document.createElement('canvas');
    this.capture = document.createElement('div');
    this.capture.className = 'capture';
    this.root.append(this.canvas, this.capture);
    shadow.append(style, this.root);
    document.body.append(this.host);

    this.resize =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(this.queuePlace)
        : undefined;
    this.observeArea();
    window.addEventListener('resize', this.onResize);
    window.addEventListener('scroll', this.onScroll, {
      capture: true,
      passive: true,
    });
    this.motion?.addEventListener?.('change', this.onMotion);
    document.addEventListener('pointermove', this.onPointerMove, {
      capture: true,
      passive: true,
    });
    document.addEventListener('pointerout', this.onPointerOut, true);
    document.addEventListener('visibilitychange', this.onVisibility);
    document.addEventListener('keydown', this.onKey, true);
    this.capture.addEventListener('pointerdown', this.onDown);
    this.capture.addEventListener('pointermove', this.onDraw);
    this.capture.addEventListener('pointerup', this.onUp);
    this.capture.addEventListener('pointercancel', this.onUp);
    this.place();
  }

  /**
   * `setArea` moves the overlay over another element.
   */
  setArea(area: Element): void {
    if (area === this.area) return;
    this.resize?.disconnect();
    this.area = area;
    this.observeArea();
    this.leave();
    this.place();
  }

  /**
   * `setQuiet` hides others' cursors and ink and stops sending ours.
   */
  setQuiet(quiet: boolean): void {
    if (quiet === this.quiet) return;
    this.quiet = quiet;
    if (quiet) {
      this.stroke = undefined;
      this.down = false;
      this.leave();
    }
    this.layoutCursors();
    this.canvasDirty = true;
    this.kick();
  }

  /**
   * `setDrawing` turns the capture layer on or off. A stroke in progress
   * keeps fading after draw mode ends.
   */
  setDrawing(drawing: boolean): void {
    drawing = drawing && this.sending;
    if (drawing === this.drawing) return;
    this.drawing = drawing;
    this.down = false;
    this.root.classList.toggle('drawing', drawing);
  }

  /**
   * `setPeers` takes the other visitors' presences, already read through
   * `readPeer`, and retargets their cursors and ink.
   */
  setPeers(entries: ReadonlyArray<PeerEntry>): void {
    if (this.destroyed) return;
    const now = performance.now();
    const seen = new Set<string>();
    for (const { clientID, presence } of entries) {
      seen.add(clientID);
      let peer = this.peers.get(clientID);
      if (!peer) {
        peer = {
          name: presence.name,
          color: presence.color,
          cursor: null,
          movedAt: -Infinity,
          inkAt: -Infinity,
          spring: new SpringPoint({ reducedMotion: this.reducedMotion }),
        };
        this.peers.set(clientID, peer);
      }
      if (peer.name !== presence.name || peer.color !== presence.color) {
        peer.name = presence.name;
        peer.color = presence.color;
        this.paint(peer);
        if (peer.ink) this.canvasDirty = true;
      }
      this.retarget(peer, presence.cursor, now);
      const ink = presence.ink?.points;
      if (!sameInk(peer.ink, ink)) {
        peer.ink = ink;
        peer.inkAt = now;
        this.canvasDirty = true;
      }
    }
    for (const [id, peer] of this.peers) {
      if (seen.has(id)) continue;
      peer.node?.remove();
      if (peer.ink) this.canvasDirty = true;
      this.peers.delete(id);
    }
    this.layoutCursors();
    this.kick();
  }

  /**
   * `destroy` removes the overlay and every listener.
   */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    cancelAnimationFrame(this.frame);
    clearTimeout(this.idleTimer);
    this.resize?.disconnect();
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('scroll', this.onScroll, true);
    this.motion?.removeEventListener?.('change', this.onMotion);
    document.removeEventListener('pointermove', this.onPointerMove, true);
    document.removeEventListener('pointerout', this.onPointerOut, true);
    document.removeEventListener('visibilitychange', this.onVisibility);
    document.removeEventListener('keydown', this.onKey, true);
    this.host.remove();
    this.peers.clear();
    this.shown = [];
  }

  private observeArea(): void {
    this.resize?.observe(this.area);
    // The area's position moves when content above it grows.
    if (this.area !== document.body) this.resize?.observe(document.body);
  }

  private retarget(peer: Peer, cursor: Peer['cursor'], now: number): void {
    if (!cursor) {
      if (peer.cursor) peer.spring.clear();
      peer.cursor = null;
      return;
    }
    if (peer.cursor && peer.cursor.x === cursor.x && peer.cursor.y === cursor.y)
      return;
    peer.cursor = cursor;
    peer.movedAt = now;
    peer.spring.setTarget(
      dequantize(cursor.x, this.width),
      dequantize(cursor.y, this.height),
      now,
      { area: { width: this.width, height: this.height } },
    );
  }

  /**
   * `layoutCursors` keeps a node for each of the most recently moved
   * cursors, at most `maxCursors`, and hides the rest.
   */
  private layoutCursors(): void {
    const next = this.quiet
      ? []
      : [...this.peers.values()]
          .filter((p) => p.cursor && p.spring.visible)
          .sort((a, b) => b.movedAt - a.movedAt)
          .slice(0, maxCursors);
    for (const peer of this.shown) {
      if (!next.includes(peer) && peer.node) peer.node.hidden = true;
    }
    for (const peer of next) {
      if (!peer.node) {
        peer.node = document.createElement('div');
        peer.node.className = 'cursor';
        peer.node.innerHTML = arrow; // Static markup only.
        peer.label = document.createElement('span');
        peer.label.className = 'tag';
        peer.node.append(peer.label);
        this.paint(peer);
        this.root.append(peer.node);
      }
      peer.node.hidden = false;
      this.position(peer);
    }
    this.shown = next;
  }

  private paint(peer: Peer): void {
    if (!peer.node || !peer.label) return;
    peer.node.style.setProperty('--c', peer.color);
    peer.node.style.setProperty('--t', textOn(peer.color));
    peer.label.textContent = peer.name;
  }

  private position(peer: Peer): void {
    const node = peer.node;
    if (!node) return;
    const { x, y } = peer.spring;
    node.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    node.classList.toggle('flip', x > this.width - 160);
  }

  private queuePlace = () => {
    if (this.placeQueued || this.destroyed) return;
    this.placeQueued = true;
    this.kick();
  };

  private onResize = () => {
    this.queuePlace();
    this.canvasDirty = true;
  };

  private onScroll = () => {
    // A nested scroller moves the area; the window's scroll moves only the
    // viewport-fixed canvas, which redraws while there is ink.
    this.queuePlace();
    if (this.hasInk()) this.canvasDirty = true;
  };

  private onMotion = () => {
    this.reducedMotion = !!this.motion?.matches;
    for (const peer of this.peers.values()) {
      peer.spring.reducedMotion = this.reducedMotion;
    }
  };

  /**
   * `place` puts the host over the area's document rect. It sets the size,
   * then corrects the offset by how far the host landed from the area:
   * that holds whatever the containing block is (a positioned or margined
   * body, a scrolled page).
   */
  private place(): void {
    this.placeQueued = false;
    const rect = this.area.getBoundingClientRect();
    const resized = rect.width !== this.width || rect.height !== this.height;
    this.width = rect.width;
    this.height = rect.height;
    this.host.style.width = `${rect.width}px`;
    this.host.style.height = `${rect.height}px`;
    const at = this.host.getBoundingClientRect();
    this.left += rect.left - at.left;
    this.top += rect.top - at.top;
    this.host.style.left = `${this.left}px`;
    this.host.style.top = `${this.top}px`;
    if (!resized) return;
    // Cursors are fractions of the area: put them where they now belong.
    const now = performance.now();
    for (const peer of this.peers.values()) {
      if (!peer.cursor) continue;
      peer.spring.setTarget(
        dequantize(peer.cursor.x, this.width),
        dequantize(peer.cursor.y, this.height),
        now,
        { snap: true },
      );
      this.position(peer);
    }
    this.canvasDirty = true;
  }

  private onPointerMove = (event: PointerEvent) => {
    if (!this.sending || this.quiet || event.pointerType === 'touch') return;
    const rect = this.area.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) {
      if (this.cursorOut || this.lastMove > -Infinity) this.leave();
      return;
    }
    const now = performance.now();
    this.lastMove = now;
    this.leaving = false;
    this.sender.move(quantize(x, rect.width), quantize(y, rect.height), now);
    this.kick();
  };

  // The pointer left the window.
  private onPointerOut = (event: PointerEvent) => {
    if (!event.relatedTarget) this.leave();
  };

  private onVisibility = () => {
    if (document.visibilityState !== 'hidden') return;
    // Animation frames stop in a hidden tab, so the pump would never send
    // the null: send it now.
    this.sender.leave();
    this.down = false;
    const update: OverlayUpdate = {};
    if (this.cursorOut) update.cursor = null;
    if (this.stroke) {
      this.stroke = undefined;
      update.ink = null;
    }
    this.cursorOut = false;
    this.inkDirty = false;
    if ('cursor' in update || 'ink' in update) this.send(update);
  };

  private onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && this.drawing) this.onDrawEnd();
  };

  private leave(): void {
    this.sender.leave();
    this.lastMove = -Infinity;
    this.leaving = true;
    this.kick();
  }

  private point(event: PointerEvent): void {
    const rect = this.area.getBoundingClientRect();
    const now = performance.now();
    const events = event.getCoalescedEvents?.() ?? [];
    for (const e of events.length ? events : [event]) {
      this.stroke!.add(
        quantize(e.clientX - rect.left, rect.width),
        quantize(e.clientY - rect.top, rect.height),
        now,
      );
    }
    this.inkDirty = true;
    this.canvasDirty = true;
    this.kick();
  }

  private onDown = (event: PointerEvent) => {
    if (!this.drawing || event.button !== 0) return;
    event.preventDefault();
    this.capture.setPointerCapture?.(event.pointerId);
    this.down = true;
    // One stroke at a time, like the example: a new one replaces the last.
    this.stroke = new FadingStroke();
    this.point(event);
  };

  private onDraw = (event: PointerEvent) => {
    if (this.down && this.stroke) this.point(event);
  };

  private onUp = () => {
    this.down = false;
  };

  private kick(): void {
    if (this.destroyed || this.frame) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.frame = 0;
    if (this.destroyed) return;
    if (this.placeQueued) this.place();
    let more = this.pump(now);

    for (const peer of this.shown) {
      if (peer.spring.step(now)) more = true;
      this.position(peer);
    }

    if (this.stroke) {
      if (this.stroke.trim(now)) {
        this.inkDirty = true;
        this.canvasDirty = true;
      }
      if (this.stroke.empty && !this.down) {
        this.stroke = undefined;
        this.inkDirty = true;
        this.canvasDirty = true;
      } else {
        more = true;
      }
    }
    for (const peer of this.peers.values()) {
      if (!peer.ink) continue;
      if (now - peer.inkAt > inkTtl) {
        peer.ink = undefined;
        this.canvasDirty = true;
      } else {
        more = true;
      }
    }
    if (this.canvasDirty) this.drawInk();

    if (more || this.inkDirty) {
      this.kick();
    } else if (this.cursorOut) {
      // Wake up to hide a resting cursor once it goes idle.
      this.idleTimer = setTimeout(
        () => this.kick(),
        Math.max(0, this.lastMove + idleDelay - now) + 20,
      );
    }
  };

  /**
   * `pump` sends at most one presence update per `sendInterval`: the
   * cursor when the sender has one, and the whole stroke when it changed.
   * It reports whether it needs more frames.
   */
  private pump(now: number): boolean {
    const busy =
      now - this.lastMove < moveTail || this.leaving || this.inkDirty;
    if (!this.sending || now - this.sentAt < sendInterval) return busy;
    const cursor = this.sender.tick(now);
    const update: OverlayUpdate = cursor ? { cursor: cursor.cursor } : {};
    if (cursor) {
      this.cursorOut = !!cursor.cursor;
      if (!cursor.cursor) this.leaving = false;
    } else if (this.leaving && !this.cursorOut) {
      this.leaving = false;
    }
    if (this.inkDirty) {
      this.inkDirty = false;
      update.ink =
        this.stroke && !this.stroke.empty
          ? { points: this.stroke.points() }
          : null;
    }
    if ('cursor' in update || 'ink' in update) {
      this.sentAt = now;
      this.send(update);
    }
    return now - this.lastMove < moveTail || this.leaving || this.inkDirty;
  }

  private hasInk(): boolean {
    if (this.stroke) return true;
    if (this.quiet) return false;
    for (const peer of this.peers.values()) if (peer.ink) return true;
    return false;
  }

  /**
   * `drawInk` redraws every visible stroke: the peers', then the visitor's
   * own from its pointer events. The canvas is released when there is
   * nothing to draw.
   */
  private drawInk(): void {
    this.canvasDirty = false;
    const canvas = this.canvas;
    if (!this.hasInk()) {
      canvas.width = 0;
      canvas.height = 0;
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (canvas.width !== Math.round(w * dpr))
      canvas.width = Math.round(w * dpr);
    if (canvas.height !== Math.round(h * dpr))
      canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const rect = this.area.getBoundingClientRect();
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.left, rect.top, rect.width, rect.height);
    ctx.clip();
    ctx.translate(rect.left, rect.top);
    if (!this.quiet) {
      for (const peer of this.peers.values()) {
        if (peer.ink) {
          drawStroke(ctx, peer.ink, peer.color, rect.width, rect.height);
        }
      }
    }
    if (this.stroke && !this.stroke.empty) {
      drawStroke(
        ctx,
        this.stroke.points(),
        this.color,
        rect.width,
        rect.height,
      );
    }
    ctx.restore();
  }
}

/**
 * `sameInk` compares two strokes point by point.
 */
function sameInk(
  a: ReadonlyArray<number> | undefined,
  b: ReadonlyArray<number> | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// The stroke's tail (its oldest points) is drawn this faint, rising in
// even steps to full at the head.
const tailAlpha = 0.35;
const bands = 6;

/**
 * `drawStroke` draws `points` with quadratic midpoint curves in `color`,
 * fainter toward the tail. The stroke is cut into a few bands of
 * consecutive segments, each at one alpha. Bands meet with butt caps where
 * the midpoint curves are smooth, since overlapping round caps at a lower
 * alpha left a bead at every joint; the head gets its round end as a dot
 * at full alpha, where an overlap does not show.
 */
function drawStroke(
  ctx: CanvasRenderingContext2D,
  points: ReadonlyArray<number>,
  color: string,
  width: number,
  height: number,
): void {
  const path = strokePath(points, width, height);
  if (path.length < 2) return;
  const segments = path.length - 1;
  const count = Math.min(bands, segments);
  ctx.lineWidth = strokeWidth;
  ctx.lineCap = count === 1 ? 'round' : 'butt';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  let start = path[0];
  for (let band = 0; band < count; band++) {
    const from = 1 + Math.floor((band * segments) / count);
    const to = 1 + Math.floor(((band + 1) * segments) / count);
    ctx.globalAlpha =
      count === 1 ? 1 : tailAlpha + ((1 - tailAlpha) * band) / (count - 1);
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    for (let i = from; i < to; i++) {
      const seg = path[i];
      if (seg.type === 'quad') {
        ctx.quadraticCurveTo(seg.cx, seg.cy, seg.x, seg.y);
      } else {
        ctx.lineTo(seg.x, seg.y);
      }
      start = seg;
    }
    ctx.stroke();
  }
  if (count > 1) {
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(start.x, start.y, strokeWidth / 2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}
