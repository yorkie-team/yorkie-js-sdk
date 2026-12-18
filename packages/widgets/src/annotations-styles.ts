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
 * count as a button to the next open note, the Annotate and Hide notes
 * toggles and, while annotating, the pen chip with its popover of colors,
 * sizes and eraser, and a caption under the strip. Swatches are the only
 * color the strip adds, from the visitor palette checked against the board.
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
  position: relative;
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

.w {
  /* The outline of the board's controls, as on the cards' buttons: about
     3.5:1 against the default board. */
  --outline: color-mix(in srgb, var(--board-fg) 40%, transparent);
}

/* The count opens the next open note. It keeps the unit's look; a hairline
   ring on hover says it acts, and it never dims, even with nothing open. */
.count {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  margin: -3px -5px;
  padding: 3px 5px;
  border: 0;
  border-radius: 3px;
  background: none;
  color: inherit;
  font: inherit;
  letter-spacing: inherit;
  text-transform: inherit;
  cursor: pointer;
  transition: box-shadow 160ms var(--ease);
}
.count:hover:not(:disabled) {
  box-shadow: inset 0 0 0 1px var(--outline);
}
.count:disabled {
  cursor: default;
}

/* Toggles: the presence strip's, with Annotate spelled out since it is the
   strip's main action. 24px targets that overhang the strip's padding. */
.tools {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-block: -4px;
}
/* The pen popover hangs below the widget's box in line with its chip: a
   second board, only while picking, so the strip never carries the whole
   row. The caption gives way to it. */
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
  font-size: 0.75em;
}
.pens :focus-visible {
  outline-color: var(--board-fg);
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
/* Annotate reads as the strip's action at rest: its word in the figures
   inside a hairline outline. Pressed, it fills like the other toggles. */
.tool.annotate {
  padding-inline: 0.5em 0.6em;
  color: var(--board-fg);
  box-shadow: inset 0 0 0 1px var(--outline);
}
.tool .icon {
  display: contents;
}
.tool svg {
  display: block;
  flex: none;
}
.tool:hover {
  background: var(--tile);
  color: var(--board-fg);
}
.tool[aria-pressed='true'],
.tool.annotate.on {
  background: var(--board-fg);
  color: var(--board-bg);
  box-shadow: none;
}
.tool[hidden] {
  display: none;
}
.tool:disabled {
  opacity: 0.5;
  cursor: default;
}
.tool:disabled:hover {
  background: none;
  color: var(--muted);
}
.tool.annotate:disabled:hover {
  color: var(--board-fg);
}
/* The pen chip: the current swatch and size, or the eraser, with a caret
   for the popover it opens. */
.chip {
  gap: 5px;
  padding-inline: 6px 5px;
  color: var(--board-fg);
}
/* The chip keeps its slot at rest, so turning Annotate on does not rewrap
   the strip and move the page. */
.chip[inert] {
  visibility: hidden;
}
.chip svg:last-child {
  color: var(--muted);
}
/* "Pin only", first in the popover on touch: the pin icon and the words. */
.tool.pin-only {
  padding-inline: 0.5em 0.6em;
  font-family: var(--ui);
  font-weight: 500;
  letter-spacing: normal;
  text-transform: none;
}
.chip[aria-expanded='true'] {
  background: var(--tile);
}
.chip-swatch,
.swatch::before {
  content: '';
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--c);
}
/* A size: a dot as wide as the stroke. */
.chip-size,
.size::before {
  content: '';
  width: calc(var(--s) * 1px + 2px);
  height: calc(var(--s) * 1px + 2px);
  border-radius: 50%;
  background: currentColor;
}
/* One selection style in the popover: the picked swatch, size or eraser is
   ringed in the figures, never filled. */
.pens .tool[aria-pressed='true'] {
  background: none;
  color: var(--board-fg);
  box-shadow: inset 0 0 0 1.5px var(--board-fg);
}
.pens .tool[aria-pressed='true']:hover {
  background: var(--tile);
}

/* A finger needs more than 24px: the popover's items grow to 32px, and the
   row wraps within the screen on a narrow phone. */
@media (pointer: coarse) {
  .pens {
    flex-wrap: wrap;
    row-gap: 2px;
    inline-size: max-content;
    max-inline-size: calc(100vw - 16px);
    box-sizing: border-box;
  }
  .pens .tool {
    min-inline-size: 32px;
    block-size: 32px;
  }
}
/* On a phone the popover takes two rows: "Pin only" and the colors, then
   the sizes and the eraser. */
@media (pointer: coarse) and (max-width: 480px) {
  .pens .sep.after-colors {
    flex-basis: 100%;
    block-size: 0;
    margin: 0;
    background: none;
  }
}

/* While annotating, until the first stroke or pin, one line under the
   strip says what to do. It hangs over the page like the pen popover, on
   the board's surface so it reads over any content, and out of the flow:
   a line pushed into the page would move the area under the pen. */
.caption {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 1;
  inline-size: max-content;
  max-inline-size: calc(100vw - 16px);
  box-sizing: border-box;
  margin: 0;
  padding: 3px 8px;
  border-radius: var(--radius);
  background: var(--board-bg);
  color: var(--board-fg);
  font: max(12px, 0.75em) / 1.4 var(--ui);
  letter-spacing: normal;
}
.caption[hidden] {
  display: none;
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
  .pens,
  .caption {
    border: 1px solid CanvasText;
  }
  .tool[aria-pressed='true'],
  .tool.annotate.on {
    background: Highlight;
    color: HighlightText;
  }
  /* Outlines and rings are box-shadows, which forced colors drop; borders
     leave the outline to the focus ring. */
  .tool.annotate,
  .chip {
    border: 1px solid ButtonText;
  }
  .pens .tool[aria-pressed='true'] {
    background: none;
    color: ButtonText;
    border: 2px solid Highlight;
  }
  .swatch::before,
  .chip-swatch {
    forced-color-adjust: none;
  }
}
`;
