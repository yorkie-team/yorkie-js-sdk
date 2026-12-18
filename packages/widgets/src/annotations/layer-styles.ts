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

// A pen, its nib at the bottom left (the hotspot), drawn in board ink on a
// flap-white edge so it reads on light and dark pages; the presence
// overlay's draw cursor.
const penCursor = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22"><path d="M14.5 3.5l4 4L8 18l-5 1 1-5z" fill="#16181b" stroke="#f1f0ea" stroke-width="1.5" stroke-linejoin="round"/></svg>',
)}") 3 19, crosshair`;

// The eraser: a rounded block, its hotspot in the middle.
const eraserCursor = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22"><circle cx="11" cy="11" r="8" fill="#f1f0ea" fill-opacity="0.6" stroke="#16181b" stroke-width="1.5"/></svg>',
)}") 11 11, cell`;

/**
 * `layerStyles` is the annotations layer's stylesheet: the sketch canvas,
 * the capture layer while annotating, the numbered markers, peers' "is
 * annotating" tags and the cards. Markers carry their sketch's color (the
 * author's for a pin) with a white edge (`--marker-edge`) and a soft
 * board-ink rim, like the presence cursor, so they read on light and dark
 * pages. The cards are the board: Board Ink ground, Flap White figures,
 * read from the widget so a host's theme reaches them.
 */
