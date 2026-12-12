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
import { boardStyles, motionStyles, themeStyles } from './base-styles';

/**
 * `presenceStyles` is `<yorkie-presence>`'s Shadow DOM stylesheet: the
 * shared board strip set compact like the counter's, so it sits in a
 * header or a meta line, with the avatar dots and the Quiet and Draw
 * toggles on the board. The dots are the only color the widget adds, and
 * only from the visitor palette, which was checked against the board.
 */
export const presenceStyles = `
:host {
  display: inline-block;
  max-inline-size: 100%;
  vertical-align: middle;
}
:host([hidden]) {
  display: none;
}
${themeStyles}

${boardStyles}

.w {
  font-size: max(13px, 1em);
  line-height: 1.2;
}
.board {
  gap: 0.4em 1em;
  padding: 0.3em 0.55em;
  font-size: 0.75em;
  letter-spacing: 0.06em;
}
.unit {
  gap: 0.45em;
}
.here-label,
.status {
  white-space: nowrap;
}
.flap {
  font-size: 1.3em;
}

/* Avatar dots, as tall as a flap tile (1.3em x 1.45em), set close so the
   stack reads as one group. */
.stack {
  display: inline-flex;
  align-items: center;
  gap: 0.25em;
}
.stack:empty {
  display: none;
}
.avatar {
  display: inline-grid;
  place-items: center;
  inline-size: 1.9em;
  block-size: 1.9em;
  border-radius: 50%;
  background: var(--c);
  color: var(--t);
  font-size: 1em;
  letter-spacing: 0;
  text-transform: none;
}
/* The visitor's own dot: a ring in the board's figures, clear of the fill,
   so "you" reads without a word or a new color. */
.avatar.self {
  margin-inline-end: 0.3em;
  outline: 1.5px solid var(--board-fg);
  outline-offset: 1.5px;
}
.rest {
  padding-inline-start: 0.15em;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0;
}

/* Quiet and Draw: icon toggles in the board's muted figures, filled with
   the figures when on, like a pressed reaction chip. 24px targets that
   overhang the strip's padding rather than growing it. */
.tools {
  display: inline-flex;
  gap: 2px;
  margin-block: -4px;
}
.tools:not(:has(.tool:not([hidden]))) {
  display: none;
}
.tool {
  display: inline-grid;
  place-items: center;
  inline-size: 24px;
  block-size: 24px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: none;
  color: var(--muted);
  cursor: pointer;
  transition:
    background-color 160ms var(--ease),
    color 160ms var(--ease);
}
.tool svg {
  display: block;
}
.tool:hover {
  background: var(--tile);
  color: var(--board-fg);
}
.tool[aria-pressed='true'] {
  background: var(--board-fg);
  color: var(--board-bg);
}

.w[data-phase='live'] .end {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
button {
  font: inherit;
}
.again {
  cursor: pointer;
}

/* Setup message, for the developer only. */
.notice {
  max-inline-size: 32em;
  margin: 8px 0 0;
  padding: 10px 12px;
  border: var(--hair) dashed var(--ink-soft);
  border-radius: var(--radius);
  font: 0.94em/1.5 var(--ui);
  letter-spacing: normal;
}
.notice code {
  font: 0.92em var(--mono);
}
.notice a {
  color: inherit;
  text-decoration-thickness: var(--hair);
  text-underline-offset: 3px;
}

${motionStyles}

@media (forced-colors: active) {
  .board,
  .flap,
  .avatar {
    border: 1px solid CanvasText;
  }
  .tool[aria-pressed='true'] {
    background: Highlight;
    color: HighlightText;
  }
}
`;
