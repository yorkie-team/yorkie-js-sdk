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
 * The view reads the live tokens of a FlatTree as a Yorkie Tree: a marker of
 * type "text" opens a text node, any other marker an element. A node closes
 * before the first later marker whose level in the tree is not greater than
 * its own. A character with no open text node gets a virtual text node. The
 * view is corrected with the tree's schema (none: not corrected): an atomic
 * element takes no children, a token whose parent cannot take it goes under
 * the nearest open ancestor that can (directly or through the shortest
 * wrapping, filled with virtual nodes), a row without a cell for a live
 * column gets an empty virtual cell, and a required container left empty
 * gets its default child.
 *
 * The view is kept by top-level block (the block index): the tokens from a
 * marker at level 1 in the tree (or the start) to the next one, and the nodes
 * they build. After a change only the blocks the change touched are rebuilt;
 * a block keeps the deepening extents open at its start, so it builds alone.
 * It mirrors yorkie's pkg/document/crdt/flat_view.go and flat_path.go, which
 * build the whole view in one pass.
 */
import {
  RGATreeSplitNode,
  RGATreeSplitNodeID,
  RGATreeSplitPos,
} from '@yorkie-js/sdk/src/document/crdt/rga_tree_split';
import type {
  CRDTFlatTree,
  FlatAttr,
  FlatTextHint,
  FlatToken,
  FlatTokens,
} from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import {
  FlatMarker,
  FlatGhost,
} from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import { FlatDeepening } from '@yorkie-js/sdk/src/document/crdt/flat_deepen';
import {
  FlatGrid,
  FlatSchema,
  FlatTextType,
  accepts,
  textOnly,
  wrapping,
} from '@yorkie-js/sdk/src/document/crdt/flat_rules';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';
import type { TreeNode } from '@yorkie-js/sdk/src/document/crdt/tree';
import type { Indexable } from '@yorkie-js/sdk/src/document/document';
import type * as Devtools from '@yorkie-js/sdk/src/devtools/types';
import { parseAttrValue } from '@yorkie-js/sdk/src/util/object';

export { FlatTextType };

/**
 * `readAttr` reads back an attribute value a FlatTree stores, for `toJSON`,
 * `getRootTreeNode` and events, as Tree reads its own (see
 * `parseAttrValue`): JSON is parsed, and a value that is not JSON (one
 * written as is, by this SDK or by yorkie) reads as the string it is.
 */
export function readAttr(v: string): unknown {
  return parseAttrValue(v);
}

/**
 * `xmlAttr` is how `toXML` shows an attribute value, as Tree's does: a
 * value that reads as a string shows that string, anything else the JSON
 * it is stored as.
 */
function xmlAttr(v: string): string {
  const read = parseAttrValue(v);
  return typeof read === 'string' ? read : v;
}

/**
 * `FlatTok` is one live token with where it lives in the RGA.
 */
export class FlatTok {
  /** the block it is in (see `FlatBlock`); `seq` is its index there */
  public blk?: FlatBlock;
  /** the text node it is a character of (follow `next` to the latest) */
  public txt?: FlatNode;
  /** a marker's level in the tree: its stored level plus its deepening */
  public level = 0;
  /** the deepening of a token inserted right after this one */
  public deepening = 0;

  constructor(
    public node: RGATreeSplitNode<FlatTokens>,
    public offset: number,
    public token: FlatToken,
    public seq: number,
  ) {}

  /**
   * `marker` is the marker of this token (undefined: a character).
   */
  public get marker(): FlatMarker | undefined {
    return this.token instanceof FlatMarker ? this.token : undefined;
  }

  /**
   * `id` is this token's id.
   */
  public id(): RGATreeSplitNodeID {
    const id = this.node.getID();
    return RGATreeSplitNodeID.of(
      id.getCreatedAt(),
      id.getOffset() + this.offset,
    );
  }

  /**
   * `after` is the RGA position right after this token.
   */
  public after(): RGATreeSplitPos {
    // The node may have been split since the view was built (a view keeps
    // the tokens of the blocks a change did not touch): name the piece
    // holding the token, as a view built now would, and as yorkie does.
    let node = this.node;
    const at = node.getID().getOffset() + this.offset;
    for (
      let next = node.getInsNext();
      next &&
      next.getID().getCreatedAt().equals(node.getID().getCreatedAt()) &&
      next.getID().getOffset() <= at;
      next = node.getInsNext()
    ) {
      node = next;
    }
    return RGATreeSplitPos.of(node.getID(), at - node.getID().getOffset() + 1);
  }
}

/**
 * `FlatNode` is a node of the view.
 */
export class FlatNode {
  public children: Array<FlatNode> = [];
  /** the characters of a text node */
  public chars: Array<FlatTok> = [];
  /** the last token of the node's subtree */
  public last?: FlatTok;
  /** a cell's column key ('' when none) */
  public col = '';
  /** markers that made the same virtual node real concurrently */
  public group: Array<FlatTok> = [];
  /** the text node of a text-only parent (no marker, not virtual) */
  public implicit = false;
  /** the copy that replaced this text node in a later view (fast path) */
  public next?: FlatNode;
  /** memoized size, set once the view is built */
  public sizeMemo?: number;

  constructor(
    public type: string,
    public parent: FlatNode | undefined,
    public level: number,
    public marker?: FlatTok,
  ) {}

  /**
   * `isText` tells whether this is a text node.
   */
  public isText(): boolean {
    return this.type === FlatTextType;
  }

  /**
   * `virtual` tells whether the node has no marker of its own (and is not
   * the root).
   */
  public virtual(): boolean {
    return !this.marker && !!this.parent && !this.implicit;
  }

  /**
   * `value` is the text of a text node.
   */
  public value(): string {
    let s = '';
    for (const c of this.chars) {
      s += c.token as string;
    }
    return s;
  }

  /**
   * `registers` are the attribute registers of the node, per key the latest
   * of its marker and the markers folded into it.
   */
  public registers(): Map<string, FlatAttr> {
    const out = new Map<string, FlatAttr>();
    if (!this.marker || !this.marker.marker) {
      return out;
    }
    for (const tok of [this.marker, ...this.group]) {
      for (const a of tok.marker!.attrs) {
        const cur = out.get(a.key);
        if (!cur || a.updatedAt.after(cur.updatedAt)) {
          out.set(a.key, a);
        }
      }
    }
    return out;
  }

  /**
   * `attr` is a live attribute of the node.
   */
  public attr(key: string): string | undefined {
    const a = this.registers().get(key);
    return a && !a.removed ? a.value : undefined;
  }

  /**
   * `attrs` are the attributes of an element (undefined: no marker).
   */
  public attrs(): Record<string, string> | undefined {
    if (!this.marker || !this.marker.marker) {
      return;
    }
    const out: Record<string, string> = {};
    this.registers().forEach((a, k) => {
      if (!a.removed) {
        out[k] = a.value;
      }
    });
    return out;
  }

  /**
   * `size` is the node's length in Tree indexes.
   */
  public size(): number {
    if (this.sizeMemo !== undefined) {
      return this.sizeMemo;
    }
    if (this.isText()) {
      return unitsOf(this.chars, this.chars.length);
    }
    let s = 0;
    for (const c of this.children) {
      s += c.size();
    }
    if (this.parent) {
      s += 2;
    }
    return s;
  }
}

/**
 * `FlatGap` is where a Tree index falls: inside a text node at a character
 * offset, or between the children of an element.
 */
export type FlatGap = {
  parent: FlatNode;
  /** the child offset in parent when text is undefined */
  child: number;
  text?: FlatNode;
  offset: number;
};

/**
 * `gapParent` is the element a gap is in.
 */
export function gapParent(g: FlatGap): FlatNode {
  return g.text ? g.text.parent! : g.parent;
}

/**
 * `gridIsTable` tells whether n is a table of the grid: of the table type
 * when the grid names one, else a node holding a row.
 */
export function gridIsTable(g: FlatGrid, n: FlatNode): boolean {
  if (g.table) {
    return n.type === g.table;
  }
  return n.children.some((c) => c.type === g.row);
}

