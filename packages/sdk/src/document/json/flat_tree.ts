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
 * FlatTree has the Tree API over a token line (Tree v3). Index and path
 * rules stay the Tree's; this layer translates them into token edits:
 *
 * - text: characters only when a text node of the parent touches the gap,
 *   otherwise a new text marker one level below the parent and the
 *   characters;
 * - an element: a new child of the parent one level below it, and when it
 *   lands inside a text node, a new text marker for the characters after it;
 * - split level n: copies of the n ancestors' markers (attributes kept with
 *   their own tickets), and a text marker when characters follow;
 * - a range delete: every live token between the two gaps (a boundary in the
 *   range is a merge);
 * - style: a write on the marker of every element whose start or end token
 *   is in the range.
 *
 * It mirrors yorkie's pkg/document/json/flat_tree.go.
 */
import { TimeTicket } from '@yorkie-js/sdk/src/document/time/ticket';
import { ChangeContext } from '@yorkie-js/sdk/src/document/change/context';
import {
  RGATreeSplitNode,
  RGATreeSplitNodeID,
  RGATreeSplitPos,
} from '@yorkie-js/sdk/src/document/crdt/rga_tree_split';
import {
  CRDTFlatTree,
  FlatAnchor,
  FlatAttr,
  FlatAttrWrite,
  FlatMarker,
  FlatToken,
  FlatTokens,
} from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import {
  FlatGap,
  FlatNode,
  FlatTok,
  sameTok,
  FlatView,
  gapParent,
  gridIsTable,
} from '@yorkie-js/sdk/src/document/crdt/flat_view';
import {
  FlatGrid,
  FlatSchema,
  FlatTextType,
  FlatTreeRule,
  newFlatSchema,
  textOnly,
} from '@yorkie-js/sdk/src/document/crdt/flat_rules';
import { FlatTreeEditOperation } from '@yorkie-js/sdk/src/document/operation/flat_tree_edit_operation';
import { FlatTreeStyleOperation } from '@yorkie-js/sdk/src/document/operation/flat_tree_style_operation';
import type {
  ElementNode,
  TextNode,
  TreeNode,
  TreePosStructRange,
  CRDTTreePosStruct,
} from '@yorkie-js/sdk/src/document/crdt/tree';
import type * as Devtools from '@yorkie-js/sdk/src/devtools/types';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';
import { stringifyObjectValues } from '@yorkie-js/sdk/src/util/object';
import type { Indexable } from '@yorkie-js/sdk/src/document/document';
import { ensureNoLoneSurrogate } from '@yorkie-js/sdk/src/document/json/strings';

/**
 * `FlatTreeOptions` are the options of a new FlatTree.
 */
export type FlatTreeOptions = {
  /**
   * `rules` is the view schema the tree carries with it (in its snapshots
   * and in the operation that sets it). None: the view is not corrected.
   */
  rules?: Array<FlatTreeRule>;
};

/**
 * `flatTicketKey` is the column-key form of a ticket, the same in every SDK:
 * "<lamport>:<delimiter>:<actor hex>".
 */
export function flatTicketKey(t: TimeTicket): string {
  return `${t.getLamportAsString()}:${t.getDelimiter()}:${t.getActorID()}`;
}

/**
 * `attrValue` is how a FlatTree stores an attribute value, as Tree stores
 * its own (see `stringifyObjectValues`): a string that is not JSON as it is,
 * which is what yorkie stores, and anything else as JSON, so that a string
 * that looks like JSON reads back as that string. `readAttr` reads it back.
 */
export function attrValue(v: unknown): string {
  return stringifyObjectValues({ v } as Indexable).v;
}

/**
 * `sortedKeys` returns the keys of the map in order.
 */
