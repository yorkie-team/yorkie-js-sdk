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
 * `styles` is the widget's Shadow DOM stylesheet. The list and composer
 * inherit the host's font, color and ground; only the board strip owns
 * colors, through `--yorkie-board-bg`, `--yorkie-board-fg` and
 * `--yorkie-board-live`. Without `--yorkie-board-fg`, the figures take
 * flap white on a dark board and board ink on a light one (`data-board`). Rules are one device pixel in currentColor, in
 * four inks: full, text (small secondary text), soft (outlines) and rule.
 */
export const styles = `
:host {
  display: block;
  container-type: inline-size;
  /* A page with no column of its own still gets a reading measure; on a
     zero-CSS page at 1440 the widget ran 1424px wide. 50rem leaves the
     columns of the themes tried (688px to minima's 800px) alone. Start-
     aligned, like the text around it. */
  max-inline-size: var(--yorkie-max-width, 50rem);
  /* Sets the thread apart from the article's last paragraph. It collapses
     with a host margin, and an author's own heading right above already
     does the job. */
  margin-block-start: 2.5em;
}
:host(:state(after-heading)) {
  margin-block-start: 0;
}
:host([hidden]) {
  display: none;
}
${themeStyles}

${boardStyles}

/* Composer */
.compose {
  display: grid;
  grid-template-columns: 150px minmax(0, 1fr) auto;
  gap: 8px 10px;
  margin: 16px 0 6px;
  align-items: start;
}
input,
textarea {
  min-height: 44px;
  margin: 0;
  padding: 10px 12px;
  border: var(--hair) solid var(--ink-soft);
  border-radius: var(--radius);
  background: color-mix(in srgb, currentColor 3%, transparent);
  color: inherit;
  font: inherit;
  /* iOS Safari zooms into a field set under 16px on focus. */
  font-size: max(16px, 1em);
  caret-color: var(--focus);
}
input:hover,
textarea:hover {
  border-color: currentColor;
}
input:focus-visible,
textarea:focus-visible {
  outline-offset: 1px;
}
textarea {
  display: block;
  width: 100%;
  max-height: 16em;
  resize: none;
  field-sizing: content;
  scrollbar-color: var(--ink-soft) transparent;
  scrollbar-width: thin;
}
::placeholder {
  color: var(--ink-text);
  opacity: 1;
}
button {
  margin: 0;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
button:disabled {
  cursor: not-allowed;
}
.post {
  min-height: 44px;
  padding: 0 18px;
  border: 0;
  border-radius: var(--radius);
  background: var(--board-bg);
  color: var(--board-fg);
  font: 600 0.94em/1 var(--ui);
  transition: background-color 160ms var(--ease);
}
.post:hover:not(:disabled) {
  background: var(--tile);
}
/* On a dark host the lifted board ink sits too close to the ground and
   read as a secondary control; Post takes the flap white instead. A light
   board already stands off a dark ground and keeps its own fill. */
.w.dark:not([data-board='light']) .post {
  background: var(--board-fg);
  color: var(--board-bg);
}
.w.dark:not([data-board='light']) .post:hover:not(:disabled) {
  background: color-mix(in srgb, var(--board-fg), var(--board-bg) 10%);
}
.post:disabled {
  opacity: 0.55;
}
.hint {
  grid-column: 2 / -1;
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin: 0;
  color: var(--ink-text);
  font: 0.8em/1.4 var(--ui);
}
kbd {
  font: inherit;
}
/* A touch keyboard has no shortcut to name. */
@media (hover: none) and (pointer: coarse) {
  .keys {
    display: none;
  }
}
.left.low {
  color: inherit;
}
/* What happens to the name, until a post has saved one. */
.note {
  grid-column: 1 / -1;
  margin: 0;
  color: var(--ink-text);
  font: 0.8em/1.4 var(--ui);
}
.error {
  grid-column: 1 / -1;
  margin: 0;
  color: var(--danger);
  font: 0.87em/1.4 var(--ui);
}

/* Notices: connecting, empty, offline, failure, configuration */
.notice {
  margin: 0;
  padding: 18px 0;
  border-bottom: var(--hair) solid var(--ink-rule);
  color: var(--ink-text);
}
.notice strong {
  color: currentColor;
}
.w[data-phase='config'] .notice {
  /* The composer is hidden; keep its 16px below the strip. */
  margin-top: 16px;
  padding: 16px;
  border: var(--hair) dashed var(--ink-soft);
  border-radius: var(--radius);
  color: inherit;
  font: 0.94em/1.5 var(--ui);
}
.notice code {
  font: 0.92em var(--mono);
}
.notice a {
  color: inherit;
  text-decoration-thickness: var(--hair);
  text-underline-offset: 3px;
}

/* Rows */
.rows {
  margin: 0;
  padding: 0;
  list-style: none;
}
.row {
  position: relative;
  isolation: isolate;
  display: grid;
  /* The message track takes the rest and the body caps itself at a
     reading measure, so every row's time ends on the same right edge as
     Post; a 70ch track ended each row's time at its own width. */
  grid-template-columns: minmax(0, 120px) minmax(0, 1fr) max-content;
  gap: 4px 16px;
  align-items: baseline;
  padding: 14px 0;
  border-bottom: var(--hair) solid var(--ink-rule);
}
.row.pending {
  border-bottom-style: dashed;
  border-bottom-color: var(--ink-soft);
}
.row.arrived::before {
  content: '';
  position: absolute;
  /* Inside the row box: a wash reaching into the gutter broke the column
     edge that themes align everything to. */
  inset: 0;
  z-index: -1;
  border-radius: 2px;
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--live) 18%, transparent),
    transparent 60%
  );
  /* Holds for about two seconds, then fades. */
  animation: wash 1.2s ease-in 2s forwards;
  pointer-events: none;
}
/* On a dark ground the amber wash reads as a brown smudge; a 2px amber
   underline, fading out the same way, marks the arrival instead. A rail
   at the left edge would cut into the name. */
.w.dark .row.arrived::before {
  background: linear-gradient(90deg, var(--live), transparent 60%) bottom /
    100% 2px no-repeat;
}
@keyframes wash {
  to {
    opacity: 0;
  }
}
.row:focus-visible {
  outline-offset: -2px;
}
.who {
  font: 600 0.94em/1.5 var(--ui);
}
.msg {
  min-width: 0;
}
.body {
  max-width: 70ch;
  margin: 0;
  white-space: pre-wrap;
}
.sending {
  margin: 4px 0 0;
  color: var(--ink-text);
  font: 0.8em/1.4 var(--ui);
}
.side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  justify-self: end;
}
/* The time line; add leads the time here on rows with no reactions. */
.line {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
/* The time's baseline is the row's, so the name and time stay aligned. */
.line > .t {
  align-self: baseline;
}
/* Takes no more height than the time; the 26px target is unchanged. */
.line > .add {
  margin-block: -3px;
}
.t {
  display: inline-flex;
  font: 500 0.87em/1.54 var(--ui);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
/* At rest a time is plain soft text, tabular but not spaced out, so the
   heaviest ink in the list stays the board. */
.t b,
.t i {
  color: var(--ink-text);
  font-weight: 500;
  font-style: normal;
  text-align: center;
}
/* An arriving row's digits open into 1em slots and flip in on board tiles
   (the lifted ink on dark hosts, as on the strip), then the tiles settle
   and the slots close back to plain text as the wash fades, so nothing
   jumps when the row stops arriving. */
.row.arrived .t {
  gap: 2px;
  animation: close-slots 1.2s ease-in 2s forwards;
}
.row.arrived .t b {
  min-width: 1em;
  border-radius: 2px;
  background: var(--board-bg);
  color: var(--board-fg);
  animation:
    flip 520ms var(--ease) both,
    settle 1.2s ease-in forwards;
  animation-delay: calc(var(--i, 0) * 70ms), 2s;
}
@keyframes close-slots {
  to {
    gap: 0;
  }
}
@keyframes settle {
  to {
    min-width: 0;
    background-color: transparent;
    color: var(--ink-text);
  }
}

.older {
  display: block;
  min-height: 44px;
  margin: 0;
  padding: 10px 0;
  border: 0;
  background: none;
  color: var(--ink-text);
  text-decoration: underline;
  text-decoration-thickness: var(--hair);
  text-underline-offset: 3px;
}
.older:hover {
  color: inherit;
}

/* Reactions */
.rx {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
.chip,
.add {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 26px;
  min-height: 26px;
  padding: 3px 9px;
  border: var(--hair) solid var(--ink-soft);
  border-radius: 13px;
  background: transparent;
  font: 0.8em/1 var(--ui);
  font-variant-numeric: tabular-nums;
  transition:
    background-color 160ms var(--ease),
    color 160ms var(--ease);
}
.add {
  padding: 3px 6px;
  color: var(--ink-soft);
}
/* Emoji fonts differ per OS in size and ascent; a fixed box gives every
   chip the same height and baseline. */
.chip .e {
  display: inline-block;
  width: 1.25em;
  height: 1.25em;
  line-height: 1.25;
  text-align: center;
}
.chip:hover:not([aria-pressed='true']),
.add:hover {
  background: color-mix(in srgb, currentColor 8%, transparent);
  color: inherit;
}
.chip[aria-pressed='true'] {
  border-color: var(--board-bg);
  background: var(--board-bg);
  color: var(--board-fg);
}
.w.dark:not([data-board='light']) .chip[aria-pressed='true'] {
  border-color: var(--board-fg);
  background: var(--board-fg);
  color: var(--board-bg);
}
.add[aria-expanded='true'] {
  color: inherit;
  border-color: currentColor;
}
.add svg {
  width: 1.35em;
  height: 1.35em;
}
/* With a mouse, the add chip repeats on every row; at rest it is the
   glyph alone, and its outline comes back on row hover and on focus.
   Touch has no hover to find it by, so it stays outlined there. */
@media (hover: hover) and (pointer: fine) {
  .add {
    border-color: transparent;
    transition:
      background-color 160ms var(--ease),
      border-color 160ms var(--ease),
      color 160ms var(--ease);
  }
  .row:hover .add,
  .row:focus-within .add,
  .add:focus-visible {
    border-color: var(--ink-soft);
  }
  .row .add[aria-expanded='true'] {
    border-color: currentColor;
  }
}

/* Delete: an outline control, filled only once armed */
.del {
  min-height: 24px;
  padding: 4px 8px;
  border: var(--hair) solid var(--ink-soft);
  border-radius: var(--radius);
  background: transparent;
  color: var(--ink-text);
  font: 600 0.8em/1 var(--ui);
}
.del:hover {
  border-color: currentColor;
  color: inherit;
}
.del[data-armed] {
  border-color: var(--danger);
  background: var(--danger);
  color: var(--danger-ink);
}

/* Footer */
.foot {
  margin: 14px 0 0;
  text-align: right;
  font: 0.8em/1.4 var(--ui);
}
.foot a {
  color: var(--ink-text);
  text-decoration-thickness: var(--hair);
  text-underline-offset: 3px;
}
.foot a:hover {
  color: inherit;
}

@container (max-width: 560px) {
  .compose {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .compose input,
  .compose textarea {
    grid-column: 1 / -1;
  }
  .post {
    grid-row: 3;
    grid-column: 2;
  }
  .hint {
    grid-row: 3;
    grid-column: 1;
    align-self: center;
    flex-direction: column;
    gap: 2px;
  }
}
/* Phones: one line fit a 358px column only with one-digit counts, and a
   wrap dropped the status to the second line, away from its dot. The board
   takes two lines on purpose instead: the dot, Reading now and the status
   on the first, Comments under Reading now. */
@container (max-width: 400px) {
  .w[data-strip='full'] .pair {
    display: contents;
  }
  .w[data-strip='full'] .end {
    order: 1;
  }
  .w[data-strip='full'] .pair > .unit {
    order: 2;
    flex-basis: 100%;
    padding-inline-start: calc(0.6em + 6px);
  }
}
@container (max-width: 480px) {
  /* Tighter tracking and gaps keep the board's lines short. */
  .board {
    gap: 8px 12px;
    padding: 9px 10px;
    letter-spacing: 0.04em;
  }
  .unit {
    gap: 6px;
  }
  .row {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 6px 12px;
  }
  .who {
    grid-column: 1;
    grid-row: 1;
  }
  /* The time line stays top right; Delete ends the last line, so the
     visual order matches the tab order. Rows below the name are
     auto-placed so a hidden "Sending…" or reactions line leaves no empty
     track. */
  .side,
  .msg {
    display: contents;
  }
  .line {
    grid-column: 2;
    grid-row: 1;
    justify-self: end;
  }
  .body,
  .sending {
    grid-column: 1 / -1;
  }
  .sending {
    margin-top: 0;
  }
  .rx {
    grid-column: 1;
    margin-top: 2px;
  }
  .row:not(:has(.del)) .rx {
    grid-column: 1 / -1;
  }
  .del {
    grid-column: 2;
    align-self: end;
    justify-self: end;
  }
}

${motionStyles}
@media (forced-colors: active) {
  .board,
  .flap,
  .row.arrived .t b,
  .post,
  .chip[aria-pressed='true'] {
    border: 1px solid CanvasText;
  }
  .w[data-strip='quiet'] .board {
    border: 0;
  }
}
`;