/**
 * `cellOf` is the cell of the given column in a row.
 */
export function cellOf(row: FlatNode, col: string): FlatNode | undefined {
  return row.children.find((c) => c.col === col);
}

/**
 * `spanned` tells whether a table holds a cell with a colspan or rowspan
 * attribute; such a table is not padded.
 */
function spanned(table: FlatNode): boolean {
  for (const r of table.children) {
    for (const c of r.children) {
      for (const k of ['colspan', 'rowspan']) {
        const v = c.attr(k);
        if (v !== undefined && v !== '1') {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * `colOrder` merges the rows' column key orders into one.
 */
function colOrder(rows: Array<FlatNode>): Array<string> {
  const order: Array<string> = [];
  for (const r of rows) {
    let at = 0;
    for (const c of r.children) {
      if (!c.col) {
        continue;
      }
      const k = order.indexOf(c.col);
      if (k < 0) {
        order.splice(at, 0, c.col);
        at++;
      } else if (k + 1 > at) {
        at = k + 1;
      }
    }
  }
  return order;
}

/**
 * `padRow` gives the row an empty virtual cell for every column of order it
 * has no cell for, when every cell of it has a column.
 */
function padRow(r: FlatNode, order: Array<string>, g: FlatGrid): void {
  if (r.children.some((c) => !c.col)) {
    return;
  }
  order.forEach((key, k) => {
    if (cellOf(r, key)) {
      return;
    }
    let pos = r.children.length;
    for (const later of order.slice(k + 1)) {
      const c = cellOf(r, later);
      if (c) {
        pos = r.children.indexOf(c);
        break;
      }
    }
    const cell = new FlatNode(g.cell, r, r.level + 1);
    cell.col = key;
    r.children.splice(pos, 0, cell);
  });
}

/**
 * `padColumns` gives a row without a cell for a live column an empty
 * virtual cell there. Columns are ordered by how the rows order them.
 */
function padColumns(n: FlatNode, g: FlatGrid): void {
  for (const c of n.children) {
    padColumns(c, g);
  }
  if (!gridIsTable(g, n) || spanned(n)) {
    return;
  }
  const rows = n.children.filter((r) => r.type === g.row);
  const order = colOrder(rows);
  for (const r of rows) {
    padRow(r, order, g);
  }
}

/**
 * `fillRequired` gives every required container left empty in n's subtree
 * its default children, as virtual nodes.
 */
function fillRequired(n: FlatNode, schema: FlatSchema): void {
  for (const c of n.children) {
    fillRequired(c, schema);
  }
  if (n.isText() || n.children.length || !schema.required.has(n.type)) {
    return;
  }
  let p = n;
  for (let i = 0; i < 8; i++) {
    const d = schema.default.get(p.type);
    if (d === undefined) {
      break;
    }
    const c = new FlatNode(d, p, p.level + 1);
    p.children.push(c);
    if (!schema.required.has(d)) {
      break;
    }
    p = c;
  }
}

/**
 * `memoSizes` sets the size memo of n and its subtree.
 */
function memoSizes(n: FlatNode): number {
  let s = n.isText() ? unitsOf(n.chars, n.chars.length) : 2;
  if (!n.isText()) {
    for (const c of n.children) {
      s += memoSizes(c);
    }
  }
  n.sizeMemo = s;
  return s;
}

/**
 * `FlatBlock` is a top-level block of the view: the RGA units from a marker
 * at level 1 in the tree (or the start) to the next one, its live tokens and
 * the nodes they build. A level-1 marker that made a virtual node real does
 * not start a block (it may fold into the one before). A block builds alone:
 * a level-1 marker closes every open node, and the block keeps the deepening
 * extents open at its start.
 */
export type FlatBlock = {
  start: number;
  len: number;
  toks: Array<FlatTok>;
  nodes: Array<FlatNode>;
  /** scopes of its runs whose marker is outside it, live when built */
  ext: Map<string, { id: RGATreeSplitNodeID; live: boolean }>;
  /** the id of the token that starts it (undefined: the start) */
  first?: RGATreeSplitNodeID;
  /** the deepening extents open at its start */
  deep: FlatDeepening;
};

type ViewCache = {
  version: number;
  view: FlatView;
  total: number;
};
const viewCache = new WeakMap<CRDTFlatTree, ViewCache>();

/**
 * `FlatIndexStats` is what the block index did (tests read it).
 */
export const FlatIndexStats = {
  incremental: 0,
  full: 0,
  reasons: {} as Record<string, number>,
  rebuiltBlocks: 0,
  /** views made by patching one text node (characters-only edits) */
  fastText: 0,
  /** views made by rebuilding table rows only */
  rows: 0,
  rowBail: {} as Record<string, number>,
  checked: 0,
  mismatches: 0,
  example: '',
  eventsChecked: 0,
  eventMismatches: 0,
  eventExample: '',
};

let flatRowRebuild = true;
let flatRootIncremental = true;
let viewCheck = false;
let lastWay = '';

/**
 * `setFlatRowRebuild` turns the table row rebuild of the block index on or
 * off (tests).
 */
export function setFlatRowRebuild(on: boolean): void {
  flatRowRebuild = on;
}

/**
 * `setFlatRootIncremental` turns the incremental root assembly on or off
 * (tests).
 */
export function setFlatRootIncremental(on: boolean): void {
  flatRootIncremental = on;
}

/**
 * `isFlatViewCheck` tells whether the check mode is on.
 */
export function isFlatViewCheck(): boolean {
  return viewCheck;
}

/**
 * `setFlatViewCheck` makes every incremental view checked against a full
 * build, and every window event against the whole-view comparison (tests).
 */
export function setFlatViewCheck(on: boolean): void {
  viewCheck = on;
}

/**
 * `noteReason` counts why the block index rebuilt the whole view.
 */
function noteReason(r: string): void {
  FlatIndexStats.reasons[r] = (FlatIndexStats.reasons[r] ?? 0) + 1;
}

/**
 * `scopeLive` tells whether the scoped marker of the given id is live,
 * remembering the answers in memo.
 */
function scopeLive(
  t: CRDTFlatTree,
  scope: RGATreeSplitNodeID,
  memo: Map<string, boolean>,
): boolean {
  const key = scope.toIDString();
  let v = memo.get(key);
  if (v !== undefined) {
    return v;
  }
  const n = t.getRGA().findNode(scope);
  v =
    !!n &&
    !n.isRemoved() &&
    !!n.getValue() &&
    n.getID().getCreatedAt().equals(scope.getCreatedAt()) &&
    !!t.findMarker(scope);
  memo.set(key, v);
  return v;
}

/**
 * `CollectStart` is where a collect starts: the block it rebuilds from
 * (undefined: the start of the line).
 */
type CollectStart = {
  unit: number;
  first: RGATreeSplitNodeID;
  deep: FlatDeepening;
};

/**
 * `collectBlocks` reads the RGA from `from` into blocks of live tokens (a
 * run in a dead scope takes units but no tokens; removed runs take neither,
 * but their markers deepen). It stops before a block-start token for which
 * `stop` says so; `end` is the unit it stopped at.
 */
function collectBlocks(
  t: CRDTFlatTree,
  from: CollectStart | undefined,
  stop: (unit: number, id: RGATreeSplitNodeID, deep: FlatDeepening) => boolean,
  opts: { whole?: boolean; stopAt?: string } = {},
): { blocks: Array<FlatBlock>; end: number } {
  const rga = t.getRGA();
  const grid = t.getSchema()?.grid;
  const blocks: Array<FlatBlock> = [];
  const own = new Set<string>();
  const memo = new Map<string, boolean>();
  const deep = from ? from.deep.clone() : new FlatDeepening();
  const deepens = t.hasDeepening();
  let cur: FlatBlock | undefined;
  const begin = (start: number, first?: RGATreeSplitNodeID) => {
    cur = {
      start,
      len: 0,
      toks: [],
      nodes: [],
      ext: new Map(),
      first,
      deep: deep.clone(),
    };
    blocks.push(cur);
    own.clear();
  };
  let u = from ? from.unit : 0;
  let node: RGATreeSplitNode<FlatTokens> | undefined;
  let off = 0;
  if (from) {
    node = rga.findNode(from.first);
    if (!node) {
      return { blocks, end: u };
    }
    off = from.first.getOffset() - node.getID().getOffset();
  } else {
    node = rga.getHead().getNext();
  }
  for (; node; node = node.getNext(), off = 0) {
    const v = node.getValue();
    if (!v) {
      continue;
    }
    const base = node.getID();
    const createdAt = base.getCreatedAt();
    if (node.isRemoved()) {
      // a removed run takes no unit, but its markers still deepen
      if (deepens) {
        for (let i = off; i < v.tokens.length; i++) {
          const tk = v.tokens[i];
          const m = tk instanceof FlatMarker ? tk : undefined;
          deep.step(m, createdAt, base.getOffset() + i, deep.depth(m));
        }
      }
      continue;
    }
    const dead = v.scope ? !scopeLive(t, v.scope, memo) : false;
    const scopeKey = v.scope ? v.scope.toIDString() : '';
    for (let i = off; i < v.tokens.length; i++, u++) {
      const tk = v.tokens[i];
      const m = tk instanceof FlatMarker ? tk : undefined;
      const depth = deepens ? deep.depth(m) : 0;
      if (dead || tk === FlatGhost) {
        if (deepens) {
          deep.step(m, createdAt, base.getOffset() + i, depth);
        }
        if (!cur) {
          begin(u);
        }
        if (scopeKey && !own.has(scopeKey)) {
          cur!.ext.set(scopeKey, { id: v.scope!, live: !dead });
        }
        continue;
      }
      let id: RGATreeSplitNodeID | undefined;
      let idKey = '';
      if (m) {
        id = RGATreeSplitNodeID.of(createdAt, base.getOffset() + i);
        idKey = id.toIDString();
        const level = m.getLevel() + depth;
        if (opts.stopAt !== undefined && idKey === opts.stopAt) {
          if (stop(u, id, deep)) {
            return finish(blocks, u);
          }
        }
        if (
          !opts.whole &&
          level === 1 &&
          !m.materialized &&
          !(grid && !grid.table && m.type === grid.row)
        ) {
          if (stop(u, id, deep)) {
            return finish(blocks, u);
          }
          if (!cur || cur.toks.length || cur.first !== undefined) {
            begin(u, id);
          } else {
            cur.first = id;
          }
        }
      }
      if (deepens) {
        deep.step(m, createdAt, base.getOffset() + i, depth);
      }
      if (!cur) {
        begin(u);
      }
      if (idKey) {
        own.add(idKey);
      }
      if (scopeKey && !own.has(scopeKey)) {
        cur!.ext.set(scopeKey, { id: v.scope!, live: true });
      }
      const tok = new FlatTok(node, i, tk, cur!.toks.length);
      if (m) {
        tok.level = m.getLevel() + depth;
      }
      tok.deepening = deepens ? deep.size() : 0;
      tok.blk = cur;
      cur!.toks.push(tok);
    }
  }
  return finish(blocks, u);
}

/**
 * `finish` sets the unit length of each collected block.
 */
function finish(
  blocks: Array<FlatBlock>,
  end: number,
): { blocks: Array<FlatBlock>; end: number } {
  for (let i = 0; i < blocks.length; i++) {
    blocks[i].len =
      (i + 1 < blocks.length ? blocks[i + 1].start : end) - blocks[i].start;
  }
  return { blocks, end };
}

/**
 * `buildToks` builds the nodes of toks under the open nodes of `init` (the
 * root first): a block starts from the root alone, the rows of a table from
 * the root and the table.
 */
function buildToks(
  toks: Array<FlatTok>,
  init: Array<FlatNode>,
  schema: FlatSchema | undefined,
): void {
  let stack: Array<FlatNode> = init.slice();
  const top = () => stack[stack.length - 1];
  const mark = (tok: FlatTok) => {
    for (const n of stack) {
      n.last = tok;
    }
  };
  // place finds where a node of type typ goes: it trims the stack to the
  // nearest open ancestor that takes it, directly or through the shortest
  // wrapping (filled with virtual nodes), and returns the parent.
  const place = (typ: string): FlatNode => {
    for (let k = stack.length - 1; k >= 0; k--) {
      const anc = stack[k];
      if (anc.isText()) {
        continue;
      }
      if (accepts(schema, anc.type, typ)) {
        stack = stack.slice(0, k + 1);
        return anc;
      }
      const ch = wrapping(schema, anc.type, typ);
      if (ch) {
        stack = stack.slice(0, k + 1);
        let p = anc;
        for (const c of ch) {
          const n = new FlatNode(c, p, p.level + 1);
          p.children.push(n);
          stack.push(n);
          p = n;
        }
        return p;
      }
    }
    // nothing takes it: under the innermost open element
    while (stack.length > 1 && top().isText()) {
      stack.pop();
    }
    return top();
  };
  const grid = schema?.grid;
  const materialized = new Map<string, FlatNode>();
  for (const tok of toks) {
    const m = tok.marker;
    if (m) {
      // A marker that made the same virtual node real as an open one opens
      // nothing. The stack stays: the markers after it fold the same way,
      // and one that does not is placed by its level.
      const idKey = m.identity(tok.level);
      if (idKey !== undefined) {
        const ex = materialized.get(idKey);
        if (ex && stack.includes(ex)) {
          ex.group.push(tok);
          mark(tok);
          continue;
        }
      }
      while (stack.length > 1 && top().level >= tok.level) {
        stack.pop();
      }
      const parent = place(m.type);
      const n = new FlatNode(m.type, parent, tok.level, tok);
      if (grid && m.type === grid.cell) {
        n.col = m.colKey;
        // Two cells of one column in one row (a virtual cell made real
        // twice): the later one opens nothing.
        if (n.col) {
          const same = cellOf(parent, n.col);
          if (same) {
            stack.push(same);
            mark(tok);
            continue;
          }
        }
      }
      parent.children.push(n);
      if (idKey !== undefined) {
        materialized.set(idKey, n);
      }
      if (!schema || !schema.atomic.has(m.type)) {
        stack.push(n);
      } else {
        n.last = tok; // an atomic element is its own marker
      }
      mark(tok);
      continue;
    }
    let parent = top();
    if (!parent.isText()) {
      // a text-only parent's characters are its text node (no marker)
      const implicit = !!parent.parent && textOnly(schema, parent.type);
      if (!implicit) {
        parent = place(FlatTextType);
      }
      const n = new FlatNode(FlatTextType, parent, parent.level + 1);
      n.implicit = implicit;
      parent.children.push(n);
      stack.push(n);
      parent = n;
    }
    parent.chars.push(tok);
    tok.txt = parent;
    mark(tok);
  }
}

/**
 * `buildBlock` builds the nodes of a block's tokens.
 */
function buildBlock(
  b: FlatBlock,
  rootType: string,
  schema: FlatSchema | undefined,
): void {
  const root = new FlatNode(rootType, undefined, 0);
  buildToks(b.toks, [root], schema);
  for (const c of root.children) {
    if (schema?.grid) {
      padColumns(c, schema.grid);
    }
  }
  for (const c of root.children) {
    if (schema) {
      fillRequired(c, schema);
    }
    memoSizes(c);
  }
  b.nodes = root.children;
}

/**
 * `escapeXMLAttr` escapes an attribute key or value for XML.
 */
function escapeXMLAttr(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (c) =>
      `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": '#39' }[c]};`,
  );
}

/**
 * `signature` is the structure of a view with the token ids (check mode).
 */
function signature(v: FlatView): string {
  const w = (n: FlatNode): string =>
    `${n.type}${n.marker ? '#' + n.marker.id().toIDString() : ''}${n.group.length ? '+' + n.group.length : ''}${n.col ? '@' + n.col : ''}` +
    (n.isText()
      ? `"${n.chars.map((c) => c.id().toIDString()).join(',')}"`
      : '') +
    `{${JSON.stringify(n.attrs() ?? {})}}[${n.children.map(w).join(',')}]`;
  return w(v.root);
}

/**
 * `FlatViewChange` is the event a view made by patching one text node knows
 * of itself.
 */
export type FlatViewPatch = {
  base: FlatView;
  change: {
    kind: 'text';
    from: number;
    to: number;
    value?: Array<{ type: string; value: string }>;
  };
};

/**
 * `FlatView` is the Yorkie Tree view of a FlatTree.
 */
export class FlatView {
  /**
   * set when this view was made from `base` by patching one text node: the
   * change event, so the events need not compare the views
   */
  public patch?: FlatViewPatch;
  /** the root's children are defaults `assemble` filled in */
  public filled = false;

  constructor(
    public root: FlatNode,
    public blocks: Array<FlatBlock>,
    private head: RGATreeSplitNode<FlatTokens>,
  ) {}

  /**
   * `of` is the view of t. It is kept by top-level block: after a change
   * only the blocks the change touched are rebuilt, and a change it cannot
   * place rebuilds it all.
   */
  public static of(t: CRDTFlatTree): FlatView {
    const c = viewCache.get(t);
    if (c) {
      if (c.version === t.version) {
        return c.view;
      }
      const view = FlatView.update(t, c);
      if (view) {
        FlatIndexStats.incremental++;
        viewCache.set(t, {
          version: t.version,
          view,
          total: t.getRGA().length,
        });
        if (viewCheck) {
          FlatIndexStats.checked++;
          const full = FlatView.build(t);
          if (signature(full) !== signature(view)) {
            FlatIndexStats.mismatches++;
            if (!FlatIndexStats.example) {
              FlatIndexStats.example = `way ${lastWay}\nindex ${view.toXML()}\nfull  ${full.toXML()}`;
            }
          }
        }
        return view;
      }
    } else {
      t.takeFlatDirty();
    }
    FlatIndexStats.full++;
    const view = FlatView.build(t);
    viewCache.set(t, { version: t.version, view, total: t.getRGA().length });
    return view;
  }

  /**
   * `build` builds the view of t, all of it.
   */
  public static build(t: CRDTFlatTree): FlatView {
    const rootType = t.getRootType();
    const schema = t.getSchema();
    let { blocks } = collectBlocks(t, undefined, () => false);
    for (const b of blocks) {
      buildBlock(b, rootType, schema);
    }
    let v = FlatView.assemble(t, blocks);
    if (v) {
      return v;
    }
    // the root is a table of the grid: its rows are padded together
    blocks = collectBlocks(t, undefined, () => false, { whole: true }).blocks;
    for (const b of blocks) {
      buildBlock(b, rootType, schema);
    }
    v = FlatView.assemble(t, blocks, true)!;
    return v;
  }

  /**
   * `patchText` is the view after a characters-only edit whose removed
   * characters and anchor (the character before the inserted ones) are all
   * in one text node that keeps a character: that node and its ancestors are
   * copied with the change, the block's token list and the starts of the
   * blocks after it are updated, and nothing is read again. It gives up
   * (undefined) on anything else, and the blocks are rebuilt instead.
   */
  private static patchText(
    t: CRDTFlatTree,
    base: FlatView,
    h: FlatTextHint,
    delta: number,
  ): FlatView | undefined {
    const r = h.n - delta;
    if (r < 0 || (h.n === 0 && r === 0) || r > h.removed.length) {
      return;
    }
    const rga = t.getRGA();
    // where the edit is, in units: a live node's own index is exact (an
    // index read off a tombstone is not)
    let from: number;
    try {
      if (h.n > 0) {
        if (!h.inserted || h.inserted.isRemoved()) {
          return;
        }
        from = rga.posToIndex(RGATreeSplitPos.of(h.inserted.getID(), 0), false);
      } else {
        let n = h.caret;
        while (n && (n.isRemoved() || !n.getValue() || !n.getContentLength())) {
          n = n.getNext();
        }
        from = n
          ? rga.posToIndex(RGATreeSplitPos.of(n.getID(), 0), false)
          : rga.length;
      }
    } catch {
      return;
    }
    const blocks = base.blocks;
    const probe = h.n > 0 ? from - 1 : from;
    if (probe < 0) {
      return;
    }
    let lo = 0;
    let hi = blocks.length - 1;
    let bi = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (blocks[mid].start <= probe) {
        bi = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const b = blocks[bi];
    if (!b || b.len !== b.toks.length) {
      return; // dead scopes in it
    }
    if (probe >= b.start + b.len || from + r > b.start + b.len) {
      return;
    }
    const at = from - b.start;
    const textOf = (tok: FlatTok): FlatNode | undefined => {
      let n = tok.txt;
      while (n && n.next) {
        n = n.next;
      }
      if (n) {
        tok.txt = n;
      }
      return n;
    };
    let T: FlatNode | undefined;
    let anchor: FlatTok | undefined;
    if (h.n > 0) {
      anchor = b.toks[at - 1];
      if (!anchor || typeof anchor.token !== 'string') {
        return;
      }
      T = textOf(anchor);
    }
    const removed = b.toks.slice(at, at + r);
    const gone = new Set(h.removed);
    for (const x of removed) {
      if (typeof x.token !== 'string') {
        return;
      }
      if (!gone.has(x.id().toIDString())) {
        return;
      }
      const n = textOf(x);
      if (!n || (T && n !== T)) {
        return;
      }
      T = n;
    }
    if (!T || !T.parent || !T.chars.length) {
      return;
    }
    const first = T.chars[0].seq;
    const k0 = anchor ? anchor.seq - first + 1 : removed[0].seq - first;
    if (anchor && T.chars[k0 - 1] !== anchor) {
      return;
    }
    if (
      r &&
      (T.chars[k0] !== removed[0] || T.chars[k0 + r - 1] !== removed[r - 1])
    ) {
      return;
    }
    if (T.chars.length - r + h.n === 0) {
      return;
    }
    // the inserted characters
    const node = h.inserted;
    let added: Array<FlatTok> = [];
    if (h.n > 0) {
      if (
        !node ||
        node.isRemoved() ||
        !node.getValue() ||
        node.getValue().tokens.length !== h.n
      ) {
        return;
      }
      // the inserted characters take the deepening after the anchor; with
      // deepening markers in the line, only when nothing lies between them
      if (
        t.hasDeepening() &&
        (node.getPrev() !== anchor!.node ||
          anchor!.offset !== anchor!.node.getValue().tokens.length - 1)
      ) {
        return;
      }
      const sc = node.getValue().scope;
      if (sc) {
        if (!scopeLive(t, sc, new Map())) {
          return;
        }
        if (!b.ext.has(sc.toIDString())) {
          let mi: number;
          try {
            mi = rga.posToIndex(RGATreeSplitPos.of(sc, 0), false);
          } catch {
            return;
          }
          if (mi < b.start || mi >= b.start + b.len + delta) {
            return;
          }
        }
      }
      added = node.getValue().tokens.map((tk, i) => {
        const tok = new FlatTok(node, i, tk, 0);
        tok.deepening = anchor!.deepening;
        return tok;
      });
    }
    // the event, in "before" indexes (as the views' text diff would give)
    const baseIdx = base.indexOf(T);
    const oldC = T.chars;
    const newC = oldC.slice(0, k0).concat(added, oldC.slice(k0 + r));
    let pre = k0;
    while (
      pre < oldC.length &&
      pre < newC.length &&
      oldC[pre].token === newC[pre].token
    ) {
      pre++;
    }
    let suf = Math.min(
      oldC.length - k0 - r,
      oldC.length - pre,
      newC.length - pre,
    );
    while (
      suf < oldC.length - pre &&
      suf < newC.length - pre &&
      oldC[oldC.length - 1 - suf].token === newC[newC.length - 1 - suf].token
    ) {
      suf++;
    }
    const mid = newC
      .slice(pre, newC.length - suf)
      .map((x) => x.token as string)
      .join('');
    const evFrom = baseIdx + unitsOf(oldC, pre);
    const change = {
      kind: 'text' as const,
      from: evFrom,
      to: evFrom + unitsOf(oldC.slice(pre), oldC.length - suf - pre),
      value: mid ? [{ type: FlatTextType, value: mid }] : undefined,
    };
    // copy the text node and its ancestors with the change
    const du = unitsOf(added, added.length) - unitsOf(removed, removed.length);
    const oldLast = oldC[oldC.length - 1];
    const newLast = newC[newC.length - 1];
    const copy = (n: FlatNode): FlatNode => {
      const m = new FlatNode(n.type, n.parent, n.level, n.marker);
      m.children = n.children;
      m.chars = n.chars;
      m.last = n.last === oldLast ? newLast : n.last;
      m.col = n.col;
      m.group = n.group;
      m.implicit = n.implicit;
      m.sizeMemo = (n.sizeMemo ?? n.size()) + du;
      return m;
    };
    const T2 = copy(T);
    T2.chars = newC;
    T2.last = newLast;
    T.next = T2;
    for (const x of added) {
      x.txt = T2;
    }
    let child = T;
    let child2 = T2;
    let p = T.parent;
    while (p && p.parent) {
      const p2 = copy(p);
      p2.children = p.children.map((x) => (x === child ? child2 : x));
      for (const x of p2.children) {
        x.parent = p2;
      }
      child = p;
      child2 = p2;
      p = p.parent;
    }
    const ni = b.nodes.indexOf(child);
    if (ni < 0) {
      return;
    }
    // nothing changed so far but new objects: commit
    b.nodes = b.nodes.slice();
    b.nodes[ni] = child2;
    b.toks.splice(at, r, ...added);
    for (const x of added) {
      x.blk = b;
    }
    for (let i = at; i < b.toks.length; i++) {
      b.toks[i].seq = i;
    }
    b.len += delta;
    for (let i = bi + 1; i < blocks.length; i++) {
      blocks[i].start += delta;
    }
    let v: FlatView | undefined;
    if (flatRootIncremental) {
      // the root's other children are the same objects: copy the list
      // instead of re-adding and re-sizing every top-level node
      const ri = base.root.children.indexOf(child);
      if (ri >= 0) {
        const root = new FlatNode(t.getRootType(), undefined, 0);
        root.children = base.root.children.slice();
        root.children[ri] = child2;
        child2.parent = root;
        root.sizeMemo = (base.root.sizeMemo ?? base.root.size()) + du;
        root.last = base.root.last === oldLast ? newLast : base.root.last;
        v = new FlatView(root, blocks, t.getRGA().getHead());
      }
    }
    if (!v) {
      v = FlatView.assemble(t, blocks);
    }
    if (!v) {
      return;
    }
    v.patch = { base, change };
    return v;
  }

  /**
   * `update` is the view after the changes t recorded, or undefined.
   */
  private static update(t: CRDTFlatTree, c: ViewCache): FlatView | undefined {
    lastWay = 'blocks';
    const hints = t.flatHints;
    const dirty = t.takeFlatDirty();
    if (dirty === 'all') {
      noteReason('schema');
      return;
    }
    const rga = t.getRGA();
    const total = rga.length;
    const delta = total - c.total;
    const blocks = c.view.blocks;
    const rootType = t.getRootType();
    const schema = t.getSchema();
    if (!dirty.length) {
      if (delta) {
        noteReason('unrecorded change');
        return;
      }
      return FlatView.assemble(t, blocks);
    }
    // a characters-only edit inside one text node: patch it
    if (hints.length === 1 && hints[0] && dirty.length === hints[0].dirtyLen) {
      const v = FlatView.patchText(t, c.view, hints[0], delta);
      if (v) {
        FlatIndexStats.fastText++;
        lastWay = 'fast';
        return v;
      }
    }
    const idxs: Array<number> = [];
    for (const id of dirty) {
      try {
        // a token's own place (false) and, for an edit's range ends, the
        // place right after the token before (true): at the first token of
        // a split piece the two can be far apart, and "true" alone misses
        // the token
        const p = RGATreeSplitPos.of(id, 0);
        idxs.push(rga.posToIndex(p, false), rga.posToIndex(p, true));
      } catch {
        noteReason('position');
        return;
      }
    }
    if (!blocks.length) {
      noteReason('empty');
      return;
    }
    let lo = idxs[0];
    let hi = idxs[0];
    for (const x of idxs) {
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }
    if (flatRowRebuild) {
      const v = FlatView.updateRows(t, c, lo, hi, delta);
      if (v) {
        return v;
      }
    }
    let a = 0;
    for (let i = 0; i < blocks.length && blocks[i].start <= lo; i++) {
      a = i;
    }
    a = Math.max(0, a - 1);
    let j = blocks.length;
    for (let i = a + 1; i < blocks.length; i++) {
      if (blocks[i].start + delta > hi) {
        j = i;
        break;
      }
    }
    // a scope outside a kept block that changed: rebuild it all
    const memo = new Map<string, boolean>();
    for (const [lo2, hi2] of [
      [0, a],
      [j, blocks.length],
    ]) {
      for (let i = lo2; i < hi2; i++) {
        for (const sc of blocks[i].ext.values()) {
          if (scopeLive(t, sc.id, memo) !== sc.live) {
            noteReason('outside scope');
            return;
          }
        }
      }
    }
    for (;;) {
      const startBlock = blocks[a];
      const from: CollectStart | undefined =
        a === 0 || !startBlock.first
          ? undefined
          : {
              unit: startBlock.start,
              first: startBlock.first,
              deep: startBlock.deep,
            };
      if (!from && a !== 0) {
        a = 0;
        continue;
      }
      // the kept blocks a rebuild may stop at: the first token of each, at
      // its unit, with the same deepening open
      const keep = new Map<string, number>();
      for (let k = j; k < blocks.length; k++) {
        const f = blocks[k].first;
        if (f) {
          keep.set(f.toIDString(), k);
        }
      }
      let stoppedAt = -1;
      const res = collectBlocks(t, from, (unit, id, deep) => {
        const k = keep.get(id.toIDString());
        if (
          k !== undefined &&
          unit === blocks[k].start + delta &&
          deep.signature() === blocks[k].deep.signature()
        ) {
          stoppedAt = k;
          return true;
        }
        return false;
      });
      // the first token there no longer starts a block: start one earlier
      const f = res.blocks[0];
      if (a > 0 && f && f.first === undefined && f.toks.length) {
        a--;
        noteReason('merged into the block before');
        continue;
      }
      if (stoppedAt < 0 && j < blocks.length) {
        noteReason('rebuilt to the end');
      }
      for (const b of res.blocks) {
        buildBlock(b, rootType, schema);
      }
      FlatIndexStats.rebuiltBlocks += res.blocks.length;
      const suffix = stoppedAt >= 0 ? blocks.slice(stoppedAt) : [];
      for (const b of suffix) {
        b.start += delta;
      }
      const next = [...blocks.slice(0, a), ...res.blocks, ...suffix];
      if (flatRootIncremental) {
        const old: Array<FlatNode> = [];
        const oldEnd = stoppedAt >= 0 ? stoppedAt : blocks.length;
        for (let i = a; i < oldEnd; i++) {
          old.push(...blocks[i].nodes);
        }
        const after = suffix.find((b) => b.nodes.length)?.nodes[0];
        const fresh: Array<FlatNode> = [];
        for (const b of res.blocks) {
          fresh.push(...b.nodes);
        }
        const v = FlatView.splice(t, c.view, next, old, after, fresh);
        if (v) {
          return v;
        }
      }
      return FlatView.assemble(t, next);
    }
  }

  /**
   * `updateRows` is the view after a change inside one table block that
   * touches neither the table marker nor the next block: only the rows the
   * change is in are read back and rebuilt, the other rows (and every other
   * block) keep their nodes, and the table node is copied with the new rows.
   * It gives up (undefined) where the table is more than its rows: a column
   * order the change alters, a token that would leave the rows, a scope from
   * another row on a marker the change made or removed, deepening markers in
   * the line.
   */
  private static updateRows(
    t: CRDTFlatTree,
    c: ViewCache,
    lo: number,
    hi: number,
    delta: number,
  ): FlatView | undefined {
    const schema = t.getSchema();
    const g = schema?.grid;
    if (!g || !g.table) {
      return;
    }
    const bail = (r: string) => {
      FlatIndexStats.rowBail[r] = (FlatIndexStats.rowBail[r] ?? 0) + 1;
      return undefined;
    };
    if (t.hasDeepening()) {
      return bail('deepening');
    }
    const rootType = t.getRootType();
    const blocks = c.view.blocks;
    const rga = t.getRGA();
    const total = rga.length;
    // the block the change is in
    let k = -1;
    let l = 0;
    let h = blocks.length - 1;
    while (l <= h) {
      const m = (l + h) >> 1;
      if (blocks[m].start <= lo) {
        k = m;
        l = m + 1;
      } else {
        h = m - 1;
      }
    }
    if (k < 0) {
      return;
    }
    const T = blocks[k];
    const TN = T.nodes.length === 1 ? T.nodes[0] : undefined;
    if (
      !TN ||
      TN.type !== g.table ||
      TN.marker !== T.toks[0] ||
      TN.group.length
    ) {
      return;
    }
    const E = k + 1 < blocks.length ? blocks[k + 1].start + delta : total;
    if (lo <= T.start || hi >= E) {
      return bail('edge');
    }
    const rows = TN.children;
    if (rows.length < 1) {
      return bail('no rows');
    }
    const rowLevel = rows[0].marker?.level;
    for (const r of rows) {
      if (r.type !== g.row || !r.marker || r.marker.level !== rowLevel) {
        return bail('row shape');
      }
    }
    if (T.toks[1] !== rows[0].marker) {
      return bail('row shape');
    }
    const unitOf = (tok: FlatTok): number | undefined => {
      try {
        return rga.posToIndex(RGATreeSplitPos.of(tok.id(), 0), false);
      } catch {
        return;
      }
    };
    const memo = new Map<string, boolean>();
    const live = (tok: FlatTok) => scopeLive(t, tok.id(), memo);
    // the rows the change is in: from the last row starting at or before lo
    // to the last starting at or before hi (by the markers' units)
    const rowAt = (u: number): number | undefined => {
      let ans = 0;
      let l2 = 1;
      let h2 = rows.length - 1;
      while (l2 <= h2) {
        const m = (l2 + h2) >> 1;
        const mu = unitOf(rows[m].marker!);
        if (mu === undefined) {
          return;
        }
        if (mu <= u) {
          ans = m;
          l2 = m + 1;
        } else {
          h2 = m - 1;
        }
      }
      return ans;
    };
    // a removed token's unit is where the next live one is (maybe the next
    // row's marker): start from the row of the unit before
    const ra = rowAt(lo - 1);
    const rb = rowAt(hi);
    if (ra === undefined || rb === undefined) {
      return bail('position');
    }
    const startTok = rows[ra].marker!;
    const endTok = rb + 1 < rows.length ? rows[rb + 1].marker! : undefined;
    if (!live(startTok) || (endTok && !live(endTok))) {
      return bail('boundary row removed');
    }
    const S = unitOf(startTok);
    const S2 = endTok ? unitOf(endTok) : E;
    if (S === undefined || S2 === undefined || S > lo - 1 || S2 <= hi) {
      return bail('position');
    }
    const endID = endTok ? endTok.id().toIDString() : undefined;
    const kFirst =
      k + 1 < blocks.length ? blocks[k + 1].first?.toIDString() : undefined;
    const res = collectBlocks(
      t,
      { unit: S, first: startTok.id(), deep: new FlatDeepening() },
      (unit, id) =>
        endID
          ? id.toIDString() === endID
          : unit === E && id.toIDString() === kFirst,
      { whole: false, stopAt: endID },
    );
    if (res.blocks.length !== 1 || res.end !== S2) {
      return bail('collect');
    }
    const run = res.blocks[0];
    if (run.toks[0]?.id().toIDString() !== startTok.id().toIDString()) {
      return bail('collect');
    }
    // the old tokens of those rows
    const s0 = startTok.seq;
    const s1 = endTok ? endTok.seq : T.toks.length;
    if (T.toks[s0] !== startTok || (endTok && T.toks[s1] !== endTok)) {
      return bail('seq');
    }
    // markers the change made or removed: no other row may hang on them
    const oldMarks = new Set<string>();
    for (let i = s0; i < s1; i++) {
      if (T.toks[i].marker) {
        oldMarks.add(T.toks[i].id().toIDString());
      }
    }
    const changed = new Set<string>();
    for (const x of run.toks) {
      if (!x.marker) {
        continue;
      }
      const id = x.id().toIDString();
      if (!oldMarks.delete(id)) {
        changed.add(id);
      }
      if (x.marker.materialized) {
        return bail('materialized');
      }
      if (x.level <= rowLevel! && x.marker.type !== g.row) {
        return bail('not a row');
      }
    }
    for (const id of oldMarks) {
      changed.add(id);
    }
    if (changed.size) {
      for (let i = 1; i < T.toks.length; i++) {
        if (i === s0) {
          i = s1;
        }
        if (i >= T.toks.length) {
          break;
        }
        const sc = T.toks[i].node.getValue()?.scope;
        if (sc && changed.has(sc.toIDString())) {
          return bail('scope from another row');
        }
      }
    }
    // build the rows under a copy of the table
    const fake = new FlatNode(rootType, undefined, 0);
    const TN2 = new FlatNode(TN.type, fake, TN.level, TN.marker);
    TN2.col = TN.col;
    TN2.implicit = TN.implicit;
    fake.children.push(TN2);
    for (let i = 0; i < run.toks.length; i++) {
      run.toks[i].seq = s0 + i;
    }
    buildToks(run.toks, [fake, TN2], schema);
    const built = TN2.children;
    if (fake.children.length !== 1 || TN2.group.length) {
      return bail('left the table');
    }
    let nm = 0;
    for (const x of run.toks) {
      if (x.marker && x.marker.type === g.row && x.level === rowLevel) {
        nm++;
      }
    }
    if (
      built.length !== nm ||
      built.some((r) => r.type !== g.row || !r.marker)
    ) {
      return bail('row shape');
    }
    if (spanned(TN)) {
      return bail('spanned');
    }
    const all = [...rows.slice(0, ra), ...built, ...rows.slice(rb + 1)];
    const probe = new FlatNode(TN.type, undefined, TN.level);
    probe.children = all;
    if (spanned(probe)) {
      return bail('spanned');
    }
    // the column order of the cells the tokens made (padding left out): the
    // kept rows were padded for it, so it must stay
    const realOrder = (rs: Array<FlatNode>) =>
      colOrder(
        rs.map(
          (r) =>
            ({ children: r.children.filter((x) => !!x.marker) }) as FlatNode,
        ),
      );
    const order = realOrder(all);
    if (realOrder(rows).join(' ') !== order.join(' ')) {
      return bail('columns');
    }
    // pad and fill the new rows as a whole build would
    for (const r of built) {
      padColumns(r, g);
      padRow(r, order, g);
    }
    for (const r of built) {
      fillRequired(r, schema!);
    }
    let size = 2;
    for (const r of built) {
      memoSizes(r);
    }
    TN2.children = all;
    for (const r of all) {
      r.parent = TN2;
      size += r.sizeMemo ?? r.size();
    }
    TN2.sizeMemo = size;
    TN2.last = rb + 1 < rows.length ? TN.last : run.toks[run.toks.length - 1];
    // commit: the block's tokens, the rows' units, the later blocks
    T.toks.splice(s0, s1 - s0, ...run.toks);
    for (let i = s0; i < T.toks.length; i++) {
      T.toks[i].seq = i;
      T.toks[i].blk = T;
    }
    for (const [sc, lv] of run.ext) {
      if (!T.ext.has(sc)) {
        T.ext.set(sc, lv);
      }
    }
    T.len += delta;
    T.nodes = [TN2];
    for (let i = k + 1; i < blocks.length; i++) {
      blocks[i].start += delta;
    }
    FlatIndexStats.rows++;
    lastWay = 'rows';
    if (flatRootIncremental) {
      const after = blocks.slice(k + 1).find((b) => b.nodes.length)?.nodes[0];
      const v = FlatView.splice(t, c.view, blocks, [TN], after, [TN2]);
      if (v) {
        return v;
      }
    }
    return FlatView.assemble(t, blocks);
  }

  /**
   * `splice` is the view whose root children are base's with `old` (a run
   * of them, the first ending right before `after`) replaced by `fresh`.
   * Undefined when base's root does not hold the run, or when the root
   * needs what only `assemble` does.
   */
  private static splice(
    t: CRDTFlatTree,
    base: FlatView,
    blocks: Array<FlatBlock>,
    old: Array<FlatNode>,
    after: FlatNode | undefined,
    fresh: Array<FlatNode>,
  ): FlatView | undefined {
    const g = t.getSchema()?.grid;
    if (g && !g.table) {
      return;
    }
    const bc = base.root.children;
    if (base.filled || (g && gridIsTable(g, base.root))) {
      return;
    }
    const e = after ? bc.indexOf(after) : bc.length;
    if (e < 0) {
      return;
    }
    const s = e - old.length;
    if (s < 0) {
      return;
    }
    for (let i = 0; i < old.length; i++) {
      if (bc[s + i] !== old[i]) {
        return;
      }
    }
    const root = new FlatNode(t.getRootType(), undefined, 0);
    root.children = bc.slice(0, s).concat(fresh, bc.slice(e));
    if (!root.children.length || (g && gridIsTable(g, root))) {
      return;
    }
    let size = base.root.sizeMemo ?? base.root.size();
    for (const n of old) {
      size -= n.size();
    }
    for (const n of fresh) {
      n.parent = root;
      size += n.size();
    }
    root.sizeMemo = size;
    for (let i = blocks.length - 1; i >= 0 && !root.last; i--) {
      const bt = blocks[i].toks;
      if (bt.length) {
        root.last = bt[bt.length - 1];
      }
    }
    return new FlatView(root, blocks, t.getRGA().getHead());
  }

  /**
   * `assemble` puts the blocks' nodes under a new root, and gives an empty
   * required root its default children. Undefined when the root is a table
   * of the grid and the view has several blocks (its rows are padded
   * together, see `build`).
   */
  private static assemble(
    t: CRDTFlatTree,
    blocks: Array<FlatBlock>,
    whole = false,
  ): FlatView | undefined {
    const schema = t.getSchema();
    const root = new FlatNode(t.getRootType(), undefined, 0);
    let size = 0;
    for (const b of blocks) {
      for (const n of b.nodes) {
        n.parent = root;
        root.children.push(n);
        size += n.size();
      }
    }
    if (schema?.grid && gridIsTable(schema.grid, root)) {
      if (!whole && blocks.length > 1) {
        return;
      }
      // the rows directly under the root (one block): pad them together
      const rows = root.children.filter((r) => r.type === schema.grid!.row);
      if (!spanned(root)) {
        const order = colOrder(rows);
        for (const r of rows) {
          padRow(r, order, schema.grid);
          memoSizes(r);
        }
      }
      size = 0;
      for (const n of root.children) {
        size += n.size();
      }
    }
    let filled = false;
    if (schema && !root.children.length && schema.required.has(root.type)) {
      fillRequired(root, schema);
      filled = root.children.length > 0;
      for (const n of root.children) {
        size += memoSizes(n);
      }
    }
    root.sizeMemo = size;
    for (let i = blocks.length - 1; i >= 0 && !root.last; i--) {
      const bt = blocks[i].toks;
      if (bt.length) {
        root.last = bt[bt.length - 1];
      }
    }
    const v = new FlatView(root, blocks, t.getRGA().getHead());
    v.filled = filled;
    return v;
  }

  /**
   * `kids` are the children of p, the view's own root for a root: the nodes
   * of a block are shared by the views that keep it, and the root a node
   * names as parent may be another view's.
   */
  private kids(p: FlatNode): Array<FlatNode> {
    return p.parent ? p.children : this.root.children;
  }

  /**
   * `toXML` is the XML of the view, in the format of Tree.toXML.
   */
  public toXML(): string {
    const walk = (n: FlatNode): string => {
      if (n.isText()) {
        return n.value();
      }
      let s = `<${n.type}`;
      const attrs = n.attrs();
      if (attrs) {
        for (const k of Object.keys(attrs).sort((a, b) =>
          a < b ? -1 : a > b ? 1 : 0,
        )) {
          s += ` ${escapeXMLAttr(k)}="${escapeXMLAttr(xmlAttr(attrs[k]))}"`;
        }
      }
      s += '>';
      for (const c of n.children) {
        s += walk(c);
      }
      return s + `</${n.type}>`;
    };
    return walk(this.root);
  }

  /**
   * `toTreeNode` is the view as TreeNodes, a text node for each, attribute
   * values read back (see `readAttr`).
   */
  public toTreeNode(): TreeNode {
    const walk = (n: FlatNode): TreeNode => {
      if (n.isText()) {
        return { type: FlatTextType, value: n.value() };
      }
      const out: TreeNode = { type: n.type, children: n.children.map(walk) };
      const attrs = n.attrs();
      if (attrs && Object.keys(attrs).length) {
        out.attributes = Object.fromEntries(
          Object.entries(attrs).map(([k, v]) => [k, readAttr(v)]),
        ) as Indexable;
      }
      return out;
    };
    return walk(this.root);
  }

  /**
   * `toJSInfoForTest` is the view as Devtools shows a Tree: the live nodes
   * with their ids, indexes, paths, sizes and attributes. An element is
   * known by its marker and a text by its first character; a node without
   * a token of its own (one the schema added) by its place under its
   * parent.
   */
  public toJSInfoForTest(rootID: string): Devtools.TreeNodeInfo {
    const walk = (
      n: FlatNode,
      parent: Devtools.TreeNodeInfo | undefined,
      at: number,
      depth: number,
    ): Devtools.TreeNodeInfo => {
      const tok = n.marker ?? (n.isText() ? n.chars[0] : undefined);
      const id = !parent
        ? rootID
        : tok
          ? tok.id().toTestString()
          : `${parent.id}/${at}`;
      let index: number | undefined;
      let path: Array<number> | undefined;
      if (parent) {
        index = this.indexOf(n);
        path = this.indexToPath(index);
      }
      const attrs = n.isText() ? undefined : n.attrs();
      const info: Devtools.TreeNodeInfo = {
        id,
        type: n.type,
        parent: parent?.id,
        size: n.isText() ? n.size() : n.size() - (parent ? 2 : 0),
        value: n.isText() ? n.value() : undefined,
        isRemoved: false,
        children: [],
        depth,
        attributes:
          attrs && Object.keys(attrs).length
            ? Object.fromEntries(
                Object.entries(attrs).map(([k, v]) => [k, readAttr(v)]),
              )
            : undefined,
        index,
        path,
      };
      this.kids(n).forEach((c, i) =>
        info.children.push(walk(c, info, i, depth + 1)),
      );
      return info;
    };
    return walk(this.root, undefined, 0, 0);
  }

  /**
   * `toJSON` is the JSON of the view, in the format of Tree.toJSON.
   */
  public toJSON(): string {
    return JSON.stringify(this.toTreeNode());
  }

  /**
   * `len` is the length of the root's content in Tree indexes.
   */
  public len(): number {
    return this.root.size();
  }

  /**
   * `gapAt` resolves a Tree index. At a boundary between a text node and the
   * next child the text node (its end) is chosen, and so is the start of a
   * text node right after an element: the gap where text goes in. With
   * `end`, at a boundary between an element and the text node after it, the
   * gap after the element is chosen: a range that ends there does not reach
   * into that text node.
   */
  public gapAt(index: number, end = false): FlatGap {
    if (index < 0 || index > this.len()) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `flat tree: index out of range: ${index}`,
      );
    }
    const locate = (n: FlatNode, idx: number): FlatGap => {
      let pos = 0;
      const kids = this.kids(n);
      for (let i = 0; i < kids.length; i++) {
        const c = kids[i];
        if (c.isText()) {
          const l = c.size();
          if (end && idx === pos && i > 0 && !kids[i - 1].isText()) {
            return { parent: n, child: i, offset: 0 };
          }
          if (idx >= pos && idx <= pos + l) {
            return {
              parent: n,
              child: 0,
              text: c,
              offset: charIndexOf(c.chars, idx - pos),
            };
          }
          pos += l;
          continue;
        }
        if (idx === pos) {
          return { parent: n, child: i, offset: 0 };
        }
        const s = c.size();
        if (idx < pos + s) {
          return locate(c, idx - pos - 1);
        }
        pos += s;
      }
      return { parent: n, child: kids.length, offset: 0 };
    };
    return locate(this.root, index);
  }

  /**
   * `gapAtEnd` resolves the end of a range (see `gapAt`).
   */
  public gapAtEnd(index: number): FlatGap {
    return this.gapAt(index, true);
  }

  /**
   * `firstTok` is the first live token of the subtree of n (undefined:
   * none).
   */
  public firstTok(n: FlatNode): FlatTok | undefined {
    if (n.marker) {
      return n.marker;
    }
    if (n.chars.length) {
      return n.chars[0];
    }
    for (const c of this.kids(n)) {
      const t = this.firstTok(c);
      if (t) {
        return t;
      }
    }
    return;
  }

  private lastOfPrefix(n: FlatNode): FlatTok | undefined {
    const p = n.parent;
    if (!p) {
      return;
    }
    const kids = this.kids(p);
    const i = kids.indexOf(n);
    for (let j = i - 1; j >= 0; j--) {
      if (kids[j].last) {
        return kids[j].last;
      }
    }
    if (p.marker) {
      return p.marker;
    }
    return this.lastOfPrefix(p);
  }

  /**
   * `tokBefore` is the last live token before the subtree of n (undefined:
   * none).
   */
  public tokBefore(n: FlatNode): FlatTok | undefined {
    const first = this.firstTok(n);
    if (!first) {
      // an empty virtual node: the last token before it is the one before
      // its next sibling, or its parent's last one
      return this.lastOfPrefix(n);
    }
    const b = first.blk!;
    if (first.seq > 0) {
      return b.toks[first.seq - 1];
    }
    for (let i = this.blocks.indexOf(b) - 1; i >= 0; i--) {
      const bt = this.blocks[i].toks;
      if (bt.length) {
        return bt[bt.length - 1];
      }
    }
    return;
  }

  /**
   * `anchor` is the last live token before the gap (undefined: before every
   * token).
   */
  public anchor(g: FlatGap): FlatTok | undefined {
    if (g.text) {
      if (g.offset > 0) {
        return g.text.chars[g.offset - 1];
      }
      if (g.text.marker) {
        return g.text.marker;
      }
      return this.tokBefore(g.text);
    }
    if (g.child === 0) {
      if (g.parent.marker) {
        return g.parent.marker;
      }
      if (!g.parent.parent) {
        return;
      }
      return this.tokBefore(g.parent);
    }
    const prev = this.kids(g.parent)[g.child - 1];
    if (prev.last) {
      return prev.last;
    }
    return this.lastOfPrefix(prev);
  }

  /**
   * `posAfter` is the RGA position right after tok (the head when none).
   */
  public posAfter(tok: FlatTok | undefined): RGATreeSplitPos {
    if (!tok) {
      return RGATreeSplitPos.of(this.head.getID(), 0);
    }
    return tok.after();
  }

  /**
   * `deepening` is the deepening of a token other than a materialized
   * marker inserted right after tok (before every token when none), as the
   * walk that built the view found it (see `CRDTFlatTree.deepening`).
   */
  public deepening(tok: FlatTok | undefined): number {
    return tok ? tok.deepening : 0;
  }

  /**
   * `indexOf` is the Tree index right before n's open tag (or its first
   * character for a text node).
   */
  public indexOf(n: FlatNode): number {
    let idx = 0;
    for (let c = n; c.parent; c = c.parent) {
      for (const s of this.kids(c.parent)) {
        if (s === c) {
          break;
        }
        idx += s.size();
      }
      if (c.parent.parent) {
        idx++;
      }
    }
    return idx;
  }

  /**
   * `walk` visits every node in document order.
   */
  public walk(fn: (n: FlatNode) => void): void {
    const w = (n: FlatNode) => {
      fn(n);
      for (const c of this.kids(n)) {
        w(c);
      }
    };
    w(this.root);
  }

  /**
   * `childrenOf` are the children of n in this view.
   */
  public childrenOf(n: FlatNode): Array<FlatNode> {
    return this.kids(n);
  }

  // paths: the tree engine's rules (see flat_path.go)

  private contentStart(n: FlatNode): number {
    return n.parent ? this.indexOf(n) + 1 : 0;
  }

  /**
   * `pathToIndex` converts a path to an index.
   */
  public pathToIndex(path: Array<number>): number {
    if (!path.length) {
      throw new YorkieError(Code.ErrInvalidArgument, 'unreachable path');
    }
    let node = this.root;
    for (const k of path.slice(0, -1)) {
      const kids = pathKids(this.kids(node));
      if (k < 0 || k >= kids.length) {
        throw new YorkieError(Code.ErrInvalidArgument, 'unreachable path');
      }
      node = kids[k];
    }
    const last = path[path.length - 1];
    const base = this.contentStart(node);
    const kids = pathKids(this.kids(node));
    if (allText(kids)) {
      if (last < 0 || last > sizeOfNodes(kids)) {
        throw new YorkieError(Code.ErrInvalidArgument, 'unreachable path');
      }
      return base + last;
    }
    if (last < 0 || last > kids.length) {
      throw new YorkieError(Code.ErrInvalidArgument, 'unreachable path');
    }
    return base + sizeOfNodes(kids.slice(0, last));
  }

  /**
   * `indexToPath` converts an index to a path.
   */
  public indexToPath(index: number): Array<number> {
    const g = this.gapAt(index);
    let node = g.text ? g.text.parent! : g.parent;
    if (!node.parent) {
      node = this.root;
    }
    const children = this.kids(node);
    const kids = pathKids(children);
    const before: Array<FlatNode> = [];
    const upTo = g.text ? children.indexOf(g.text) : g.child;
    for (const c of children.slice(0, upTo)) {
      if (!(c.isText() && c.size() === 0)) {
        before.push(c);
      }
    }
    const path: Array<number> = [];
    if (g.text && g.text.size() > 0) {
      path.push(sizeOfNodes(before) + unitsOf(g.text.chars, g.offset));
    } else if (allText(kids)) {
      path.push(sizeOfNodes(before));
    } else {
      path.push(before.length);
    }
    for (; node.parent; node = node.parent) {
      path.push(
        pathKids(
          this.kids(node.parent.parent ? node.parent : this.root),
        ).indexOf(node),
      );
    }
    return path.reverse();
  }
}

/**
 * `unitsOf` is the UTF-16 length of the first n characters.
 */
export function unitsOf(chars: Array<FlatTok>, n: number): number {
  let u = 0;
  for (let i = 0; i < n; i++) {
    u += (chars[i].token as string).length;
  }
  return u;
}

/**
 * `charIndexOf` maps a UTF-16 offset in a text node to a character index;
 * an offset inside a surrogate pair is refused, as the tree engine does.
 */
function charIndexOf(chars: Array<FlatTok>, units: number): number {
  let u = 0;
  let k = 0;
  while (u < units && k < chars.length) {
    u += (chars[k++].token as string).length;
  }
  if (u !== units) {
    throw new YorkieError(
      Code.ErrInvalidArgument,
      `flat tree: index out of range: ${units} is inside a surrogate pair`,
    );
  }
  return k;
}

/**
 * `pathKids` are the children a path counts (empty text nodes left out).
 */
function pathKids(children: Array<FlatNode>): Array<FlatNode> {
  return children.filter((c) => !(c.isText() && c.size() === 0));
}

/**
 * `allText` tells whether the nodes are all text nodes.
 */
function allText(kids: Array<FlatNode>): boolean {
  return kids.length > 0 && kids.every((c) => c.isText());
}

/**
 * `sizeOfNodes` is the total size of the nodes in Tree indexes.
 */
function sizeOfNodes(ns: Array<FlatNode>): number {
  return ns.reduce((s, c) => s + c.size(), 0);
}
