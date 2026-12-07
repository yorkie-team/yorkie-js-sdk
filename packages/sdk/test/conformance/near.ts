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

// A port of the Go runner's near.go: the two must resolve a near step to
// the same edit on the same view XML.

import type { TreeOp } from './runner';

/** `NearDos` are the actions a near step may take. */
export const NearDos = new Set(['type', 'enter', 'enter2', 'style']);

export type NearStep = {
  find: string;
  do: string;
  text?: string;
  attrs?: Record<string, string>;
};

const NamedEntities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/**
 * `htmlUnescape` undoes the entities Go's html.UnescapeString knows best:
 * numeric references and the common named ones. View XML escapes nothing in
 * text, so this only matters for text that itself looks like an entity.
 */
export function htmlUnescape(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(
    /&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g,
    (m, body: string) => {
      if (body[0] === '#') {
        const hex = body[1] === 'x' || body[1] === 'X';
        const cp = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
        if (!(cp > 0 && cp <= 0x10ffff) || (cp >= 0xd800 && cp <= 0xdfff)) {
          return '�';
        }
        return String.fromCodePoint(cp);
      }
      return Object.prototype.hasOwnProperty.call(NamedEntities, body)
        ? NamedEntities[body]
        : m;
    },
  );
}

/**
 * `nearIndex` finds the first marker code point in a view XML and returns
 * the tree index right after it and the index of the open tag of the
 * element that holds it (-1 under the root). The root's own tags take no
 * index; every other tag takes one, and every character its UTF-16 length.
 */
export function nearIndex(
  xml: string,
  marker: string,
): { after: number; open: number } | undefined {
  const stack: Array<number> = [];
  let idx = 0;
  for (let i = 0; i < xml.length; ) {
    if (xml[i] === '<') {
      const j = xml.indexOf('>', i);
      if (j < 0) return undefined;
      const tag = xml.slice(i, j + 1);
      i = j + 1;
      if (tag.startsWith('</')) {
        stack.pop();
        if (stack.length > 0) idx++;
      } else if (tag.endsWith('/>')) {
        if (stack.length > 0) idx += 2;
      } else if (stack.length === 0) {
        stack.push(-1);
      } else {
        stack.push(idx);
        idx++;
      }
      continue;
    }
    let j = xml.indexOf('<', i);
    if (j < 0) j = xml.length;
    for (const c of htmlUnescape(xml.slice(i, j))) {
      idx += c.length;
      if (c === marker) return { after: idx, open: stack[stack.length - 1] };
    }
    i = j;
  }
  return undefined;
}

/**
 * `nearStep` resolves a near step against the view XML of its replica: the
 * edit or style it stands for, or undefined when the marker is not in the
 * view (or, for style, sits right under the root).
 */
export function nearStep(xml: string, st: NearStep): TreeOp | undefined {
  const marker = String.fromCodePoint(st.find.codePointAt(0)!);
  const found = nearIndex(xml, marker);
  if (!found) return undefined;
  const { after, open } = found;
  switch (st.do) {
    case 'type':
      return { op: 'edit', from: after, to: after, text: st.text };
    case 'enter':
      return { op: 'edit', from: after, to: after, split: 1 };
    case 'enter2':
      return { op: 'edit', from: after, to: after, split: 2 };
    case 'style':
      if (open < 0) return undefined;
      return { op: 'style', from: open, to: open + 1, attrs: st.attrs ?? {} };
  }
  return undefined;
}
