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
 * `annotationsStyles` is `<yorkie-annotations>`'s Shadow DOM stylesheet:
 * the shared board strip set compact like the presence strip, with the
 * Annotate and Hide notes toggles and, while annotating, the pen's colors,
 * sizes and eraser. Swatches are the only color the strip adds, from the
 * visitor palette checked against the board.
 */
export const annotationsStyles = `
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
.notes-label,
.open-label,
.status {
  white-space: nowrap;
}
.open-label {
  color: var(--muted);
}
.flap {
  font-size: 1.3em;
}

/* Toggles: the presence strip's, with Annotate spelled out since it is the
   strip's main action. 24px targets that overhang the strip's padding. */
.tools {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-block: -4px;
}
.board {
  position: relative;
}
/* The pen row hangs below the strip while annotating, a second board, so
   turning Annotate on never widens the strip and reflows the host's line
   (or the area under the notes). */
.pens {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
  border-radius: var(--radius);
  background: var(--board-bg);
  color: var(--board-fg);
}
.pens[hidden] {
  display: none;
}
.pens .sep {
  width: 1px;
  height: 16px;
  margin-inline: 2px;
  background: color-mix(in srgb, var(--board-fg) 25%, transparent);
}
.tool {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.4em;
  min-inline-size: 24px;
  block-size: 24px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: none;
  color: var(--muted);
  font: inherit;
  letter-spacing: inherit;
  text-transform: inherit;
  cursor: pointer;
  transition:
    background-color 160ms var(--ease),
    color 160ms var(--ease);
}
.tool.annotate {
  padding-inline: 0.5em 0.6em;
}
.tool svg {
  display: block;
  flex: none;
}
.tool:hover {
  background: var(--tile);
  color: var(--board-fg);
}
.tool[aria-pressed='true'] {
  background: var(--board-fg);
  color: var(--board-bg);
}
.tool:disabled {
  opacity: 0.5;
  cursor: default;
}
.tool:disabled:hover {
  background: none;
  color: var(--muted);
}
/* A swatch: the pen's color as a dot, ringed in the figures when picked. */
.swatch::before {
  content: '';
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--c);
}
.swatch[aria-pressed='true'] {
  background: none;
  box-shadow: inset 0 0 0 1.5px var(--board-fg);
}
/* A size: a dot as wide as the stroke. */
.size::before {
  content: '';
  width: calc(var(--s) * 1px + 2px);
  height: calc(var(--s) * 1px + 2px);
  border-radius: 50%;
  background: currentColor;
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
  .flap {
    border: 1px solid CanvasText;
  }
  .tool[aria-pressed='true'] {
    background: Highlight;
    color: HighlightText;
  }
  .swatch::before {
    forced-color-adjust: none;
  }
}
`;
