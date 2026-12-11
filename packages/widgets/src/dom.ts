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

const templates = new Map<string, HTMLTemplateElement>();

/**
 * `fromTemplate` clones static markup, parsing each piece once per page.
 */
export function fromTemplate(html: string): DocumentFragment {
  let tpl = templates.get(html);
  if (!tpl) {
    tpl = document.createElement('template');
    // Static markup only: nothing a visitor typed ever reaches innerHTML.
    tpl.innerHTML = html;
    templates.set(html, tpl);
  }
  return tpl.content.cloneNode(true) as DocumentFragment;
}

/**
 * `el` creates an element with an optional class and text content.
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