function sortedKeys(m?: Record<string, unknown>): Array<string> {
  return Object.keys(m ?? {}).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * `isText` tells whether the node is a text node.
 */
function isText(n: TreeNode): n is TextNode {
  return n.type === FlatTextType;
}

/**
 * `kidsOf` returns the children of the node.
 */
function kidsOf(n: TreeNode): Array<TreeNode> {
  return isText(n) ? [] : ((n as ElementNode).children ?? []);
}

/**
 * `flatMarker` creates a marker with the attributes, each stamped with the
 * ticket.
 */
function flatMarker(
  type: string,
  level: number,
  attrs: Record<string, unknown> | undefined,
  ticket: TimeTicket,
): FlatMarker {
  const m = new FlatMarker(type, level);
  for (const k of sortedKeys(attrs)) {
    m.attrs.push({
      key: k,
      value: attrValue(attrs![k]),
      removed: false,
      updatedAt: ticket,
    });
  }
  return m;
}

/**
 * `allText` tells whether the nodes are all text nodes.
 */
function allText(nodes: Array<TreeNode | undefined>): boolean {
  return nodes.every((n) => !n || isText(n));
}

/**
 * `flatTokensOf` flattens nodes into tokens starting at level. With omit (a
 * text-only parent of the schema holding nothing but text), a text node
 * carries no text marker. cols are the column keys of the cells among the
 * nodes.
 */
function flatTokensOf(
  schema: FlatSchema | undefined,
  nodes: Array<TreeNode | undefined>,
  level: number,
  ticket: TimeTicket,
  omit: boolean,
  cols: Map<TreeNode, string>,
): Array<FlatToken> {
  const out: Array<FlatToken> = [];
  for (const n of nodes) {
    if (!n) {
      continue;
    }
    if (isText(n)) {
      if (!omit) {
        out.push(new FlatMarker(FlatTextType, level));
      }
      for (const ch of n.value) {
        out.push(ch);
      }
      continue;
    }
    const e = n as ElementNode;
    const m = flatMarker(e.type, level, e.attributes, ticket);
    m.colKey = cols.get(n) ?? '';
    out.push(m);
    const kids = e.children ?? [];
    const only = textOnly(schema, e.type) && allText(kids);
    out.push(...flatTokensOf(schema, kids, level + 1, ticket, only, cols));
  }
  return out;
}

/**
 * `isTableNode` tells whether n is a table of grid g: of the table type
 * when g names one, else a node holding a row.
 */
function isTableNode(g: FlatGrid, n: TreeNode): boolean {
  if (g.table) {
    return n.type === g.table;
  }
  return kidsOf(n).some((c) => c.type === g.row);
}

/**
 * `assignCols` gives the cells of the tables and rows of grid g in nodes
 * column keys: a new table gets <ticket>.<index>, a new row the keys of ref
 * (a row next to it), and a new cell of a row the group key of its index.
 */
function assignCols(
  g: FlatGrid | undefined,
  nodes: Array<TreeNode | undefined>,
  ticket: TimeTicket,
  ref?: Array<string>,
  cellKey?: () => string,
): Map<TreeNode, string> {
  const cols = new Map<TreeNode, string>();
  if (!g) {
    return cols;
  }
  const set = (n: TreeNode, key: string) => {
    if (n.type === g.cell) {
      cols.set(n, key);
    }
  };
  for (const n of nodes) {
    if (!n) {
      continue;
    }
    if (n.type === g.row) {
      kidsOf(n).forEach((c, ci) => {
        if (ref && ci < ref.length && ref[ci]) {
          set(c, ref[ci]);
        } else {
          set(c, `${flatTicketKey(ticket)}.${ci}`);
        }
      });
    } else if (n.type === g.cell) {
      if (cellKey) {
        set(n, cellKey());
      }
    } else if (isTableNode(g, n)) {
      for (const r of kidsOf(n)) {
        kidsOf(r).forEach((c, ci) => set(c, `${flatTicketKey(ticket)}.${ci}`));
      }
    }
  }
  return cols;
}

/**
 * `copyNodes` deep-copies nodes, so the tokens made from them never share
 * the caller's.
 */
function copyNodes(
  nodes: Array<TreeNode | undefined>,
): Array<TreeNode | undefined> {
  const cp = (n: TreeNode): TreeNode => {
    if (isText(n)) {
      return { type: n.type, value: n.value };
    }
    const e = n as ElementNode;
    const out: ElementNode = {
      type: e.type,
      children: (e.children ?? []).map(cp),
    };
    if (e.attributes) {
      out.attributes = { ...e.attributes };
    }
    return out;
  };
  return nodes.map((n) => (n ? cp(n) : undefined));
}

/**
 * `validateNodes` checks the nodes of an edit as the Tree does: text and
 * elements are not passed together (unless mixed, inside an element), and a
 * text node has a value without lone surrogates.
 */
function validateNodes(nodes: Array<TreeNode | undefined>, mixed = false) {
  const list = nodes.filter((n): n is TreeNode => !!n);
  if (!mixed && list.length) {
    const text = isText(list[0]);
    if (list.some((n) => isText(n) !== text)) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'element node and text node cannot be passed together',
      );
    }
  }
  for (const n of list) {
    if (isText(n)) {
      if (!n.value?.length) {
        throw new YorkieError(
          Code.ErrInvalidArgument,
          'text node cannot have empty value',
        );
      }
      ensureNoLoneSurrogate(n.value);
    } else {
      validateNodes(kidsOf(n), true);
    }
  }
}

/**
 * `buildFlatTree` builds the element of a new FlatTree holding root, with
 * the view schema of the rules (none: no schema).
 */
export function buildFlatTree(
  root: ElementNode | undefined,
  ticket: TimeTicket,
  rules?: Array<FlatTreeRule>,
): CRDTFlatTree {
  const schema = newFlatSchema(rules);
  const rootType = root?.type ?? 'root';
  validateNodes(root?.children ?? [], true);
  const kids = copyNodes(root?.children ?? []);
  const cols = assignCols(schema?.grid, kids, ticket);
  const only = textOnly(schema, rootType) && allText(kids);
  const tree = CRDTFlatTree.create(
    ticket,
    flatTokensOf(schema, kids, 1, ticket, only, cols),
    rootType,
  );
  tree.setRules(rules);
  return tree;
}

/**
 * `omitText` tells whether a text node of parent goes without a text
 * marker: parent is text-only and holds nothing but text in the view (a
 * parent that holds an element, which only a schema-breaking edit leaves,
 * keeps the markers so the characters after the element are not read into
 * it).
 */
function omitText(
  schema: FlatSchema | undefined,
  v: FlatView,
  parent: FlatNode | undefined,
): boolean {
  if (!parent || !textOnly(schema, parent.type)) {
    return false;
  }
  return v.childrenOf(parent).every((c) => c.isText());
}

/**
 * `charsAfter` tells whether characters of the gap's text node follow it.
 */
function charsAfter(g: FlatGap): boolean {
  return !!g.text && g.offset < g.text.nChars;
}

/**
 * `flatContent` translates the inserted nodes at gap g.
 */
