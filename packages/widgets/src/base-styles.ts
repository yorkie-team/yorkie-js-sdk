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

/**
 * `themeStyles` holds the custom properties every widget themes with (the
 * board's inks, the host-relative inks, focus, radius and fonts), the dark
 * and light-board variants, and the base rules for `.probe` and `.sr`.
 */
export const themeStyles = `
.w {
  --board-bg: var(--yorkie-board-bg, #16181b);
  --board-fg: var(--yorkie-board-fg, #f1f0ea);
  --live: var(--yorkie-board-live, #f2b01e);
  --tile: color-mix(in srgb, var(--board-bg), #fff 8%);
  --tile-low: color-mix(in srgb, var(--board-bg), #fff 4%);
  --muted: color-mix(in srgb, var(--board-fg) 72%, var(--board-bg));
  /* Small secondary text. At 66% it fell to about 3.3:1 on minima's dim
     dark skin; outlines keep the soft ink, which meets 3:1 and already read
     heavy on the themes tried. */
  --ink-text: color-mix(in srgb, currentColor 76%, transparent);
  --ink-soft: color-mix(in srgb, currentColor 66%, transparent);
  --ink-rule: color-mix(in srgb, currentColor 18%, transparent);
  /* The quiet strip's rule: the board's ink, drawn as a hairline. */
  --strip-rule: var(--board-bg);
  /* Fixed per theme, in the board's own inks: amber means live only, and
     a mix with currentColor re-resolved per element and fell to about
     1.3:1 on filled controls. The 2px offset keeps the ring clear of the
     near-black Post button. */
  --focus: var(--yorkie-focus, #16181b);
  --danger: var(--yorkie-danger, #b42318);
  --danger-ink: #fff;
  --hair: 1px;
  --radius: var(--yorkie-radius, 4px);
  --ease: cubic-bezier(0.16, 1, 0.3, 1);
  --ui: var(--yorkie-ui-font, ui-sans-serif, system-ui, -apple-system,
    'Segoe UI', Roboto, sans-serif);
  --mono: var(--yorkie-mono-font, ui-monospace, 'SF Mono', Menlo, Consolas,
    monospace);
  font-size: max(15px, 0.85em);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
/* A light board (a host's brand color, say) takes board-ink figures. */
.w[data-board='light'] {
  --board-fg: var(--yorkie-board-fg, #16181b);
}
.w.dark {
  /* Only the default ink lifts; a host's own board color is its call, and
     lifting a light one toward white sank its labels to about 1.6:1. */
  --board-bg: var(--yorkie-board-bg, color-mix(in srgb, #16181b, #fff 9%));
  --focus: var(--yorkie-focus, #f1f0ea);
  /* The lifted board ink would vanish as a 1px line on a dark ground. */
  --strip-rule: var(--ink-soft);
  --danger: var(--yorkie-danger, #ff8a7a);
  --danger-ink: #16181b;
}
@media (min-resolution: 2dppx) {
  .w {
    --hair: 0.5px;
  }
}
*,
*::before,
*::after {
  box-sizing: border-box;
}
[hidden] {
  display: none !important;
}
::selection {
  background: color-mix(in srgb, var(--live) 40%, transparent);
}
:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
.probe {
  color: var(--board-bg);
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
`;

/**
 * `boardStyles` draws the board strip (units, the live dot, the status and
 * "Try again") with its quiet form, and the split-flap tiles.
 */
