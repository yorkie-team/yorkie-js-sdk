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
 * Change events of a FlatTree. An operation speaks of tokens, so what
 * happened in the tree is found by comparing the view before and after a
 * change: fine-grained candidates in the smallest window (text, nodes,
 * split, merge, style), then a node replace inside the window, and the
 * changed top-level blocks replaced as a fallback. The caller applies the
 * fine changes to "before" and keeps them only when that gives "after".
 * Positions are indexes of "before". It mirrors yorkie's
 * pkg/document/json/flat_events.go.
 */
import {
  FlatNode,
  FlatTextType,
  FlatView,
} from '@yorkie-js/sdk/src/document/crdt/flat_view';
import type { FlatSchema } from '@yorkie-js/sdk/src/document/crdt/flat_rules';

/** a node of the view as a plain tree */
export type EvNode = {
  type: string;
  value?: string;
  attributes?: Record<string, string>;
  children?: Array<EvNode>;
};

/** `FlatTreeChange` is one change event (index positions of "before"). */
export type FlatTreeChange = {
  kind:
    | 'text'
    | 'nodes'
    | 'replace'
    | 'split'
    | 'merge'
    | 'rangeMerge'
    | 'rangeEdit'
    | 'style'
    | 'block';
  from: number;
  to: number;
  value?: Array<EvNode>;
  splitLevel?: number;
  attributes?: Record<string, string>;
  removedKeys?: Array<string>;
  /** pairs of elements a deletion merged (0: none); with splitLevel it tells a split or a merge without guessing from paths */
  mergeLevel?: number;
};

/**
 * `viewNodes` converts view nodes into plain nodes, adjacent text joined.
 */
function viewNodes(nodes: Array<FlatNode>): Array<EvNode> {
  const out: Array<EvNode> = [];
  for (const n of nodes) {
    if (n.isText()) {
      const v = n.value();
      if (!v) continue;
      const last = out[out.length - 1];
      if (last && last.type === FlatTextType) last.value += v;
      else out.push({ type: FlatTextType, value: v });
      continue;
    }
    const tn: EvNode = { type: n.type, children: viewNodes(n.children) };
    const a = n.attrs();
    if (a && Object.keys(a).length) tn.attributes = a;
    out.push(tn);
  }
  return out;
}

/** `flatTreeOf` is the view as a plain tree (adjacent text joined). */
export function flatTreeOf(v: FlatView): EvNode {
  return { type: v.root.type, children: viewNodes(v.root.children) };
}

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;
const isText = (n: EvNode) => n.type === FlatTextType;
const kids = (n: EvNode) => n.children ?? [];

/**
 * `nodeSize` is the size of a node in Tree indexes.
 */
function nodeSize(n: EvNode): number {
  if (isText(n)) return (n.value ?? '').length;
  return 2 + kids(n).reduce((s, c) => s + nodeSize(c), 0);
}

const sizeOf = (ns: Array<EvNode>) => ns.reduce((s, c) => s + nodeSize(c), 0);

/**
 * `attrsEqual` tells whether two attribute maps are equal.
 */
function attrsEqual(
  a?: Record<string, string>,
  b?: Record<string, string>,
): boolean {
  const ka = Object.keys(a ?? {});
  if (ka.length !== Object.keys(b ?? {}).length) return false;
  return ka.every((k) => (b ?? {})[k] === (a ?? {})[k]);
}

/**
 * `nodeEqual` tells whether two nodes are equal.
 */
function nodeEqual(a: EvNode, b: EvNode): boolean {
  return (
    a.type === b.type &&
    (a.value ?? '') === (b.value ?? '') &&
    attrsEqual(a.attributes, b.attributes) &&
    nodesEqual(kids(a), kids(b))
  );
}

/**
 * `nodesEqual` tells whether two node lists are equal.
 */
function nodesEqual(a: Array<EvNode>, b: Array<EvNode>): boolean {
  return a.length === b.length && a.every((n, i) => nodeEqual(n, b[i]));
}

/**
 * `joined` is a children list with adjacent text joined.
 */