function flatContent(
  schema: FlatSchema | undefined,
  v: FlatView,
  g: FlatGap,
  contents: Array<TreeNode | undefined>,
  ticket: TimeTicket,
  cols: Map<TreeNode, string>,
): Array<FlatToken> {
  const parent = gapParent(g);
  const level = parent.level + 1;
  const out: Array<FlatToken> = [];
  let inText = !!g.text;
  for (const c of contents) {
    if (!c) {
      continue;
    }
    if (isText(c)) {
      if (inText) {
        for (const ch of c.value) {
          out.push(ch);
        }
        continue;
      }
      const omit = omitText(schema, v, parent) && allText(contents);
      out.push(...flatTokensOf(schema, [c], level, ticket, omit, cols));
      // what follows continues in this new text node
      inText = true;
      continue;
    }
    out.push(...flatTokensOf(schema, [c], level, ticket, false, cols));
    inText = false;
  }
  // an element put inside a text node: the characters after it continue in
  // a new text node at the same level
  if (!inText && charsAfter(g)) {
    out.push(new FlatMarker(FlatTextType, g.text!.level));
  }
  return out;
}

/**
 * `splitAttrsOf` returns the attributes of a split's new node given as
 * attrs, against the registers the split copies: a live register with the
 * same value is kept with its own ticket (a concurrent style of the split
 * node still reaches the copy), a changed or new key is written with the
 * edit's ticket, and a copied key left out of attrs is removed with it. A
 * copied removal of a key left out stays as it is.
 */
function splitAttrsOf(
  copied: Array<FlatAttr>,
  attrs: Record<string, string>,
  ticket: TimeTicket,
): Array<FlatAttr> {
  const out: Array<FlatAttr> = [];
  const seen = new Set<string>();
  for (const a of copied) {
    seen.add(a.key);
    const has = Object.prototype.hasOwnProperty.call(attrs, a.key);
    if (has && !a.removed && a.value === attrs[a.key]) {
      out.push(a);
    } else if (has) {
      out.push({
        key: a.key,
        value: attrs[a.key],
        removed: false,
        updatedAt: ticket,
      });
    } else if (a.removed) {
      out.push(a);
    } else {
      out.push({ key: a.key, value: '', removed: true, updatedAt: ticket });
    }
  }
  for (const k of sortedKeys(attrs)) {
    if (!seen.has(k)) {
      out.push({ key: k, value: attrs[k], removed: false, updatedAt: ticket });
    }
  }
  return out;
}

/**
 * `flatSplit` translates a split of the given number of ancestors at gap g.
 * A given splitAttrs is the attributes of the outermost copy (see
 * `splitAttrsOf`), written with the edit's ticket.
 */
function flatSplit(
  schema: FlatSchema | undefined,
  v: FlatView,
  g: FlatGap,
  splitLevel: number,
  splitAttrs?: Record<string, string>,
  ticket?: TimeTicket,
): Array<FlatToken> {
  const chain: Array<FlatNode> = [];
  for (
    let n: FlatNode | undefined = gapParent(g);
    n && n.parent && chain.length < splitLevel;
    n = n.parent
  ) {
    chain.push(n);
  }
  const out: Array<FlatToken> = [];
  for (let i = chain.length - 1; i >= 0; i--) {
    const n = chain[i];
    const m = new FlatMarker(n.type, n.level);
    const src = n.marker?.marker;
    if (n.marker && src) {
      // A split copy keeps the registers' own tickets and the column. It is
      // a new node, not the virtual one, and the pending range writes stay
      // on the marker they started at.
      for (const a of src.attrs) {
        m.attrs.push({ ...a });
      }
      m.colKey = src.colKey;
      // The copy is a piece of src's element; the edit drops the name where
      // the copy's stored level tells (see trimSplitOf).
      m.splitOf = src.splitOf ?? n.marker.id();
    }
    if (splitAttrs && ticket && i === chain.length - 1) {
      m.attrs = splitAttrsOf(m.attrs, splitAttrs, ticket);
    }
    out.push(m);
  }
  // the characters after the gap go on in the new copy's text node; a
  // text-only parent's text node has no marker
  if (charsAfter(g) && !omitText(schema, v, g.text!.parent)) {
    out.push(new FlatMarker(FlatTextType, g.text!.level));
  }
  return out;
}

/**
 * `maxSplitMaterialize` bounds the virtual ancestors a split makes real.
 */
const maxSplitMaterialize = 8;

/**
 * `splitVirtual` returns the first virtual node among the splitLevel
 * ancestors of gap g a split copies (undefined: none).
 */
function splitVirtual(g: FlatGap, splitLevel: number): FlatNode | undefined {
  let k = 0;
  for (
    let n: FlatNode | undefined = gapParent(g);
    n && n.parent && k < splitLevel;
    n = n.parent
  ) {
    if (n.virtual()) {
      return n;
    }
    k++;
  }
  return;
}

/**
 * `needsMarkers` tells whether an edit puts markers (a split, an element,
 * or text that needs a text node).
 */
function needsMarkers(
  contents: Array<TreeNode | undefined>,
  splitLevel: number,
): boolean {
  return splitLevel > 0 || contents.some((c) => !!c);
}

/**
 * `needsMarkersIn` tells whether an edit at a gap in a text node puts
 * markers.
 */
