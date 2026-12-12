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
 * `counterStyles` is `<yorkie-counter>`'s Shadow DOM stylesheet: the shared
 * board strip, set compact so it sits inline in a post's meta line ("Posted
 * · 7 min read · [counter]") as well as on its own in a footer. It themes
 * through the same `--yorkie-board-*` properties as the comments widget.
 */
export const counterStyles = `
:host {
  /* Sized to its content and centered on the line around it, with no outer
     margin, so it can sit in a run of text. */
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
  /* Follows the text it sits in, a meta line's 14-15px included, rather
     than the comments' floor of 15px. */
  font-size: max(13px, 1em);
  line-height: 1.2;
}
.board {
  gap: 0.4em 1em;
  padding: 0.3em 0.55em;
  /* Board labels a step under the comments' 0.8em, so their capitals sit
     near the host's lowercase instead of shouting over a meta line. */
  font-size: 0.75em;
  letter-spacing: 0.06em;
}
.unit {
  gap: 0.45em;
}
.readers-label,
.views-label,
.status {
  white-space: nowrap;
}
/* Smaller figures keep the strip close to one line of the host's text. */
.flap {
  font-size: 1.3em;
}
/* The point in a compact face (1.2M) is a narrow mark between tiles, not a
   flap of its own. */
.flap.sep {
  width: 0.3em;
  margin-inline: -1px;
  background: none;
}
/* Live is the amber dot's to say; the status word stays for screen
   readers and shows in every other phase. */
.w[data-phase='live'] .end {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
button {
  margin: 0;
  font: inherit;
  cursor: pointer;
}
.board:focus {
  outline: none;
}
.board:focus-visible {
  outline: 2px solid var(--focus);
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
  .flap:not(.sep) {
    border: 1px solid CanvasText;
  }
}
`;
