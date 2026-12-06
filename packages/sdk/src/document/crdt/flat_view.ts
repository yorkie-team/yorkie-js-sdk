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
 * `FlatTok` is one live token with where it lives in the RGA. In the lists a
 * view keeps (a block's tokens, a text node's characters) one `FlatTok`
 * stands for a run of characters next to each other in one insertion
 * (`count` of them, from `offset`): a view holds no object per character.
 * The view hands out single tokens (see `tokAt`).
 */
export class FlatTok {
  /** how many tokens it stands for (1 for a marker) */
  public count = 1;
  /**
   * the characters of a run of more than one: a string when each is one
   * UTF-16 unit, else the characters
   */
  public chars?: string | Array<string>;
  /** the block it is in (see `FlatBlock`); `seq` is its (first) index there */
  public blk?: FlatBlock;
  /** the text node it is a character of (follow `next` to the latest) */
  public txt?: FlatNode;
  /** a marker's level in the tree: its stored level plus its deepening */
  public level = 0;
  /**
   * the deepening of a token inserted right after this one, the same after
   * every character of a run
   */
  public deepening = 0;

  constructor(
    public node: RGATreeSplitNode<FlatTokens>,
    public offset: number,
    /** the marker, or the first character of a run */
    public token: FlatToken,
    public seq: number,
  ) {}

  /**
   * `char` is the k-th character of a run.
   */
  public char(k: number): string {
    if (this.count === 1) {
      return this.token as string;
    }
    return this.chars![k];
  }

  /**
   * `like` is a run from this one's character `from` on, in its place in the
   * view.
   */
  private like(offset: number, count: number, from: number): FlatTok {
    const t = new FlatTok(this.node, offset, this.char(from), this.seq + from);
    t.count = count;
    t.blk = this.blk;
    t.txt = this.txt;
    t.deepening = this.deepening;
    return t;
  }

  /**
   * `tokAt` is the k-th token of this run: itself when it stands for one.
   */
  public tokAt(k: number): FlatTok {
    if (this.count === 1) {
      return this;
    }
    return this.like(this.offset + k, 1, k);
  }

  /**
   * `lastTok` is the last token of this run.
   */
  public lastTok(): FlatTok {
    return this.tokAt(this.count - 1);
  }

  /**
   * `sub` is the run of this one's characters [from, to), itself when that
   * is all of them.
   */
  public sub(from: number, to: number): FlatTok {
    if (from === 0 && to === this.count) {
      return this;
    }
    const t = this.like(this.offset + from, to - from, from);
    if (t.count > 1) {
      t.chars = this.chars!.slice(from, to);
    }
    return t;
  }

  /**
   * `units` is the UTF-16 length of the first n characters of a run.
   */
  public units(n: number): number {
    if (this.count === 1) {
      return n ? (this.token as string).length : 0;
    }
    const c = this.chars!;
    if (typeof c === 'string') {
      return n;
    }
    let u = 0;
    for (let i = 0; i < n; i++) {
      u += c[i].length;
    }
    return u;
  }

  /**
   * `value` is the text of a run.
   */
  public value(): string {
    if (this.count === 1) {
      return this.token as string;
    }
    const c = this.chars!;
    return typeof c === 'string' ? c : c.join('');
  }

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
 * `noNodes` and `noToks` are the empty lists nodes start with, shared and
 * never changed: a node gets a list of its own when one is put in (see
 * `FlatNode.addChild`).
 */
const noNodes: Array<FlatNode> = Object.freeze(
  [],
) as unknown as Array<FlatNode>;
const noToks: Array<FlatTok> = Object.freeze([]) as unknown as Array<FlatTok>;

/**
 * `charsOf` are the characters of tokens[from, to) of one insertion, for a
 * run (see `FlatTok.chars`).
 */
export function charsOf(
  tokens: Array<FlatToken>,
  from: number,
  to: number,
): string | Array<string> {
  const out = tokens.slice(from, to) as Array<string>;
  for (const c of out) {
    if (c.length !== 1) {
      return out;
    }
  }
  return out.join('');
}

/**
 * `sameTok` tells whether a and b are the same token (undefined: before
 * every token). The view makes a character's `FlatTok` when it is asked for
 * one, so two of them for one character are equal but not the same object.
 */
export function sameTok(a?: FlatTok, b?: FlatTok): boolean {
  if (!a || !b) {
    return a === b;
  }
  if (a === b) {
    return true;
  }
  const x = a.node.getID();
  const y = b.node.getID();
  return (
    x.getCreatedAt().equals(y.getCreatedAt()) &&
    x.getOffset() + a.offset === y.getOffset() + b.offset
  );
}

/**
 * `FlatNode` is a node of the view.
 */
export class FlatNode {
  /** its children (none: a shared empty list, see `addChild`) */
  public children: Array<FlatNode> = noNodes;
  /** the characters of a text node, as runs (see `FlatTok`) */
  public runs: Array<FlatTok> = noToks;
  /** how many characters the runs hold */
  public nChars = 0;
  /**
   * the last token of the node's subtree, or the run it is the last
   * character of (see `lastTok`)
   */
  public last?: FlatTok;
  /** a cell's column key ('' when none) */
  public col = '';
  /** markers that made the same virtual node real concurrently */
  public group: Array<FlatTok> = noToks;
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
    for (const r of this.runs) {
      s += r.value();
    }
    return s;
  }