export const layerStyles = `
:host {
  all: initial;
}
*,
*::before,
*::after {
  box-sizing: border-box;
}
[hidden] {
  display: none !important;
}
.root {
  --board-bg: #16181b;
  --board-fg: #f1f0ea;
  --tile: color-mix(in srgb, var(--board-bg), #fff 8%);
  --muted: color-mix(in srgb, var(--board-fg) 72%, var(--board-bg));
  --focus: #16181b;
  /* The white edge of markers and the keyboard pin, on any page. */
  --marker-edge: #fff;
  --danger: #ff8a7a;
  --danger-ink: #16181b;
  --radius: 4px;
  --ui: ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  --ease: cubic-bezier(0.16, 1, 0.3, 1);
  position: absolute;
  inset: 0;
  font: 400 14px/1.45 var(--ui);
  color: var(--board-fg);
  overflow-wrap: anywhere;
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
.annotating .capture {
  display: block;
  pointer-events: auto;
  /* The strip and its pen row are cut out where they sit over the area,
     so they take hover and clicks natively. */
  clip-path: var(--strip-holes, none);
  touch-action: none;
  cursor: ${penCursor};
}
.annotating.eraser .capture {
  cursor: ${eraserCursor};
}
/* Not drawing (a finger, until a pen is picked), annotate mode takes a tap
   as a pin and leaves drags to scroll the page. Only drawing takes the
   drag away from the page. */
.annotating.pins .capture {
  touch-action: pan-x pan-y pinch-zoom;
  cursor: crosshair;
}
/* Over the widget's own strip, the strip takes the pointer. */
.annotating.pass .capture {
  pointer-events: none;
}
.capture:focus {
  outline: none;
}
.capture:focus-visible {
  outline: 2px dashed var(--focus);
  outline-offset: -2px;
}
/* The keyboard's pin: a ring with a dot, shown while the capture layer has
   keyboard focus. Focus that comes back to the page after a mouse click on
   Post or Discard does not show it. */
.capture:not(:focus-visible) > .crosshair {
  visibility: hidden;
}
.crosshair {
  position: absolute;
  left: 0;
  top: 0;
  width: 26px;
  height: 26px;
  margin: -13px 0 0 -13px;
  border: 2px solid var(--marker-edge);
  border-radius: 50%;
  outline: 2px solid var(--focus);
  pointer-events: none;
}
.crosshair::after {
  content: '';
  position: absolute;
  inset: 9px;
  border-radius: 50%;
  background: var(--focus);
}
.markers {
  position: absolute;
  inset: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}
.markers li {
  position: absolute;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
}
.hide-notes .markers,
.hide-notes .tag {
  display: none;
}
.marker,
.pending,
.num {
  display: inline-grid;
  place-items: center;
  border-radius: 50%;
  background: var(--c);
  color: var(--t);
  font: 700 12px/1 var(--ui);
  font-variant-numeric: tabular-nums;
}
.marker,
.pending {
  position: absolute;
  left: -14px;
  top: -14px;
  width: 28px;
  height: 28px;
  margin: 0;
  padding: 0;
  border: 2px solid var(--marker-edge);
  box-shadow: 0 0 0 1px rgba(22, 24, 27, 0.35);
  cursor: pointer;
  pointer-events: auto;
  transition: transform 160ms var(--ease);
}
/* Size, color and number settle together, so a resolved marker opens and
   closes as one move. Reduced motion drops them all below. */
.marker {
  transition:
    transform 160ms var(--ease),
    left 160ms var(--ease),
    top 160ms var(--ease),
    width 160ms var(--ease),
    height 160ms var(--ease),
    background-color 160ms var(--ease),
    border-color 160ms var(--ease),
    color 160ms var(--ease);
}
.marker:hover,
.marker[aria-expanded='true'] {
  transform: scale(1.15);
}
.marker:focus-visible {
  /* Board Ink on the white edge, then white again outside it: a two-tone
     ring that reads on light and dark pages alike. */
  outline: 2px solid #16181b;
  outline-offset: 0;
  box-shadow: 0 0 0 4px var(--marker-edge);
}
/* Resolved: the figures' flap white with the note's color as a ring, so
   open notes keep the eye. */
.marker.resolved {
  background: #f1f0ea;
  color: #16181b;
  border-color: var(--c);
}
/* Until it is looked at, a resolved marker is a 12px hollow dot at the same
   spot, so closed business stays on the page without crowding it. Hover,
   keyboard focus and the open card give the full marker back. The pseudo
   element keeps the dot a 24px target; its number fades out with it. */
.marker.resolved:not(:hover, :focus-visible, [aria-expanded='true']) {
  left: -6px;
  top: -6px;
  width: 12px;
  height: 12px;
  background: transparent;
  color: transparent;
  border: 2px solid var(--c);
  box-shadow: 0 0 0 1px var(--marker-edge);
}
.marker.resolved:not(:hover, :focus-visible, [aria-expanded='true'])::after {
  content: '';
  position: absolute;
  inset: -8px;
  border-radius: 50%;
}
/* Drawn at another width: a dashed edge and less weight, since the sketch
   may sit off its spot. */
.marker.drift {
  border-style: dashed;
  opacity: 0.7;
}
/* Replies: their count in the board's figures at the top-right. */
.marker .badge {
  position: absolute;
  top: -7px;
  right: -9px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 8px;
  background: var(--board-bg);
  color: var(--board-fg);
  box-shadow: 0 0 0 1px var(--marker-edge);
  font: 700 10px/16px var(--ui);
  font-variant-numeric: tabular-nums;
  text-align: center;
  transition: opacity 160ms var(--ease);
}
.marker.resolved:not(:hover, :focus-visible, [aria-expanded='true']) .badge {
  opacity: 0;
}
/* The visitor's unposted pin: no number yet, in the board's ink like its
   compose card, its edge dashed while pending. */
.pending {
  background: var(--board-bg);
  border-style: dashed;
  pointer-events: none;
  transition: none;
}
.tag {
  position: absolute;
  left: 0;
  top: 0;
  padding: 3px 6px;
  border-radius: 4px;
  background: var(--c);
  color: var(--t);
  font: 600 12px/1.2 var(--ui);
  letter-spacing: 0.01em;
  white-space: nowrap;
  pointer-events: none;
}

/* Cards: the board, opened. */
.card {
  position: absolute;
  left: 0;
  top: 0;
  width: 320px;
  max-width: calc(100vw - 16px);
  max-height: min(70vh, 560px);
  overflow: auto;
  overscroll-behavior: contain;
  padding: 12px;
  border-radius: var(--radius);
  background: var(--board-bg);
  color: var(--board-fg);
  pointer-events: auto;
  font: 400 14px/1.45 var(--ui);
  /* Danger as text on the board: a light host's danger (a dark red) falls
     to about 2.7:1 on Board Ink, so it is mixed toward the figures. Fills
     keep the danger itself. */
  --danger-text: color-mix(in srgb, var(--danger) 60%, var(--board-fg));
}
.card:focus {
  outline: none;
}
.card :focus-visible {
  outline: 2px solid var(--board-fg);
  outline-offset: 2px;
}
/* A phone's card docks to the bottom of the viewport. */
.card.docked {
  position: fixed;
  left: 8px;
  right: 8px;
  top: auto;
  bottom: 8px;
  width: auto;
  max-width: none;
  max-height: 60vh;
}
/* A docked card shrinks to its head and buttons while the sketch replays,
   so a sketch the page cannot scroll above it still shows. */
.card.docked.playing :is(.drift-note, .text, .earlier, .replies, .reply-form) {
  display: none;
}
.head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.num {
  flex: none;
  width: 22px;
  height: 22px;
  font-size: 11px;
}
.who {
  margin: 0;
  min-width: 0;
  font: 600 14px/1.3 var(--ui);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.when {
  flex: none;
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
/* Previous, Next and Close: 28px icon buttons at the head's right end. */
.nav {
  flex: none;
  display: flex;
  margin-left: auto;
}
.icon {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  margin: -4px 0;
  padding: 0;
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--muted);
  cursor: pointer;
  transition:
    background-color 160ms var(--ease),
    color 160ms var(--ease);
}
.icon:hover {
  background: var(--tile);
  color: var(--board-fg);
}
.close {
  margin: -4px -4px -4px auto;
}
.nav:not([hidden]) + .close {
  margin-left: 0;
}
/* Resolved by whom and when, under the author's name: the check sits in
   the number's column. */
.state {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: -2px 0 8px;
  color: var(--muted);
  font-size: 12px;
}
.state svg {
  flex: none;
  color: var(--board-fg);
}
.state b {
  color: var(--board-fg);
  font-weight: 600;
}
.state time {
  font-variant-numeric: tabular-nums;
}
.text {
  margin: 0 0 8px;
  white-space: pre-wrap;
}
.drift-note {
  margin: 0 0 8px;
  padding: 6px 8px;
  border-left: 2px solid var(--muted);
  color: var(--muted);
  font-size: 12px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 4px 0 8px;
}
button {
  font: inherit;
}
.btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid color-mix(in srgb, var(--board-fg) 40%, transparent);
  border-radius: var(--radius);
  background: none;
  color: var(--board-fg);
  font: 600 12px/1 var(--ui);
  letter-spacing: 0.02em;
  cursor: pointer;
  transition:
    background-color 160ms var(--ease),
    color 160ms var(--ease);
}
.btn:hover {
  background: var(--tile);
}
.btn svg {
  display: block;
}
.btn.primary {
  border-color: var(--board-fg);
  background: var(--board-fg);
  color: var(--board-bg);
}
.btn.primary:hover {
  background: color-mix(in srgb, var(--board-fg), var(--board-bg) 12%);
}
.btn[data-armed] {
  border-color: var(--danger);
  background: var(--danger);
  color: var(--danger-ink);
}
.replies {
  margin: 0 0 8px;
  padding: 0;
  list-style: none;
  border-top: 1px solid color-mix(in srgb, var(--board-fg) 18%, transparent);
}
.replies li {
  padding: 8px 0;
  border-bottom: 1px solid color-mix(in srgb, var(--board-fg) 18%, transparent);
}
.replies .by {
  display: flex;
  gap: 8px;
  align-items: baseline;
  font-size: 12px;
}
.replies .by b {
  font-weight: 600;
}
.replies .by span {
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.replies p {
  margin: 2px 0 0;
  white-space: pre-wrap;
}
.earlier {
  margin: 0 0 6px;
  color: var(--muted);
  font-size: 12px;
}
form {
  display: grid;
  gap: 6px;
  margin: 0;
}
.row {
  display: flex;
  gap: 6px;
  align-items: center;
  justify-content: flex-end;
}
.row .hint {
  margin-right: auto;
}
input,
textarea {
  width: 100%;
  min-height: 36px;
  margin: 0;
  padding: 7px 9px;
  border: 1px solid color-mix(in srgb, var(--board-fg) 50%, transparent);
  border-radius: var(--radius);
  background: var(--tile);
  color: var(--board-fg);
  font: 400 max(16px, 1em) / 1.4 var(--ui);
  resize: vertical;
}
.card input,
.card textarea {
  font-size: 14px;
}
@media (pointer: coarse) {
  .card input,
  .card textarea {
    min-height: 44px;
    font-size: 16px;
  }
  /* Touch targets: buttons and fields at least 44px tall. */
  .card .btn {
    min-height: 44px;
    padding: 0 14px;
  }
  .card .icon {
    width: 44px;
    height: 44px;
    margin: -11px 0;
  }
  .card .close {
    margin: -11px -10px -11px auto;
  }
  .card .nav:not([hidden]) + .close {
    margin-left: 0;
  }
}
input::placeholder,
textarea::placeholder {
  color: var(--muted);
  opacity: 1;
}
input:focus-visible,
textarea:focus-visible {
  outline-offset: 0;
}
.hint {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}
/* A touch keyboard has no shortcut to name. */
@media (hover: none) and (pointer: coarse) {
  .keys {
    display: none;
  }
}
/* The next Escape discards the note. */
.armed {
  margin: 0;
  color: var(--danger-text);
  font: 600 12px/1.45 var(--ui);
}
.error {
  margin: 0;
  color: var(--danger-text, var(--danger));
  font-size: 12px;
}
.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation: none !important;
    transition: none !important;
  }
}
@media (forced-colors: active) {
  .marker,
  .card,
  .tag {
    border: 1px solid CanvasText;
  }
  .pending {
    border: 1px dashed CanvasText;
  }
}
`;
