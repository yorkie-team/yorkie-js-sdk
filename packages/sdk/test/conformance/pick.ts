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

// A port of the Go runner's pick.go. A pick step stands for one edit an
// editor user could make on the view of its replica when the step runs: the
// runner lists the edits of the test space's op library on that view (type,
// Enter, delete, style, insert an image, paste blocks, merge, Backspace
// join, a selection across blocks) and takes one by the step's seed. The
// candidate list, its order and the seed's choice match Go's exactly.

import { mulberry32 } from './generator';
import { htmlUnescape } from './near';
import type { ScriptNode, TreeOp } from './runner';

const TextType = 'text';

/**
 * `PickRules` are the content rules picks follow. A view whose root is
 * `content` uses the Zero editor's rules, any other view the plain ones.
 */
type PickRules = {
  accept: Record<string, Array<string>>;
  textBlocks: Set<string>;
  split2: Set<string>;
  img: string;
  block: (text: string) => ScriptNode;
};

const PlainPickRules: PickRules = {
  accept: {
    root: ['p', 'h1', 'ul', 'table'],
    p: [TextType, 'span', 'img'],
    h1: [TextType, 'span', 'img'],
    span: [TextType],
    ul: ['li'],
    li: ['p', 'ul'],
    table: ['tr'],
    tr: ['td'],
    td: ['p'],
  },
  textBlocks: new Set(['p', 'h1']),
  split2: new Set(['p', 'li']),
  img: 'img',
  block: (text) => ({ type: 'p', children: [{ type: TextType, value: text }] }),
};

const ZeroPickRules: PickRules = {
  accept: {
    content: ['paragraph', 'table'],
    paragraph: ['inline-text', 'inline-image'],
    'inline-text': [TextType],
    table: ['table-row'],
    'table-row': ['table-cell'],
    'table-cell': ['paragraph'],
  },
  textBlocks: new Set(['paragraph']),
  split2: new Set(['paragraph']),
  img: 'inline-image',
  block: (text) => ({
    type: 'paragraph',
    children: [
      { type: 'inline-text', children: [{ type: TextType, value: text }] },
    ],
  }),
};

const TableTypes = new Set(['table', 'tr', 'td', 'table-row', 'table-cell']);

/** `takes` tells whether `parent` accepts `child` under the pick rules. */
function takes(pr: PickRules, parent: string, child: string): boolean {
  return (
    Object.prototype.hasOwnProperty.call(pr.accept, parent) &&
    pr.accept[parent].includes(child)
  );
}

/**
 * `VNode` is a node of a parsed view: its type, text (text nodes),
 * children, parent and the tree index right before it (a text: its first
 * character).
 */
type VNode = {
  typ: string;
  text: string;
  kids: Array<VNode>;
  parent?: VNode;
  start: number;
  size: number;
};

/** `newNode` makes a view node of the given type under `parent`. */
function newNode(typ: string, text = '', parent?: VNode): VNode {
  return { typ, text, kids: [], parent, start: 0, size: 0 };
}

const isText = (n: VNode) => n.typ === TextType;

/**
 * `parseView` parses a view XML into nodes with tree indexes: the root's
 * own tags take no index, every other tag one and every character its
 * UTF-16 length (the units nearIndex counts too).
 */
function parseView(xml: string): VNode | undefined {
  let root: VNode | undefined;
  const stack: Array<VNode> = [];
  for (let i = 0; i < xml.length; ) {
    if (xml[i] === '<') {
      const j = xml.indexOf('>', i);
      if (j < 0) break;
      const tag = xml.slice(i + 1, j);
      i = j + 1;
      if (tag.startsWith('/')) {
        stack.pop();
        continue;
      }
      const self = tag.endsWith('/');
      let name = self ? tag.slice(0, -1) : tag;
      const k = name.search(/[ \t]/);
      if (k >= 0) name = name.slice(0, k);
      const n = newNode(name);
      if (stack.length === 0) {
        root = n;
      } else {
        const p = stack[stack.length - 1];
        n.parent = p;
        p.kids.push(n);
      }
      if (!self) stack.push(n);
      continue;
    }
    let j = xml.indexOf('<', i);
    if (j < 0) j = xml.length;
    if (stack.length > 0) {
      const p = stack[stack.length - 1];
      p.kids.push(newNode(TextType, htmlUnescape(xml.slice(i, j)), p));
    }
    i = j;
  }
  if (root) place(root, 0, true);
  return root;
}

/** `place` sets the start of `n` and its descendants and returns its size. */
function place(n: VNode, start: number, top: boolean): number {
  n.start = start;
  if (isText(n)) {
    // a JS string's length is its UTF-16 length
    n.size = n.text.length;
    return n.size;
  }
  let idx = start;
  if (!top) idx++;
  for (const c of n.kids) idx += place(c, idx, false);
  n.size = idx - start;
  if (!top) n.size++;
  return n.size;
}