  /**
   * `lastTok` is the last token of the node's subtree (undefined: none).
   */
  public lastTok(): FlatTok | undefined {
    return this.last?.lastTok();
  }

  /**
   * `runOf` is the run the k-th character of a text node is in and where in
   * it; for k at the end, the number of runs.
   */
  public runOf(k: number): [number, number] {
    for (let i = 0; i < this.runs.length; i++) {
      const c = this.runs[i].count;
      if (k < c) {
        return [i, k];
      }
      k -= c;
    }
    return [this.runs.length, 0];
  }

  /**
   * `charAt` is the k-th character of a text node.
   */
  public charAt(k: number): FlatTok {
    const [i, at] = this.runOf(k);
    return this.runs[i].tokAt(at);
  }

  /**
   * `addRun` puts the characters of a run at the end of a text node.
   */
  public addRun(r: FlatTok): void {
    if (this.runs.length) {
      this.runs.push(r);
    } else {
      this.runs = [r];
    }
    this.nChars += r.count;
  }

  /**
   * `addChild` puts a child at the end, or at `pos`.
   */
  public addChild(c: FlatNode, pos = this.children.length): void {
    if (!this.children.length) {
      this.children = [c];
    } else if (pos === this.children.length) {
      this.children.push(c);
    } else {
      this.children.splice(pos, 0, c);
    }
  }

  /**
   * `addGroup` folds a marker into the node (see `group`).
   */
  public addGroup(tok: FlatTok): void {
    if (this.group.length) {
      this.group.push(tok);
    } else {
      this.group = [tok];
    }
  }

  /**
   * `unitsIn` is the UTF-16 length of the characters [from, to) of a text
   * node, read from them alone.
   */
  public unitsIn(from: number, to: number): number {
    let [i, at] = this.runOf(from);
    let u = 0;
    for (let k = from; k < to; i++, at = 0) {
      const r = this.runs[i];
      const end = Math.min(r.count, at + to - k);
      u += r.units(end) - r.units(at);
      k += end - at;
    }
    return u;
  }