function joined(ns: Array<EvNode>): Array<EvNode> {
  const out: Array<EvNode> = [];
  for (const n of ns) {
    if (isText(n)) {
      if (!n.value) continue;
      const last = out[out.length - 1];
      if (last && isText(last)) {
        out[out.length - 1] = {
          type: FlatTextType,
          value: last.value! + n.value,
        };
        continue;
      }
    }
    out.push(n);
  }
  return out;
}

/**
 * `window` strips the common prefix and suffix of two child lists.
 */
function window(b: Array<EvNode>, a: Array<EvNode>): [number, number] {
  let p = 0;
  while (p < b.length && p < a.length && nodeEqual(b[p], a[p])) p++;
  let s = 0;
  while (
    s < b.length - p &&
    s < a.length - p &&
    nodeEqual(b[b.length - 1 - s], a[a.length - 1 - s])
  )
    s++;
  return [p, s];
}

/**
 * `replaceEdits` replaces [from, to) with the nodes, one change per run of
 * text or elements.
 */
function replaceEdits(
  kind: FlatTreeChange['kind'],
  from: number,
  to: number,
  nodes: Array<EvNode>,
): Array<FlatTreeChange> {
  const out: Array<FlatTreeChange> = [];
  let at = from;
  for (let i = 0; i < nodes.length; ) {
    const text = isText(nodes[i]);
    let j = i + 1;
    while (j < nodes.length && isText(nodes[j]) === text) j++;
    let run = nodes.slice(i, j);
    if (text) run = joined(run);
    out.push({ kind, from: at, to: out.length ? at : to, value: run });
    at += sizeOf(run);
    i = j;
  }
  if (!out.length) out.push({ kind, from, to });
  return out;
}

/**
 * `styleChanges` are the style changes between two attribute maps.
 */
function styleChanges(
  b: Record<string, string> | undefined,
  a: Record<string, string> | undefined,
  from: number,
  to: number,
): Array<FlatTreeChange> {
  const out: Array<FlatTreeChange> = [];
  const set: Record<string, string> = {};
  for (const [k, v] of Object.entries(a ?? {}))
    if ((b ?? {})[k] !== v) set[k] = v;
  if (Object.keys(set).length)
    out.push({ kind: 'style', from, to, attributes: set });
  const removed = Object.keys(b ?? {})
    .filter((k) => !(k in (a ?? {})))
    .sort();
  if (removed.length)
    out.push({ kind: 'style', from, to, removedKeys: removed });
  return out;
}

/**
 * `splitOf` tells whether x became x1 and x2 by a split, and its level and
 * position.
 */
function splitOf(
  x: EvNode,
  x1: EvNode,
  x2: EvNode,
  start: number,
): [number, number] {
  if (
    isText(x) ||
    x1.type !== x.type ||
    x2.type !== x.type ||
    !attrsEqual(x1.attributes, x.attributes)
  )
    return [0, 0];
  if (nodesEqual(joined([...kids(x1), ...kids(x2)]), joined(kids(x))))
    return [1, start + nodeSize(x1) - 1];
  const n1 = kids(x1).length;
  const n2 = kids(x2).length;
  if (!n1 || !n2 || kids(x).length !== n1 + n2 - 1) return [0, 0];
  const k = n1 - 1;
  if (
    !nodesEqual(kids(x).slice(0, k), kids(x1).slice(0, k)) ||
    !nodesEqual(kids(x).slice(k + 1), kids(x2).slice(1))
  )
    return [0, 0];
  const [lvl, pos] = splitOf(
    kids(x)[k],
    kids(x1)[k],
    kids(x2)[0],
    start + 1 + sizeOf(kids(x).slice(0, k)),
  );
  return lvl ? [lvl + 1, pos] : [0, 0];
}

/**
 * `mergeOf` tells whether x1 and x2 became x by a merge, and its level.
 */