function needsMarkersIn(
  contents: Array<TreeNode | undefined>,
  splitLevel: number,
): boolean {
  return splitLevel > 0 || contents.some((c) => !!c && !isText(c));
}

/**
 * `innerLevel` returns the lowest level of the real markers inside n
 * (undefined: none).
 */
function innerLevel(v: FlatView, n: FlatNode): number | undefined {
  let low: number | undefined;
  const walk = (p: FlatNode) => {
    for (const k of v.childrenOf(p)) {
      if (k.marker && (low === undefined || k.level < low)) {
        low = k.level;
      }
      walk(k);
    }
  };
  walk(n);
  return low;
}

/**
 * `flatStyleTargets` are the elements whose start or end token is in
 * [from, to).
 */
function flatStyleTargets(
  v: FlatView,
  from: number,
  to: number,
): Array<FlatNode> {
  const out: Array<FlatNode> = [];
  v.walk((n) => {
    if (!n.parent || n.isText()) {
      return;
    }
    const open = v.indexOf(n);
    const close = open + n.size() - 1;
    if ((open >= from && open < to) || (close >= from && close < to)) {
      out.push(n);
    }
  });
  return out;
}

/**
 * `flatScope` is the nearest live scoped marker enclosing gap g (undefined
 * when none): what is inserted there lives only while that marker does.
 */
function flatScope(
  schema: FlatSchema | undefined,
  g: FlatGap,
): RGATreeSplitNodeID | undefined {
  if (!schema) {
    return;
  }
  for (let n: FlatNode | undefined = gapParent(g); n; n = n.parent) {
    if (n.marker && schema.scoped.has(n.type)) {
      return n.marker.id();
    }
  }
  return;
}

/**
 * `styleWrites` are the writes that set the attributes.
 */
function styleWrites(attrs: Record<string, unknown>): Array<FlatAttrWrite> {
  return sortedKeys(attrs).map((k) => ({
    key: k,
    value: attrValue(attrs[k]),
    removed: false,
  }));
}

/**
 * `removeWrites` are the writes that remove the keys.
 */
function removeWrites(keys: Array<string>): Array<FlatAttrWrite> {
  return keys.map((k) => ({ key: k, value: '', removed: true }));
}

/**
 * `tokKey` is the key of a token id.
 */
function tokKey(id: RGATreeSplitNodeID): string {
  return id.toIDString();
}

/**
 * `columnGroups` keeps per change the column key the cells one column
 * insert puts in at one index of a table share.
 */
const columnGroups = new WeakMap<ChangeContext, Map<string, string>>();

/**
 * `comparePath` compares two paths.
 */
function comparePath(a: Array<number>, b: Array<number>): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      return a[i] < b[i] ? -1 : 1;
    }
  }
  return a.length - b.length;
}

/**
 * `FlatTree` is the token-line Tree (Tree v3) with the API of `Tree`. It is
 * a separate type that lives beside `Tree` in a document.
 */
export class FlatTree {
  private initialRoot?: ElementNode;
  private rules?: Array<FlatTreeRule>;
  private context?: ChangeContext;
  private tree?: CRDTFlatTree;

  constructor(initialRoot?: ElementNode, options?: FlatTreeOptions) {
    this.initialRoot = initialRoot;
    this.rules = options?.rules;
    // rules that make no view schema are refused when the tree is made
    newFlatSchema(this.rules);
  }

  /**
   * `initialize` initialize this tree with context and internal tree.
   */
  public initialize(context: ChangeContext, tree: CRDTFlatTree): void {
    this.context = context;
    this.tree = tree;
  }

  /**
   * `buildElement` builds the element of this tree with the root and the
   * rules given to the constructor.
   */
  public buildElement(createdAt: TimeTicket): CRDTFlatTree {
    return buildFlatTree(this.initialRoot, createdAt, this.rules);
  }

  private ready(): [ChangeContext, CRDTFlatTree] {
    if (!this.context || !this.tree) {
      throw new YorkieError(
        Code.ErrNotInitialized,
        'Tree is not initialized yet',
      );
    }
    return [this.context, this.tree];
  }

  private view(): FlatView {
    return this.ready()[1].view();
  }

  /**
   * `getID` returns the ID of this tree.
   */
  public getID(): TimeTicket {
    return this.tree!.getID();
  }

  /**
   * `getRules` returns the rules of the tree's view schema (undefined:
   * none).
   */
  public getRules(): Array<FlatTreeRule> | undefined {
    return this.ready()[1].getRules();
  }

  /**
   * `getSize` returns the size of this tree.
   */
  public getSize(): number {
    return this.view().len();
  }

  /**
   * `edit` edits this tree with the given node. A given `splitAttrs` is the
   * full set of attributes of the outermost node the split creates (the
   * copy at `splitLevel`) instead of a copy of the split node's: a key kept
   * with the same value keeps the copied register, a changed or new key is
   * written by this edit, and a copied key left out is removed by it. The
   * inner copies are as without it. It needs a split (`splitLevel` above
   * zero) and no content.
   */
  public edit(
    fromIdx: number,
    toIdx: number,
    content?: TreeNode,
    splitLevel = 0,
    splitAttrs?: Record<string, unknown>,
  ): boolean {
    return this.editInternal(
      fromIdx,
      toIdx,
      content ? [content] : [],
      splitLevel,
      splitAttrs,
    );
  }