export const boardStyles = `
/* Board strip */
.board {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.67em 1.8em;
  padding: 0.83em 1.17em;
  border-radius: var(--radius);
  background: var(--board-bg);
  color: var(--board-fg);
  font: 600 0.8em/1 var(--ui);
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.unit {
  display: inline-flex;
  align-items: center;
  gap: 0.67em;
}
/* COMMENTS and the status wrap together, so LIVE is never alone on a line. */
.pair {
  display: flex;
  flex: 1 0 auto;
  align-items: center;
  gap: inherit;
}
.dot {
  width: 0.6em;
  height: 0.6em;
  border-radius: 50%;
  background: var(--live);
}
/* On a light board (a lavender brand, say) amber sits too close to the
   fill; a hairline of the board's figures keeps the dot reading. */
.w[data-board='light'][data-strip='full'][data-phase='live'] .dot {
  box-shadow: inset 0 0 0 1px var(--board-fg);
}
.end {
  display: inline-flex;
  align-items: center;
  gap: 0.67em;
  margin-left: auto;
}
/* Amber is reserved for the live dot: a stale count never sits in live
   colors, and the labels stay in the board's figures. */
.w:not([data-phase='live']) .status,
.w:not([data-phase='live']) .readers-label {
  color: var(--muted);
}
.w:not([data-phase='live']) .dot {
  background: transparent;
  box-shadow: inset 0 0 0 1.5px var(--muted);
}
.w:not([data-phase='live']) [data-count='readers'] .flap > span {
  opacity: 0.6;
}
/* Error phase: a text action beside the status word, in the board's type. */
.again {
  min-height: 24px;
  margin: -6px 0;
  padding: 0 2px;
  border: 0;
  background: none;
  color: var(--board-fg);
  letter-spacing: inherit;
  text-transform: inherit;
  text-decoration: underline;
  text-decoration-thickness: var(--hair);
  text-underline-offset: 3px;
}
.w[data-strip='full'] .board :focus-visible {
  outline-color: var(--board-fg);
}

/* Quiet strip: alone, with no comments yet (or counts not known). The
   board folds to the dot, the status word and a 1px rule, so the widget
   does not outweigh the host's heading. The counts stay in the
   screen-reader text. */
.w[data-strip='quiet'] .board {
  gap: 0.67em;
  padding: 0;
  border-radius: 0;
  background: none;
  color: inherit;
}
.w[data-strip='quiet'] .unit,
.w[data-strip='quiet'] .pair {
  display: contents;
}
.w[data-strip='quiet'] .readers-label,
.w[data-strip='quiet'] .comments-label,
.w[data-strip='quiet'] .flaps {
  display: none;
}
.w[data-strip='quiet'] .end {
  margin-left: 0;
}
.w[data-strip='quiet'] .board::after {
  content: '';
  flex: 1 1 0;
  min-width: 2em;
  border-top: 1px solid var(--strip-rule);
}
.w[data-strip='quiet']:not([data-phase='live']) .status {
  color: var(--ink-text);
}
.w[data-strip='quiet']:not([data-phase='live']) .dot {
  box-shadow: inset 0 0 0 1.5px var(--ink-soft);
}
.w[data-strip='quiet'] .again {
  color: inherit;
}
.flaps {
  display: inline-flex;
  gap: 2px;
}
.flap {
  position: relative;
  display: inline-block;
  width: 1em;
  height: 1.45em;
  border-radius: 2px;
  /* Two leaves with a hairline gap behind the figure, not a stroke through
     it: a line across "0" read as a slashed zero. */
  background: linear-gradient(
    var(--tile) calc(50% - 0.5px),
    var(--board-bg) 0 calc(50% + 0.5px),
    var(--tile-low) 0
  );
  color: var(--board-fg);
  font: 600 1.5em/1.45 var(--ui);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0;
  text-align: center;
  overflow: hidden;
}
.flap > span {
  position: relative;
  z-index: 1;
  display: block;
  transform-origin: 50% 50%;
}
.flap.flip > span {
  animation: flip 460ms var(--ease);
}
@keyframes flip {
  from {
    transform: perspective(60px) rotateX(-72deg);
    filter: brightness(1.5);
  }
  to {
    transform: none;
    filter: none;
  }
}
`;

/**
 * `motionStyles` turns animation and transitions off for readers who prefer
 * reduced motion.
 */
export const motionStyles = `
@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation: none !important;
    transition: none !important;
  }
}
`;