function mergeOf(x1: EvNode, x2: EvNode, x: EvNode): number {
  if (
    isText(x) ||
    x1.type !== x.type ||
    isText(x2) ||
    !attrsEqual(x1.attributes, x.attributes)
  )
    return 0;
  if (nodesEqual(joined([...kids(x1), ...kids(x2)]), joined(kids(x)))) return 1;
  const n1 = kids(x1).length;
  const n2 = kids(x2).length;
  if (!n1 || !n2 || kids(x).length !== n1 + n2 - 1) return 0;
  const k = n1 - 1;
  if (
    !nodesEqual(kids(x).slice(0, k), kids(x1).slice(0, k)) ||
    !nodesEqual(kids(x).slice(k + 1), kids(x2).slice(1))
  )
    return 0;
  const l = mergeOf(kids(x1)[k], kids(x2)[0], kids(x)[k]);
  return l ? l + 1 : 0;
}

/**
 * `diffChildren` is the fine-grained change between two child lists.
 */
function diffChildren(
  schema: FlatSchema | undefined,
  bc: Array<EvNode>,
  ac: Array<EvNode>,
  base: number,
): Array<FlatTreeChange> {
  const [p, s] = window(bc, ac);
  const b = bc.slice(p, bc.length - s);
  const a = ac.slice(p, ac.length - s);
  const start = base + sizeOf(bc.slice(0, p));
  if (!b.length && !a.length) return [];
  const textOnly = (ns: Array<EvNode>) =>
    ns.length === 0 || (ns.length === 1 && isText(ns[0]));
  if (
    b.length === 1 &&
    a.length === 1 &&
    b[0].type === a[0].type &&
    !isText(b[0])
  ) {
    if (attrsEqual(b[0].attributes, a[0].attributes))
      return diffChildren(schema, kids(b[0]), kids(a[0]), start + 1);
    if (nodesEqual(kids(b[0]), kids(a[0])))
      return styleChanges(b[0].attributes, a[0].attributes, start, start + 1);
  }
  if (textOnly(b) && textOnly(a)) {
    const bt = b[0]?.value ?? '';
    const at = a[0]?.value ?? '';
    let pre = 0;
    while (pre < bt.length && pre < at.length && bt[pre] === at[pre]) pre++;
    // never split a surrogate pair
    if (pre > 0 && isHigh(bt.charCodeAt(pre - 1))) pre--;
    let suf = 0;
    while (
      suf < bt.length - pre &&
      suf < at.length - pre &&
      bt[bt.length - 1 - suf] === at[at.length - 1 - suf]
    )
      suf++;
    if (suf > 0 && isLow(bt.charCodeAt(bt.length - suf))) suf--;
    const mid = at.slice(pre, at.length - suf);
    return [
      {
        kind: 'text',
        from: start + pre,
        to: start + bt.length - suf,
        value: mid ? [{ type: FlatTextType, value: mid }] : undefined,
      },
    ];
  }
  if (!b.length) return replaceEdits('nodes', start, start, a);
  if (!a.length) return [{ kind: 'nodes', from: start, to: start + sizeOf(b) }];
  if (b.length === 1 && a.length === 2) {
    const [lvl, pos] = splitOf(b[0], a[0], a[1], start);
    if (lvl) {
      const out: Array<FlatTreeChange> = [
        { kind: 'split', from: pos, to: pos, splitLevel: lvl },
      ];
      const right = start + nodeSize(a[0]);
      if (!attrsEqual(b[0].attributes, a[1].attributes))
        out.push(
          ...styleChanges(b[0].attributes, a[1].attributes, right, right + 1),
        );
      return out;
    }
  }
  if (b.length === 2 && a.length === 1) {
    const lvl = mergeOf(b[0], b[1], a[0]);
    if (lvl) {
      const mid = start + nodeSize(b[0]);
      return [
        { kind: 'merge', from: mid - lvl, to: mid + lvl, mergeLevel: lvl },
      ];
    }
  }
  // a range deletion across element boundaries (the Tree merges the
  // elements it cuts): reported as the Tree edit, with its merge level
  const rm = rangeMergeOf(schema, b, a);
  if (rm)
    return [
      {
        kind: 'rangeMerge',
        from: start + rm[0],
        to: start + rm[1],
        mergeLevel: rm[2],
      },
    ];
  // siblings changed one by one (a style over several of them, an edit in
  // each): each pair on its own, right to left so that every change keeps
  // the positions of "before"
  if (
    b.length === a.length &&
    b.length > 1 &&
    b.every((n, i) => n.type === a[i].type)
  ) {
    const out: Array<FlatTreeChange> = [];
    for (let i = b.length - 1; i >= 0; i--) {
      if (!nodeEqual(b[i], a[i]))
        out.push(
          ...diffChildren(
            schema,
            [b[i]],
            [a[i]],
            start + sizeOf(b.slice(0, i)),
          ),
        );
    }
    return out;
  }
  // one index range replaced by whole nodes (a deletion, merging what it
  // cuts, with what survived or came in put back): one Tree edit
  const re = rangeEditOf(schema, b, a);
  if (re) {
    const out = replaceEdits('rangeEdit', start + re[0], start + re[1], re[3]);
    out[0].mergeLevel = re[2];
    return out;
  }
  return replaceEdits('replace', start, start + sizeOf(b), a);
}