  /**
   * `editBulk` edits this tree with the given nodes.
   */
  public editBulk(
    fromIdx: number,
    toIdx: number,
    contents: Array<TreeNode>,
    splitLevel = 0,
  ): boolean {
    return this.editInternal(fromIdx, toIdx, contents, splitLevel);
  }

  /**
   * `editByPath` edits this tree with the given node and path. A given
   * `splitAttrs` is the attributes of the node the split creates (see
   * `edit`).
   */
  public editByPath(
    fromPath: Array<number>,
    toPath: Array<number>,
    content?: TreeNode,
    splitLevel = 0,
    splitAttrs?: Record<string, unknown>,
  ): boolean {
    const [from, to] = this.pathRange(fromPath, toPath);
    return this.editInternal(
      from,
      to,
      content ? [content] : [],
      splitLevel,
      splitAttrs,
    );
  }

  /**
   * `editBulkByPath` edits this tree with the given nodes and path.
   */
  public editBulkByPath(
    fromPath: Array<number>,
    toPath: Array<number>,
    contents: Array<TreeNode>,
    splitLevel = 0,
  ): boolean {
    const [from, to] = this.pathRange(fromPath, toPath);
    return this.editInternal(from, to, contents, splitLevel);
  }

  /**
   * `splitByPath` splits the node holding the position at path. A given
   * `splitAttrs` is the full set of attributes of the new node (see
   * `edit`); without it the new node copies the split node's.
   */
  public splitByPath(
    path: Array<number>,
    splitAttrs?: Record<string, unknown>,
  ): void {
    if (!path.length) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'path should not be empty',
      );
    }
    const v = this.view();
    const idx = v.pathToIndex(path);
    if (!gapParent(v.gapAt(idx)).parent) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'the root node cannot be split',
      );
    }
    this.editInternal(idx, idx, [], 1, splitAttrs);
  }

  /**
   * `mergeByPath` merges the element at path into its left sibling.
   */
  public mergeByPath(path: Array<number>): void {
    if (!path.length) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'path should not be empty',
      );
    }
    const v = this.view();
    const visible = (p: FlatNode) =>
      v.childrenOf(p).filter((c) => !(c.isText() && c.size() === 0));
    let parent = v.root;
    for (const k of path.slice(0, -1)) {
      const next = visible(parent)[k];
      if (!next) {
        throw new YorkieError(Code.ErrInvalidArgument, 'unreachable path');
      }
      parent = next;
    }
    const kids = visible(parent);
    const last = path[path.length - 1];
    const node = kids[last];
    if (!node || node.isText()) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'text node cannot be merged',
      );
    }
    const left = kids[last - 1];
    if (!left) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'the first child cannot be merged',
      );
    }
    this.editInternal(
      v.indexOf(left) + left.size() - 1,
      v.indexOf(node) + 1,
      [],
      0,
    );
  }

  /**
   * `style` sets the attributes to the elements of the given range.
   */
  public style(
    fromIdx: number,
    toIdx: number,
    attributes: { [key: string]: any },
  ): void {
    this.styleInternal(fromIdx, toIdx, styleWrites(attributes ?? {}));
  }

  /**
   * `removeStyle` removes the attributes from the elements of the given
   * range.
   */
  public removeStyle(
    fromIdx: number,
    toIdx: number,
    attributesToRemove: Array<string>,
  ): void {
    this.styleInternal(fromIdx, toIdx, removeWrites(attributesToRemove));
  }

  /**
   * `styleByPath` sets the attributes to the element at the given path.
   */
  public styleByPath(
    path: Array<number>,
    attributes: { [key: string]: any },
  ): void;
  /**
   * `styleByPath` sets the attributes to the elements in the given path
   * range.
   */
  public styleByPath(
    fromPath: Array<number>,
    toPath: Array<number>,
    attributes: { [key: string]: any },
  ): void;
  /**
   * `styleByPath` sets the attributes to the elements of the given path.
   * When called with two paths, it styles the range between them.
   */
  public styleByPath(
    fromPathOrPath: Array<number>,
    toPathOrAttrs: Array<number> | { [key: string]: any },
    maybeAttrs?: { [key: string]: any },
  ): void {
    const [from, to, attrs] = this.styleRange(
      fromPathOrPath,
      toPathOrAttrs,
      maybeAttrs,
    );
    this.styleInternal(from, to, styleWrites(attrs ?? {}));
  }

  /**
   * `removeStyleByPath` removes the attributes from the elements of the
   * given path range.
   */
  public removeStyleByPath(
    fromPath: Array<number>,
    toPath: Array<number>,
    attributesToRemove: Array<string>,
  ): void {
    const [from, to] = this.pathRange(fromPath, toPath);
    this.styleInternal(from, to, removeWrites(attributesToRemove));
  }

  private styleRange<T>(
    fromPathOrPath: Array<number>,
    toPathOrAttrs: Array<number> | T,
    maybeAttrs?: T,
  ): [number, number, T] {
    if (Array.isArray(toPathOrAttrs)) {
      const [from, to] = this.pathRange(fromPathOrPath, toPathOrAttrs);
      return [from, to, maybeAttrs!];
    }
    if (!fromPathOrPath.length) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'path should not be empty',
      );
    }
    const from = this.view().pathToIndex(fromPathOrPath);
    return [from, from + 1, toPathOrAttrs];
  }

  /**
   * `toXML` returns the XML encoding of this tree.
   */
  public toXML(): string {
    return this.view().toXML();
  }

  /**
   * `toJSON` returns the JSON encoding of this tree.
   */
  public toJSON(): string {
    return this.view().toJSON();
  }

  /**
   * `toJSForTest` returns value with meta data for testing.
   */
  public toJSForTest(): Devtools.JSONElement {
    return this.ready()[1].toJSForTest();
  }

  /**
   * `toJSInfoForTest` returns detailed node information for Devtools.
   */
  public toJSInfoForTest(): Devtools.TreeNodeInfo {
    return this.ready()[1].toJSInfoForTest();
  }

  /**
   * `getRootTreeNode` returns the root of the view as a TreeNode.
   */
  public getRootTreeNode(): TreeNode {
    return this.view().toTreeNode();
  }

  /**
   * `indexToPath` returns the path of the given index.
   */
  public indexToPath(index: number): Array<number> {
    return this.view().indexToPath(index);
  }

  /**
   * `pathToIndex` returns the index of the given path.
   */
  public pathToIndex(path: Array<number>): number {
    return this.view().pathToIndex(path);
  }

  /**
   * `pathRangeToPosRange` converts the path range into the position range.
   */
  public pathRangeToPosRange(
    range: [Array<number>, Array<number>],
  ): TreePosStructRange {
    const v = this.view();
    return [
      this.posOf(v, v.pathToIndex(range[0])),
      this.posOf(v, v.pathToIndex(range[1])),
    ];
  }

  /**
   * `indexRangeToPosRange` converts the index range into the position
   * range. A position is the id of the token right before it.
   */
  public indexRangeToPosRange(range: [number, number]): TreePosStructRange {
    const v = this.view();
    return [this.posOf(v, range[0]), this.posOf(v, range[1])];
  }

  /**
   * `posRangeToIndexRange` converts the position range into the index
   * range. A removed token resolves to the nearest live token before it.
   */
  public posRangeToIndexRange(range: TreePosStructRange): [number, number] {
    const v = this.view();
    const after = this.indexAfter(v);
    return [this.indexOfPos(after, range[0]), this.indexOfPos(after, range[1])];
  }

  /**
   * `posRangeToPathRange` converts the position range into the path range.
   */
  public posRangeToPathRange(
    range: TreePosStructRange,
  ): [Array<number>, Array<number>] {
    const v = this.view();
    const [from, to] = this.posRangeToIndexRange(range);
    return [v.indexToPath(from), v.indexToPath(to)];
  }

  private posOf(v: FlatView, idx: number): CRDTTreePosStruct {
    const tok = v.anchor(v.gapAt(idx));
    const id = tok ? tok.id() : this.tree!.getRGA().getHead().getID();
    const s = {
      createdAt: id.getCreatedAt().toStruct(),
      offset: id.getOffset(),
    };
    return { parentID: s, leftSiblingID: s };
  }

  /**
   * `indexAfter` is the index right after each live token of the view.
   */
  private indexAfter(v: FlatView): Map<string, number> {
    const out = new Map<string, number>();
    const key = (t: FlatTok) => tokKey(t.id());
    v.walk((n) => {
      if (!n.parent) {
        return;
      }
      const at = v.indexOf(n);
      if (n.isText()) {
        if (n.marker) {
          out.set(key(n.marker), at);
        }
        let u = at;
        for (const r of n.runs) {
          for (let k = 0; k < r.count; k++) {
            const c = r.tokAt(k);
            u += (c.token as string).length;
            out.set(key(c), u);
          }
        }
        return;
      }
      for (const m of n.marker ? [n.marker, ...n.group] : []) {
        out.set(key(m), at + 1);
      }
    });
    return out;
  }

  private indexOfPos(after: Map<string, number>, pos: CRDTTreePosStruct) {
    const id = RGATreeSplitNodeID.of(
      TimeTicket.fromStruct(pos.leftSiblingID.createdAt),
      pos.leftSiblingID.offset,
    );
    let node: RGATreeSplitNode<FlatTokens> | undefined =
      this.tree!.getRGA().findNode(id);
    let off = id.getOffset();
    while (node) {
      const base = node.getID();
      const value = node.getValue();
      if (value) {
        const end = base.getOffset() + value.tokens.length - 1;
        for (let o = Math.min(off, end); o >= base.getOffset(); o--) {
          const found = after.get(
            tokKey(RGATreeSplitNodeID.of(base.getCreatedAt(), o)),
          );
          if (found !== undefined) {
            return found;
          }
        }
      }
      node = node.getPrev();
      off = Infinity;
    }
    return 0;
  }

  /**
   * `pathRange` converts a path range to indexes.
   */
  private pathRange(
    fromPath: Array<number>,
    toPath: Array<number>,
  ): [number, number] {
    if (fromPath.length !== toPath.length) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'path length should be equal',
      );
    }
    if (!fromPath.length) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'path should not be empty',
      );
    }
    if (comparePath(fromPath, toPath) > 0) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'from should be less than or equal to to',
      );
    }
    const v = this.view();
    return [v.pathToIndex(fromPath), v.pathToIndex(toPath)];
  }

  private editInternal(
    fromIdx: number,
    toIdx: number,
    contents: Array<TreeNode | undefined>,
    splitLevel: number,
    splitAttrs?: Record<string, unknown>,
  ): boolean {
    const [context, tree] = this.ready();
    if (fromIdx > toIdx) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'from should be less than or equal to to',
      );
    }
    if (splitLevel < 0) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'split level should not be negative',
      );
    }
    let attrs: Record<string, string> | undefined;
    if (splitAttrs) {
      if (splitLevel === 0) {
        throw new YorkieError(
          Code.ErrInvalidArgument,
          'split attributes need a split level above zero',
        );
      }
      if (contents.some((c) => c)) {
        throw new YorkieError(
          Code.ErrInvalidArgument,
          'split attributes cannot be given with content',
        );
      }
      attrs = {};
      for (const k of Object.keys(splitAttrs)) {
        attrs[k] = attrValue(splitAttrs[k]);
      }
    }
    if (contents.length && contents[0]) {
      validateNodes(contents);
    }
    let v = tree.view();
    let gf = v.gapAt(fromIdx);
    const refresh = () => {
      v = tree.view();
      gf = v.gapAt(fromIdx);
    };
    // An edit that puts markers in virtual nodes makes them real first, in
    // the same change; typing in a virtual text node does not.
    if (
      needsMarkers(contents, splitLevel) &&
      (!gf.text || needsMarkersIn(contents, splitLevel))
    ) {
      if (this.materialize(v, gapParent(gf))) {
        refresh();
      }
    }
    // A split copies the markers of the ancestors it splits at their levels
    // in the tree. A virtual one among them is made real first: its level
    // may be deepened by a concurrent change that makes it real, and the
    // copy must then be read with the same deepening, which only a marker
    // of the same node (one identity) gives it.
    for (let k = 0; splitLevel > 0 && k < maxSplitMaterialize; k++) {
      const virtual = splitVirtual(gf, splitLevel);
      if (!virtual || !this.materialize(v, virtual)) {
        break;
      }
      refresh();
    }
    const gt = toIdx > fromIdx ? v.gapAtEnd(toIdx) : gf;
    const anchor = v.anchor(gf);
    const fromPos = v.posAfter(anchor);
    const toPos = v.posAfter(v.anchor(gt));
    const ticket = context.issueTimeTicket();
    const schema = tree.getSchema();
    const tokens: Array<FlatToken> = [];
    if (splitLevel > 0) {
      tokens.push(...flatSplit(schema, v, gf, splitLevel, attrs, ticket));
    }
    if (contents.length) {
      const copied = copyNodes(contents);
      const cols = this.keyContents(v, gf, copied, ticket);
      tokens.push(...flatContent(schema, v, gf, copied, ticket, cols));
    }
    this.deepen(tokens, v.deepening(anchor));
    this.trimSplitOf(tokens);
    this.rawEdit(
      fromPos,
      toPos,
      new FlatTokens(tokens, flatScope(schema, gf)),
      ticket,
    );
    return true;
  }

  /**
   * `materialize` makes n and its virtual ancestors real. Each marker goes
   * in at the level the view gives its node, right before the node's first
   * token (an empty node: right after the token before it), and the markers
   * that go to one place go in one run. Each carries the anchor of its own
   * node, so markers two replicas write for the same virtual node
   * concurrently are one node, whether it was made real alone or with
   * virtual ancestors.
   *
   * A real marker inside the node can be at the node's level or above it,
   * and would close the new marker. Instead of rewriting such markers, the
   * new marker deepens what the node holds by one (`FlatMarker.deepenEnd`),
   * outermost first and only where a real marker inside is not below the
   * node's level after the deepening outside it.
   */
  private materialize(v: FlatView, node: FlatNode | undefined): boolean {
    const [context, tree] = this.ready();
    const chain: Array<FlatNode> = [];
    let n = node;
    for (; n && n.virtual(); n = n.parent) {
      chain.push(n);
    }
    if (!chain.length) {
      return false;
    }
    const real = chain[chain.length - 1].parent;
    type Run = { before?: FlatTok; markers: Array<FlatMarker> };
    const runs: Array<Run> = [];
    let deepened = 0;
    for (let i = chain.length - 1; i >= 0; i--) {
      const c = chain[i];
      const m = new FlatMarker(c.type, c.level);
      const before = v.tokBefore(c);
      const first = v.firstTok(c);
      if (first) {
        m.materialized = new FlatAnchor(first.id(), false);
      } else if (before) {
        m.materialized = new FlatAnchor(before.id(), true);
      } else {
        m.materialized = new FlatAnchor(undefined, false);
      }
      const low = innerLevel(v, c);
      if (low !== undefined && low + deepened <= c.level && c.last) {
        m.deepenEnd = c.lastTok()!.id();
        deepened++;
      }
      m.colKey = c.col;
      if (!runs.length || !sameTok(runs[runs.length - 1].before, before)) {
        runs.push({ before, markers: [] });
      }
      runs[runs.length - 1].markers.push(m);
    }
    let scope: RGATreeSplitNodeID | undefined;
    const s = tree.getSchema();
    if (s) {
      for (let p = real; p; p = p.parent) {
        if (p.marker && s.scoped.has(p.type)) {
          scope = p.marker.id();
          break;
        }
      }
    }
    for (const r of runs) {
      // Each marker stores its level less the deepening where it goes in,
      // leaving out the markers of its own anchor (see
      // `CRDTFlatTree.deepening`): those before it in the run, and any
      // already there.
      const tokens: Array<FlatToken> = [];
      r.markers.forEach((m, k) => {
        let d = tree.deepening(r.before?.id(), m);
        for (const prev of r.markers.slice(0, k)) {
          if (
            prev.deepenEnd &&
            prev.materialized!.key() !== m.materialized!.key()
          ) {
            d++;
          }
        }
        m.deepen(d);
        tokens.push(m);
      });
      const at = v.posAfter(r.before);
      // An undo of the change keeps these markers (see setLasting).
      this.rawEdit(
        at,
        at,
        new FlatTokens(tokens, scope),
        context.issueTimeTicket(),
      ).setLasting();
    }
    return true;
  }

  /**
   * `deepen` stores the levels of the markers of a run less d, the
   * deepening where the run goes in: the markers are made with their levels
   * in the tree.
   */
  private deepen(tokens: Array<FlatToken>, d: number): void {
    if (!d) {
      return;
    }
    for (const tok of tokens) {
      if (tok instanceof FlatMarker) {
        tok.deepen(d);
      }
    }
  }

  /**
   * `trimSplitOf` drops the element a split copy names where the copy
   * answers for it: its stored level is the element's (see
   * `CRDTFlatTree.elementOf`).
   */
  private trimSplitOf(tokens: Array<FlatToken>): void {
    const tree = this.tree!;
    for (const tok of tokens) {
      if (!(tok instanceof FlatMarker) || !tok.splitOf) {
        continue;
      }
      const e = tree.findMarker(tok.splitOf);
      if (e && e.getLevel() === tok.getLevel()) {
        tok.splitOf = undefined;
      }
    }
  }

  /**
   * `keyContents` gives column keys to the tables, rows and cells inserted.
   */
  private keyContents(
    v: FlatView,
    g: FlatGap,
    contents: Array<TreeNode | undefined>,
    ticket: TimeTicket,
  ): Map<TreeNode, string> {
    const grid = this.tree!.getSchema()?.grid;
    if (!grid || g.text) {
      return assignCols(grid, contents, ticket);
    }
    const parent = g.parent;
    const kids = v.childrenOf(parent);
    let ref: Array<string> | undefined;
    // The gap is in a table: one of the table type, or, when the grid names
    // none, a node holding rows or getting them.
    let inTable = gridIsTable(grid, parent);
    if (!inTable && !grid.table) {
      inTable = contents.some((c) => !!c && c.type === grid.row);
    }
    if (inTable) {
      // a new row takes the keys of the row next to it
      let near: FlatNode | undefined;
      if (g.child > 0) {
        near = kids[g.child - 1];
      } else if (g.child < kids.length) {
        near = kids[g.child];
      }
      if (near) {
        ref = near.children.map((c) => c.col);
      }
    }
    let cellKey: (() => string) | undefined;
    const table = parent.parent;
    if (
      parent.type === grid.row &&
      table &&
      gridIsTable(grid, table) &&
      table.marker
    ) {
      const group = `${table.marker.id().toIDString()}#${g.child}`;
      const context = this.context!;
      cellKey = () => {
        let groups = columnGroups.get(context);
        if (!groups) {
          groups = new Map();
          columnGroups.set(context, groups);
        }
        let k = groups.get(group);
        if (k === undefined) {
          k = `${flatTicketKey(ticket)}.c`;
          groups.set(group, k);
        }
        return k;
      };
    }
    return assignCols(grid, contents, ticket, ref, cellKey);
  }

  private styleInternal(
    fromIdx: number,
    toIdx: number,
    writes: Array<FlatAttrWrite>,
  ): void {
    const [context, tree] = this.ready();
    if (fromIdx > toIdx) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'from should be less than or equal to to',
      );
    }
    let v = tree.view();
    // a virtual node styled is made real first
    for (let i = 0; i < 64; i++) {
      const virtual = flatStyleTargets(v, fromIdx, toIdx).find(
        (n) => !n.marker,
      );
      if (!virtual || !this.materialize(v, virtual)) {
        break;
      }
      v = tree.view();
    }
    for (const n of flatStyleTargets(v, fromIdx, toIdx)) {
      if (!n.marker) {
        continue;
      }
      const ticket = context.issueTimeTicket();
      const id = n.marker.id();
      // A range write: split copies of the marker up to the node's last
      // token in this view get it too, and so do ones a change that did not
      // know the write puts there.
      const lastTok = n.lastTok();
      const last = lastTok && lastTok !== n.marker ? lastTok.id() : undefined;
      const [, pairs, grew] = tree.setAttrs(id, writes, ticket, last);
      for (const pair of pairs) {
        context.registerGCPair(pair);
      }
      // booked now, as Tree.style does: the clone and the root must agree
      context.acc(grew.live);
      context.accGC(grew.gc);
      context.push(
        FlatTreeStyleOperation.create(
          tree.getCreatedAt(),
          id,
          writes,
          last,
          ticket,
        ),
      );
    }
  }

  /**
   * `rawEdit` replaces the tokens between two RGA positions.
   */
  private rawEdit(
    from: RGATreeSplitPos,
    to: RGATreeSplitPos,
    content: FlatTokens,
    ticket: TimeTicket,
  ): FlatTreeEditOperation {
    const [context, tree] = this.ready();
    const [pairs, diff] = tree.edit(
      [from, to],
      content.deepcopy(),
      ticket,
      undefined,
    );
    for (const pair of pairs) {
      context.registerGCPair(pair);
    }
    context.acc(diff);
    const op = FlatTreeEditOperation.create(
      tree.getCreatedAt(),
      from,
      to,
      content,
      ticket,
    );
    context.push(op);
    return op;
  }
}