  /**
   * `units` is the UTF-16 length of the first k characters of a text node.
   */
  public units(k: number): number {
    let u = 0;
    for (const r of this.runs) {
      if (k <= r.count) {
        return u + r.units(k);
      }
      u += r.units(r.count);
      k -= r.count;
    }
    return u;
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
      return this.units(this.nChars);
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
    r.addChild(cell, pos);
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
    p.addChild(c);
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
  let s = n.isText() ? n.units(n.nChars) : 2;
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
  /** its live tokens, characters by runs, each with its (first) index */
  toks: Array<FlatTok>;
  nodes: Array<FlatNode>;
  /**
   * scopes of its runs whose marker is outside it, live when built
   * (undefined: none)
   */
  ext?: Map<string, { id: RGATreeSplitNodeID; live: boolean }>;
  /** the id of the token that starts it (undefined: the start) */
  first?: RGATreeSplitNodeID;
  /** the deepening extents open at its start */
  deep: FlatDeepening;
};

/**
 * `blockCount` is the number of live tokens of a block.
 */
function blockCount(b: FlatBlock): number {
  const last = b.toks[b.toks.length - 1];
  return last ? last.seq + last.count : 0;
}

/**
 * `blockEntry` is the index in a block's toks of what holds the token of
 * index seq (the number of entries for seq at the end).
 */
function blockEntry(b: FlatBlock, seq: number): number {
  let lo = 0;
  let hi = b.toks.length - 1;
  let at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (b.toks[mid].seq <= seq) {
      at = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (at < 0 || seq >= b.toks[at].seq + b.toks[at].count) {
    return b.toks.length;
  }
  return at;
}

/**
 * `blockTokAt` is the token of index seq of a block.
 */
function blockTokAt(b: FlatBlock, seq: number): FlatTok {
  const e = b.toks[blockEntry(b, seq)];
  return e.tokAt(seq - e.seq);
}

/**
 * `renumber` gives the entries of b from i on their indexes and the block.
 */
function renumber(b: FlatBlock, i: number): void {
  let seq = i > 0 ? b.toks[i - 1].seq + b.toks[i - 1].count : 0;
  for (let k = i; k < b.toks.length; k++) {
    b.toks[k].seq = seq;
    b.toks[k].blk = b;
    seq += b.toks[k].count;
  }
}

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
  // the run of characters the next one may join (see `FlatTok`), its
  // characters read when it ends
  let run: FlatTok | undefined;
  let runSrc: Array<FlatToken> = [];
  const close = () => {
    if (run && run.count > 1) {
      run.chars = charsOf(runSrc, run.offset, run.offset + run.count);
    }
    run = undefined;
  };
  const begin = (start: number, first?: RGATreeSplitNodeID) => {
    close();
    cur = {
      start,
      len: 0,
      toks: [],
      nodes: [],
      first,
      deep: deep.snapshot(),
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
          (cur!.ext ??= new Map()).set(scopeKey, {
            id: v.scope!,
            live: !dead,
          });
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
            close();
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
            close();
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
        (cur!.ext ??= new Map()).set(scopeKey, { id: v.scope!, live: true });
      }
      const deepening = deepens ? deep.size() : 0;
      // a character next to the run before it in one insertion, with the
      // same deepening after it, joins the run
      if (
        !m &&
        run &&
        run.node === node &&
        run.offset + run.count === i &&
        run.deepening === deepening &&
        cur!.toks[cur!.toks.length - 1] === run
      ) {
        run.count++;
        continue;
      }
      close();
      const last = cur!.toks[cur!.toks.length - 1];
      const tok = new FlatTok(node, i, tk, last ? last.seq + last.count : 0);
      if (m) {
        tok.level = m.getLevel() + depth;
      } else {
        run = tok;
        runSrc = v.tokens;
      }
      tok.deepening = deepening;
      tok.blk = cur;
      cur!.toks.push(tok);
    }
    close();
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
          p.addChild(n);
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
          ex.addGroup(tok);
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
      parent.addChild(n);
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
      parent.addChild(n);
      stack.push(n);
      parent = n;
    }
    parent.addRun(tok);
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
      ? `"${Array.from({ length: n.nChars }, (_, k) => n.charAt(k).id().toIDString()).join(',')}"`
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
    if (!b || b.len !== blockCount(b)) {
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
    if (at + r > blockCount(b)) {
      return;
    }
    if (h.n > 0) {
      if (at < 1) {
        return;
      }
      anchor = blockTokAt(b, at - 1);
      if (typeof anchor.token !== 'string') {
        return;
      }
      T = textOf(anchor);
    }
    // the removed tokens [at, at+r), run by run
    const gone = new Set(h.removed);
    for (let seq = at; seq < at + r; ) {
      const e = b.toks[blockEntry(b, seq)];
      if (typeof e.token !== 'string') {
        return;
      }
      const end = Math.min(e.seq + e.count, at + r);
      const id = e.node.getID();
      for (let k = seq; k < end; k++) {
        const key = RGATreeSplitNodeID.of(
          id.getCreatedAt(),
          id.getOffset() + e.offset + k - e.seq,
        ).toIDString();
        if (!gone.has(key)) {
          return;
        }
      }
      const n = textOf(e);
      if (!n || (T && n !== T)) {
        return;
      }
      T = n;
      seq = end;
    }
    if (!T || !T.parent || !T.nChars) {
      return;
    }
    // the characters of the text node and of the block line up: the ones at
    // the ends of the change are the block's
    const first = T.runs[0].seq;
    const k0 = anchor ? anchor.seq - first + 1 : at - first;
    if (
      anchor &&
      (k0 < 1 || k0 > T.nChars || T.charAt(k0 - 1).seq !== anchor.seq)
    ) {
      return;
    }
    if (
      r &&
      (k0 < 0 ||
        k0 + r > T.nChars ||
        T.charAt(k0).seq !== at ||
        T.charAt(k0 + r - 1).seq !== at + r - 1)
    ) {
      return;
    }
    if (T.nChars - r + h.n === 0) {
      return;
    }
    // the inserted characters
    const node = h.inserted;
    let added: FlatTok | undefined;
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
        if (!b.ext?.has(sc.toIDString())) {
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
      const tokens = node.getValue().tokens;
      added = new FlatTok(node, 0, tokens[0], 0);
      added.count = h.n;
      if (h.n > 1) {
        added.chars = charsOf(tokens, 0, h.n);
      }
      added.deepening = anchor!.deepening;
      added.blk = b;
    }
    // the runs the change replaces in the text node, and in the block
    const oldR = T.runs;
    const [ra, off0] = T.runOf(k0);
    const [rb, off1] = T.runOf(k0 + r);
    const cut = off1 > 0 ? rb + 1 : rb;
    const repl: Array<FlatTok> = [];
    if (off0 > 0) {
      repl.push(oldR[ra].sub(0, off0));
    }
    if (added) {
      repl.push(added);
    }
    if (off1 > 0) {
      repl.push(oldR[rb].sub(off1, oldR[rb].count));
    }
    // in the block, the same runs from entry ea (an insertion between two
    // runs goes right after the anchor's)
    let ea: number;
    if (cut > ra) {
      ea = blockEntry(b, oldR[ra].seq);
    } else if (ra > 0) {
      ea = blockEntry(b, oldR[ra - 1].seq);
      if (b.toks[ea] !== oldR[ra - 1]) {
        return;
      }
      ea++;
    } else {
      return;
    }
    for (let i = ra; i < cut; i++) {
      if (b.toks[ea + i - ra] !== oldR[i]) {
        return;
      }
    }
    const newR = oldR.slice(0, ra).concat(repl, oldR.slice(cut));
    const newN = T.nChars - r + h.n;
    // the event, in "before" indexes (as the views' text diff would give)
    const baseIdx = base.indexOf(T);
    const oldAt = runIndex(oldR);
    const newAt = runIndex(newR);
    let pre = k0;
    while (pre < T.nChars && pre < newN && oldAt(pre) === newAt(pre)) {
      pre++;
    }
    let suf = Math.min(T.nChars - k0 - r, T.nChars - pre, newN - pre);
    while (
      suf < T.nChars - pre &&
      suf < newN - pre &&
      oldAt(T.nChars - 1 - suf) === newAt(newN - 1 - suf)
    ) {
      suf++;
    }
    let mid = '';
    for (let k = pre; k < newN - suf; k++) {
      mid += newAt(k);
    }
    const evFrom = baseIdx + T.units(pre);
    const change = {
      kind: 'text' as const,
      from: evFrom,
      to: baseIdx + T.units(T.nChars - suf),
      value: mid ? [{ type: FlatTextType, value: mid }] : undefined,
    };
    // copy the text node and its ancestors with the change
    const du = (added ? added.units(added.count) : 0) - T.unitsIn(k0, k0 + r);
    const oldLast = oldR[oldR.length - 1];
    const newLast = newR[newR.length - 1];
    const copy = (n: FlatNode): FlatNode => {
      const m = new FlatNode(n.type, n.parent, n.level, n.marker);
      m.children = n.children;
      m.runs = n.runs;
      m.nChars = n.nChars;
      m.last = n.last === oldLast ? newLast : n.last;
      m.col = n.col;
      m.group = n.group;
      m.implicit = n.implicit;
      m.sizeMemo = (n.sizeMemo ?? n.size()) + du;
      return m;
    };
    const T2 = copy(T);
    T2.runs = newR;
    T2.nChars = newN;
    T2.last = newLast;
    let child = T;
    let child2 = T2;
    let p = T.parent;
    const copies: Array<FlatNode> = [];
    while (p && p.parent) {
      const p2 = copy(p);
      p2.children = p.children.map((x) => (x === child ? child2 : x));
      copies.push(p2);
      child = p;
      child2 = p2;
      p = p.parent;
    }
    const ni = b.nodes.indexOf(child);
    if (ni < 0) {
      return;
    }
    // nothing changed so far but new objects: commit
    T.next = T2;
    for (const x of repl) {
      x.txt = T2;
    }
    for (const p2 of copies) {
      for (const x of p2.children) {
        x.parent = p2;
      }
    }
    b.nodes = b.nodes.slice();
    b.nodes[ni] = child2;
    b.toks.splice(ea, cut - lo, ...repl);
    renumber(b, ea);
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
    // the last block starting at or before lo, and the one before it
    let a = 0;
    for (let l = 0, h = blocks.length - 1; l <= h; ) {
      const m = (l + h) >> 1;
      if (blocks[m].start <= lo) {
        a = m;
        l = m + 1;
      } else {
        h = m - 1;
      }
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
        const ext = blocks[i].ext;
        if (!ext) {
          continue;
        }
        for (const sc of ext.values()) {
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
      // its unit, with the same deepening open. The units the rebuild asks
      // about only grow, so the kept block at a unit is found by walking on.
      let stoppedAt = -1;
      let k = j;
      const res = collectBlocks(t, from, (unit, id, deep) => {
        while (k < blocks.length && blocks[k].start + delta < unit) {
          k++;
        }
        const f = k < blocks.length ? blocks[k].first : undefined;
        if (
          f &&
          blocks[k].start + delta === unit &&
          f.equals(id) &&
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
    // the old tokens of those rows: the entries [e0, e1)
    const s0 = startTok.seq;
    const e0 = blockEntry(T, s0);
    const e1 = endTok ? blockEntry(T, endTok.seq) : T.toks.length;
    if (T.toks[e0] !== startTok || (endTok && T.toks[e1] !== endTok)) {
      return bail('seq');
    }
    // markers the change made or removed: no other row may hang on them
    const oldMarks = new Set<string>();
    for (let i = e0; i < e1; i++) {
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
        if (i === e0) {
          i = e1;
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
    fake.addChild(TN2);
    for (let i = 0, seq = s0; i < run.toks.length; i++) {
      run.toks[i].seq = seq;
      seq += run.toks[i].count;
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
    T.toks.splice(e0, e1 - e0, ...run.toks);
    renumber(T, e0);
    for (const [sc, lv] of run.ext ?? []) {
      if (!T.ext?.has(sc)) {
        (T.ext ??= new Map()).set(sc, lv);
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
        root.addChild(n);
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
      const tok = n.marker ?? (n.isText() ? n.runs[0]?.tokAt(0) : undefined);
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
              offset: charIndexOf(c, idx - pos),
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
    if (n.runs.length) {
      return n.runs[0].tokAt(0);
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
        return kids[j].lastTok();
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
      return blockTokAt(b, first.seq - 1);
    }
    for (let i = this.blockIndex(b) - 1; i >= 0; i--) {
      const bt = this.blocks[i].toks;
      if (bt.length) {
        return bt[bt.length - 1].lastTok();
      }
    }
    return;
  }

  /**
   * `blockIndex` is the index of b in the view's blocks (-1: none). The
   * blocks of the latest view are in the order of their starts.
   */
  private blockIndex(b: FlatBlock): number {
    let lo = 0;
    let hi = this.blocks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.blocks[mid].start < b.start) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    if (lo < this.blocks.length && this.blocks[lo] === b) {
      return lo;
    }
    return this.blocks.indexOf(b);
  }

  /**
   * `anchor` is the last live token before the gap (undefined: before every
   * token).
   */
  public anchor(g: FlatGap): FlatTok | undefined {
    if (g.text) {
      if (g.offset > 0) {
        return g.text.charAt(g.offset - 1);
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
      return prev.lastTok();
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
      path.push(sizeOfNodes(before) + g.text.units(g.offset));
    } else if (allText(kids)) {
      path.push(sizeOfNodes(before));
    } else {
      path.push(before.length);
    }
    for (; node.parent; node = node.parent) {
      path.push(
        pathIndexOf(
          this.kids(node.parent.parent ? node.parent : this.root),
          node,
        ),
      );
    }
    return path.reverse();
  }
}

/**
 * `runIndex` reads the k-th character of a text node's runs.
 */
function runIndex(runs: Array<FlatTok>): (k: number) => string {
  const starts: Array<number> = [];
  let n = 0;
  for (const r of runs) {
    starts.push(n);
    n += r.count;
  }
  return (k: number) => {
    let lo = 0;
    let hi = runs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= k) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return runs[lo].char(k - starts[lo]);
  };
}

/**
 * `charIndexOf` maps a UTF-16 offset in a text node to a character index;
 * an offset inside a surrogate pair is refused, as the tree engine does.
 */
function charIndexOf(n: FlatNode, units: number): number {
  let u = 0;
  let k = 0;
  for (const r of n.runs) {
    if (u >= units) {
      break;
    }
    const c = r.count === 1 ? undefined : r.chars!;
    if (typeof c === 'string' && u + r.count <= units) {
      // each character one unit
      u += r.count;
      k += r.count;
      continue;
    }
    for (let i = 0; i < r.count && u < units; i++) {
      u += r.char(i).length;
      k++;
    }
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
 * `pathIndexOf` is the index of n among the children a path counts (see
 * `pathKids`), -1 when it is not one of them.
 */
function pathIndexOf(children: Array<FlatNode>, n: FlatNode): number {
  let k = 0;
  for (const c of children) {
    if (c === n) {
      return c.isText() && c.size() === 0 ? -1 : k;
    }
    if (!(c.isText() && c.size() === 0)) {
      k++;
    }
  }
  return -1;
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