/** an index unit with the element it opens */
type EvTok = { key: string; node?: EvNode; close?: string; unit?: number };

/**
 * `evTokens` spells nodes as index units with the elements they open.
 */
function evTokens(ns: Array<EvNode>, out: Array<EvTok> = []): Array<EvTok> {
  for (const n of ns) {
    if (isText(n)) {
      const v = n.value ?? '';
      for (let i = 0; i < v.length; i++)
        out.push({ key: 'c' + v.charCodeAt(i), unit: v.charCodeAt(i) });
      continue;
    }
    out.push({
      key: indexTokens([{ type: n.type, attributes: n.attributes }])[0],
      node: n,
    });
    evTokens(kids(n), out);
    out.push({ key: '</' + n.type, close: n.type });
  }
  return out;
}

/** `evNodes` reads whole nodes back from units (undefined: not whole nodes). */
function evNodes(ts: Array<EvTok>): Array<EvNode> | undefined {
  let i = 0;
  const textOf = (units: Array<number>): EvNode => ({
    type: FlatTextType,
    value: String.fromCharCode(...units),
  });
  const elem = (): EvNode | undefined => {
    const open = ts[i++].node!;
    const n: EvNode = { type: open.type, children: [] };
    if (open.attributes) n.attributes = open.attributes;
    let text: Array<number> = [];
    while (i < ts.length) {
      const t = ts[i];
      if (t.close !== undefined) {
        if (text.length) n.children!.push(textOf(text));
        i++;
        return t.close === n.type ? n : undefined;
      }
      if (t.node) {
        if (text.length) n.children!.push(textOf(text));
        text = [];
        const c = elem();
        if (!c) return;
        n.children!.push(c);
        continue;
      }
      text.push(t.unit!);
      i++;
    }
    return;
  };
  const out: Array<EvNode> = [];
  let text: Array<number> = [];
  while (i < ts.length) {
    const t = ts[i];
    if (t.close !== undefined) return;
    if (t.node) {
      if (text.length) out.push(textOf(text));
      text = [];
      const n = elem();
      if (!n) return;
      out.push(n);
      continue;
    }
    text.push(t.unit!);
    i++;
  }
  if (text.length) out.push(textOf(text));
  return out;
}

/**
 * `rangeEditOf` tells whether a is b with one index range [from, to)
 * replaced by whole nodes: the range's unmatched closing tags pair with its
 * unmatched opening tags of the same types (the elements the Tree's deletion
 * merges; none of them scoped). Returns [from, to, merge level, nodes].
 * Mirrors Go's.
 */