/** `within` tells whether `n` sits inside an element of one of `types`. */
function within(n: VNode, types: Set<string>): boolean {
  for (let p = n.parent; p; p = p.parent) {
    if (types.has(p.typ)) return true;
  }
  return false;
}

/** `blockOf` is the nearest text block holding n, or undefined. */
function blockOf(n: VNode, pr: PickRules): VNode | undefined {
  for (let p = n.parent; p; p = p.parent) {
    if (pr.textBlocks.has(p.typ)) return p;
  }
  return undefined;
}

/** `PickMarks` are the characters replica r types. */
const PickMarks = ['x', 'y', 'w', 'v'];

/** `pickMark` is the character replica `r` types. */
function pickMark(r: number): string {
  return PickMarks[r % PickMarks.length];
}

/** `pickCandidates` lists the edits replica r could make on a view. */
export function pickCandidates(xml: string, r: number): Array<TreeOp> {
  const root = parseView(xml);
  if (!root) return [];
  const pr = root.typ === 'content' ? ZeroPickRules : PlainPickRules;
  const mark = pickMark(r);
  const attrs = (): Record<string, string> => ({ k: 'v' + mark });
  const img = (): Array<ScriptNode> => [{ type: pr.img }];
  const pq = (): Array<ScriptNode> => [pr.block('P'), pr.block('Q')];
  const out: Array<TreeOp> = [];
  const add = (op: TreeOp) => out.push(op);
  const edit = (from: number, to: number, more: Partial<TreeOp> = {}) =>
    add({ op: 'edit', from, to, ...more } as TreeOp);

  const texts: Array<VNode> = [];
  const elems: Array<VNode> = [];
  const walk = (n: VNode) => {
    for (const c of n.kids) {
      if (isText(c)) {
        texts.push(c);
      } else {
        elems.push(c);
        walk(c);
      }
    }
  };
  walk(root);

  for (const t of texts) {
    const p = t.parent!;
    for (const off of [0, Math.trunc(t.size / 2), t.size]) {
      const i = t.start + off;
      edit(i, i, { text: mark });
      edit(i, i, { split: 1 });
      const g = p.parent;
      if (g && g !== root && pr.split2.has(g.typ)) edit(i, i, { split: 2 });
      if (takes(pr, p.typ, pr.img)) edit(i, i, { contents: img() });
    }
    const half = Math.trunc(t.size / 2);
    if (t.size >= 1) {
      edit(t.start + half, t.start + half + 1);
      edit(t.start + t.size - 1, t.start + t.size, { text: '가' });
    }
    if (t.size >= 2) {
      edit(t.start, t.start + t.size);
      edit(t.start + half, t.start + t.size, { text: mark });
    }
  }
  for (const e of elems) {
    const a = e.start;
    const b = e.start + e.size;
    const parent = e.parent!;
    edit(a, b);
    add({ op: 'style', from: a, to: a + 1, attrs: attrs() });
    add({ op: 'removeStyle', from: a, to: a + 1, keys: ['k'] });
    if (e.kids.length === 0 && takes(pr, e.typ, TextType)) {
      edit(a + 1, a + 1, { text: mark });
    }
    if (takes(pr, parent.typ, pr.img)) edit(a, a, { contents: img() });
    if (pr.textBlocks.has(e.typ) && takes(pr, parent.typ, e.typ)) {
      edit(a, a, { contents: pq() });
    }
    const sibs = parent.kids;
    for (let k = 0; k < sibs.length; k++) {
      const s = sibs[k];
      if (s !== e || k + 1 >= sibs.length || isText(sibs[k + 1])) continue;
      add({ op: 'style', from: a, to: b + 1, attrs: attrs() });
      if (sibs[k + 1].typ === e.typ) edit(b - 1, b + 1);
    }
  }
  for (let k = 0; k + 1 < texts.length; k++) {
    const t1 = texts[k];
    const t2 = texts[k + 1];
    const b1 = blockOf(t1, pr);
    const b2 = blockOf(t2, pr);
    if (
      !b1 ||
      !b2 ||
      b1 === b2 ||
      within(t1, TableTypes) ||
      within(t2, TableTypes)
    ) {
      continue;
    }
    const f = t1.start + Math.trunc(t1.size / 2);
    const t = t2.start + Math.trunc(t2.size / 2);
    edit(t1.start + t1.size, t2.start);
    edit(f, t);
    edit(f, t, { text: mark });
    edit(f, t, { contents: pq() });
  }
  return out;
}

/**
 * `pickStep` resolves a pick step on a view: the candidate its seed takes,
 * or undefined when the view offers none.
 */
export function pickStep(
  xml: string,
  st: { r: number; seed: number },
): TreeOp | undefined {
  const cands = pickCandidates(xml, st.r);
  if (!cands.length) return undefined;
  const rnd = mulberry32(st.seed);
  return cands[Math.floor(rnd() * cands.length)];
}