function rangeEditOf(
  schema: FlatSchema | undefined,
  b: Array<EvNode>,
  a: Array<EvNode>,
): [number, number, number, Array<EvNode>] | undefined {
  const tb = evTokens(b);
  const ta = evTokens(a);
  let p = 0;
  while (p < tb.length && p < ta.length && tb[p].key === ta[p].key) p++;
  let s = 0;
  while (
    s < tb.length - p &&
    s < ta.length - p &&
    tb[tb.length - 1 - s].key === ta[ta.length - 1 - s].key
  )
    s++;
  // never cut a surrogate pair
  if (p > 0 && tb[p - 1].unit !== undefined && isHigh(tb[p - 1].unit!)) p--;
  if (
    s > 0 &&
    tb[tb.length - s].unit !== undefined &&
    isLow(tb[tb.length - s].unit!)
  )
    s--;
  const from = p;
  const to = tb.length - s;
  const closes: Array<string> = [];
  const opens: Array<string> = [];
  for (const t of tb.slice(from, to)) {
    if (t.close !== undefined) {
      if (opens.length) opens.pop();
      else closes.push(t.close);
    } else if (t.node) {
      opens.push(t.node.type);
    }
  }
  if (closes.length !== opens.length) return;
  for (let i = 0; i < closes.length; i++) {
    if (closes[i] !== opens[opens.length - 1 - i]) return;
    if (schema?.scoped.has(closes[i])) return;
  }
  const nodes = evNodes(ta.slice(p, ta.length - s));
  if (!nodes) return;
  return [from, to, closes.length, nodes];
}

/** `indexTokens` spells nodes as their Tree index units (tags and UTF-16 units). */
function indexTokens(
  ns: Array<EvNode>,
  out: Array<string> = [],
): Array<string> {
  for (const n of ns) {
    if (isText(n)) {
      const v = n.value ?? '';
      for (let i = 0; i < v.length; i++) out.push('c' + v.charCodeAt(i));
      continue;
    }
    const keys = Object.keys(n.attributes ?? {}).sort();
    out.push(
      '<' + n.type + keys.map((k) => ' ' + k + '=' + n.attributes![k]).join(''),
    );
    indexTokens(n.children ?? [], out);
    out.push('</' + n.type);
  }
  return out;
}

/**
 * `rangeMergeOf` tells whether a is b with one index range [from, to) taken
 * out by the Tree's range deletion that merges what it cuts: the units
 * before and after the range join, and the range holds closing tags matched
 * by opening tags of the same types (the merged pairs, at least one; none of
 * them a scoped container, which the grid keeps apart). Mirrors Go's.
 */
function rangeMergeOf(
  schema: FlatSchema | undefined,
  b: Array<EvNode>,
  a: Array<EvNode>,
): [number, number, number] | undefined {
  const tb = indexTokens(b);
  const ta = indexTokens(a);
  if (ta.length >= tb.length) return;
  let p = 0;
  while (p < ta.length && tb[p] === ta[p]) p++;
  for (; p >= 0; p--) {
    const k = ta.length - p;
    if (tb.length - k < p) continue;
    let same = true;
    for (let i = 0; i < k; i++) {
      if (tb[tb.length - k + i] !== ta[p + i]) {
        same = false;
        break;
      }
    }
    if (!same) continue;
    const from = p;
    const to = tb.length - k;
    const closes: Array<string> = [];
    const opens: Array<string> = [];
    for (const t of tb.slice(from, to)) {
      if (t.startsWith('</')) {
        if (opens.length) opens.pop();
        else closes.push(t.slice(2));
      } else if (t.startsWith('<')) {
        opens.push(t.slice(1).split(' ')[0]);
      }
    }
    if (!closes.length || closes.length !== opens.length) return;
    for (let i = 0; i < closes.length; i++) {
      if (closes[i] !== opens[opens.length - 1 - i]) return;
      if (schema?.scoped.has(closes[i])) return;
    }
    return [from, to, closes.length];
  }
  return;
}

/**
 * `flatTreeChanges` compares two views. `fine` is empty when no candidate
 * fits; `block` is empty when the views look the same.
 */
export function flatTreeChanges(
  schema: FlatSchema | undefined,
  before: EvNode,
  after: EvNode,
): { fine: Array<FlatTreeChange>; block: Array<FlatTreeChange> } {
  const bc = kids(before);
  const ac = kids(after);
  const [p, s] = window(bc, ac);
  if (p === bc.length - s && p === ac.length - s)
    return { fine: [], block: [] };
  const from = sizeOf(bc.slice(0, p));
  const block = replaceEdits(
    'block',
    from,
    from + sizeOf(bc.slice(p, bc.length - s)),
    ac.slice(p, ac.length - s),
  );
  return { fine: diffChildren(schema, bc, ac, 0), block };
}

/** `flatViewChangesIn` is the fine change between two child lists by identity. */
function flatViewChangesIn(
  schema: FlatSchema | undefined,
  bc: Array<FlatNode>,
  ac: Array<FlatNode>,
  base: number,
): Array<FlatTreeChange> {
  let p = 0;
  while (p < bc.length && p < ac.length && bc[p] === ac[p]) p++;
  let s = 0;
  while (
    s < bc.length - p &&
    s < ac.length - p &&
    bc[bc.length - 1 - s] === ac[ac.length - 1 - s]
  )
    s++;
  for (let i = 0; i < p; i++) base += bc[i].size();
  const bm = viewNodes(bc.slice(p, bc.length - s));
  const am = viewNodes(ac.slice(p, ac.length - s));
  const [p2, s2] = window(bm, am);
  if (p2 === bm.length - s2 && p2 === am.length - s2) return [];
  return diffChildren(schema, bm, am, base);
}

/**
 * `flatViewChanges` compares two views of one tree. The block index keeps
 * the nodes of the blocks a change did not touch, so the views share them:
 * the common blocks at both ends are skipped by identity, the ends equal
 * by value are stripped as the whole comparison strips them, and only the
 * window between them is compared.
 */
export function flatViewChanges(
  schema: FlatSchema | undefined,
  before: FlatView,
  after: FlatView,
): { fine: Array<FlatTreeChange>; block: Array<FlatTreeChange> } {
  // a view patched from "before" by a characters-only edit knows its event
  if (after.patch && after.patch.base === before) {
    const c = after.patch.change;
    // characters replaced by the same characters: nothing shows
    if (c.from === c.to && !c.value) return { fine: [], block: [] };
    return { fine: [c], block: [c] };
  }
  const bc = before.root.children;
  const ac = after.root.children;
  let p = 0;
  while (p < bc.length && p < ac.length && bc[p] === ac[p]) p++;
  let s = 0;
  while (
    s < bc.length - p &&
    s < ac.length - p &&
    bc[bc.length - 1 - s] === ac[ac.length - 1 - s]
  )
    s++;
  let base = 0;
  for (let i = 0; i < p; i++) base += bc[i].size();
  // one element changed into a copy of itself with the same attributes (a
  // table whose rows were rebuilt): compare inside it, as the whole
  // comparison would, from where its own children differ by identity
  const x =
    bc.length - p - s === 1 && ac.length - p - s === 1 ? bc[p] : undefined;
  const y = x ? ac[p] : undefined;
  if (
    x &&
    y &&
    !x.isText() &&
    !y.isText() &&
    x.marker &&
    x.marker === y.marker &&
    x.children.length &&
    y.children.length &&
    !x.children.some((n) => n.isText()) &&
    !y.children.some((n) => n.isText()) &&
    attrsEqual(x.attrs(), y.attrs())
  ) {
    // the coarse change is only used when there is no fine one
    const fine = flatViewChangesIn(schema, x.children, y.children, base + 1);
    if (fine.length) return { fine, block: [] };
  }
  // The whole comparison strips the common ends by value, not identity:
  // an inserted node equal to the node after it is placed after that node.
  // Strip the same ends, going past the blocks shared by identity where
  // their neighbours are equal by value. Text at the root is joined across
  // nodes, so there the whole comparison is used.
  if (bc.some((n) => n.isText()) || ac.some((n) => n.isText())) {
    return flatTreeChanges(schema, flatTreeOf(before), flatTreeOf(after));
  }
  const same = (x: FlatNode, y: FlatNode) =>
    x === y || nodeEqual(viewNodes([x])[0], viewNodes([y])[0]);
  let pv = p;
  while (pv < bc.length && pv < ac.length && same(bc[pv], ac[pv])) pv++;
  let sv = 0;
  while (
    sv < bc.length - pv &&
    sv < ac.length - pv &&
    same(bc[bc.length - 1 - sv], ac[ac.length - 1 - sv])
  )
    sv++;
  if (pv === bc.length - sv && pv === ac.length - sv)
    return { fine: [], block: [] };
  for (let i = p; i < pv; i++) base += bc[i].size();
  const bm = viewNodes(bc.slice(pv, bc.length - sv));
  const am = viewNodes(ac.slice(pv, ac.length - sv));
  const block = replaceEdits('block', base, base + sizeOf(bm), am);
  return { fine: diffChildren(schema, bm, am, base), block };
}

/**
 * `applyFlatChange` applies a change to a plain tree as a Tree edit would:
 * the units in [from, to) are taken out, merging the elements the range
 * cuts, and the change's nodes go in at from; a split closes the elements
 * it cuts at from and opens copies of them; a style writes the attributes
 * of the element that opens at from. It returns undefined when the change
 * does not apply to the tree.
 */
export function applyFlatChange(
  root: EvNode,
  c: FlatTreeChange,
): EvNode | undefined {
  const ts = evTokens(kids(root));
  if (c.from < 0 || c.to < c.from || c.to > ts.length) return;
  if (c.kind === 'style') {
    const open = ts[c.from]?.node;
    if (!open) return;
    const attrs = { ...(open.attributes ?? {}) };
    Object.assign(attrs, c.attributes ?? {});
    for (const k of c.removedKeys ?? []) delete attrs[k];
    const node: EvNode = { type: open.type };
    if (Object.keys(attrs).length) node.attributes = attrs;
    ts[c.from] = { key: ts[c.from].key, node };
  } else if (c.splitLevel) {
    if (c.value?.length || c.from !== c.to) return;
    const open: Array<EvNode> = [];
    for (const t of ts.slice(0, c.from)) {
      if (t.node) open.push(t.node);
      else if (t.close !== undefined) open.pop();
    }
    if (open.length < c.splitLevel) return;
    const cut = open.slice(open.length - c.splitLevel);
    ts.splice(
      c.from,
      0,
      ...[...cut].reverse().map((n) => ({ key: '</' + n.type, close: n.type })),
      ...cut.map((n) => ({
        key: '',
        node: { type: n.type, attributes: n.attributes },
      })),
    );
  } else {
    ts.splice(c.from, c.to - c.from, ...evTokens(c.value ?? []));
  }
  const children = evNodes(ts);
  return children && { type: root.type, children };
}

/**
 * `evIndexToPath` is the path of an index in a plain tree, as
 * `FlatView.indexToPath` gives it: in text, the size of the siblings before
 * plus the offset; between elements, the number of siblings before. It
 * returns undefined for an index out of the tree or inside a surrogate
 * pair.
 */
export function evIndexToPath(
  root: EvNode,
  index: number,
): Array<number> | undefined {
  if (index < 0 || index > sizeOf(kids(root))) return;
  const path: Array<number> = [];
  let node = root;
  let idx = index;
  for (;;) {
    const ks = kids(node);
    let pos = 0;
    let inner: EvNode | undefined;
    for (let i = 0; i < ks.length && !inner; i++) {
      const c = ks[i];
      const size = nodeSize(c);
      if (isText(c)) {
        if (idx <= pos + size) {
          const at = idx - pos;
          const v = c.value ?? '';
          if (at > 0 && at < v.length && isLow(v.charCodeAt(at))) return;
          path.push(sizeOf(ks.slice(0, i)) + at);
          return path;
        }
      } else if (idx === pos) {
        path.push(i);
        return path;
      } else if (idx < pos + size) {
        path.push(i);
        inner = c;
        idx -= pos + 1;
        break;
      }
      pos += size;
    }
    if (!inner) {
      path.push(ks.length);
      return path;
    }
    node = inner;
  }
}
