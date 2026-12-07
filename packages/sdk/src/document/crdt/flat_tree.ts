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
 * `CRDTFlatTree` is the CRDT element of the token-line Tree (Tree v3): the
 * document kept as one RGATreeSplit of tokens, characters and open markers
 * (type, level, LWW attributes). The Yorkie Tree is a view of the live tokens
 * (see `flat_view.ts`). The element stores and replays token insertion and
 * deletion, marker attribute writes (plain and range writes),
 * identity-preserving undo and redo with the removal ledger, GC and
 * snapshots. It mirrors yorkie's pkg/document/crdt/flat_tree.go and
 * flat_token.go.
 */

import {
  TimeTicket,
  TimeTicketSize,
} from '@yorkie-js/sdk/src/document/time/ticket';
import { VersionVector } from '@yorkie-js/sdk/src/document/time/version_vector';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';
import { CRDTElement } from '@yorkie-js/sdk/src/document/crdt/element';
import {
  RGATreeSplit,
  RGATreeSplitNode,
  RGATreeSplitNodeID,
  RGATreeSplitPos,
  RGATreeSplitPosRange,
  RestoreSpan,
} from '@yorkie-js/sdk/src/document/crdt/rga_tree_split';
import {
  GCChild,
  GCPair,
  PurgeResult,
} from '@yorkie-js/sdk/src/document/crdt/gc';
import {
  addDataSizes,
  DataSize,
  subDataSize,
} from '@yorkie-js/sdk/src/util/resource';
import type * as Devtools from '@yorkie-js/sdk/src/devtools/types';
import {
  FlatSchema,
  FlatTreeRule,
  copyFlatTreeRules,
  flatRulesDataSize,
  newFlatSchema,
} from '@yorkie-js/sdk/src/document/crdt/flat_rules';
import { FlatDeepening } from '@yorkie-js/sdk/src/document/crdt/flat_deepen';
import { FlatView } from '@yorkie-js/sdk/src/document/crdt/flat_view';

/**
 * `FlatAnchor` is where a virtual node started when an edit made it real:
 * its first token, or for an empty node the token before it (`after`). No
 * id is the start of the document.
 */
export class FlatAnchor {
  constructor(
    public id?: RGATreeSplitNodeID,
    public after = false,
  ) {}

  /**
   * `key` returns a string that identifies the anchor.
   */
  public key(): string {
    if (!this.id) {
      return '';
    }
    return this.after ? this.id.toIDString() + '+' : this.id.toIDString();
  }
}

/**
 * `FlatAttr` is one LWW attribute register of a marker. `removed` means the
 * value is null; the register is kept so an older write cannot bring it
 * back.
 */
export type FlatAttr = {
  key: string;
  value: string;
  removed: boolean;
  updatedAt: TimeTicket;
};

/**
 * `FlatAttrWrite` is one attribute write of a style.
 */
export type FlatAttrWrite = {
  key: string;
  value: string;
  removed: boolean;
};

/**
 * `FlatMarkerPrev` is what a style write changed on one marker: the values
 * the writes that applied replaced, which an undo writes back on that
 * marker.
 */
export type FlatMarkerPrev = {
  markerID: RGATreeSplitNodeID;
  writes: Array<FlatAttrWrite>;
};

/**
 * `FlatStyleUndo` is what the undo of a range style needs beyond its
 * writes: the style's ticket and, per marker it changed, the values it
 * replaced. It is kept on the reverse by the replica that made the style and
 * never encoded; the undo is sent as the writes `CRDTFlatTree.undoTargets`
 * returns.
 */
export type FlatStyleUndo = {
  ticket: TimeTicket;
  prevs: Array<FlatMarkerPrev>;
};

/**
 * `FlatUndoWrite` is one write of the undo of a range style: `writes` on the
 * marker of `markerID`, as a range up to `last` (undefined: on the marker
 * alone).
 */
export type FlatUndoWrite = {
  markerID: RGATreeSplitNodeID;
  writes: Array<FlatAttrWrite>;
  last?: RGATreeSplitNodeID;
};

/**
 * `prevOf` returns the value a write replaced, old being the register
 * before it (undefined: none).
 */
function prevOf(key: string, old?: FlatAttr): FlatAttrWrite {
  return old
    ? { key, value: old.value, removed: old.removed }
    : { key, value: '', removed: true };
}

/**
 * `FlatPendingRange` is a range style write that starts at a marker and is
 * kept there until every replica knows it (`ticket`): the split copies of
 * the marker up to `last` get its writes, including ones a concurrent change
 * inserts there later. No `last` reaches the end of the document.
 */
export type FlatPendingRange = {
  ticket: TimeTicket;
  last?: RGATreeSplitNodeID;
  writes: Array<FlatAttrWrite>;
};

/**
 * `utf16Len` is the length of a string in UTF-16 code units.
 */
function utf16Len(s: string): number {
  return s.length;
}

/**
 * `pendingDataSize` returns the data size of a pending range.
 */
function pendingDataSize(r: FlatPendingRange): DataSize {
  const size = { data: 0, meta: TimeTicketSize };
  if (r.last) {
    size.meta += TimeTicketSize;
    size.data += 4;
  }
  for (const w of r.writes) {
    size.data += (utf16Len(w.key) + utf16Len(w.value)) * 2;
  }
  return size;
}

/**
 * `FlatMarker` is the open marker of an element. Attributes keep the order
 * they were first written in.
 */
export class FlatMarker {
  public type: string;
  private level: number;
  public attrs: Array<FlatAttr>;

  /** a table cell's column identity ('' when none) */
  public colKey = '';

  /**
   * set on a marker an edit made for a node the view showed as virtual.
   * Markers with the same type, level, anchor and column are one node, so
   * concurrent edits that make the same virtual node real make it once.
   */
  public materialized?: FlatAnchor;

  /**
   * only on a materialized marker: every token after the marker up to and
   * including `deepenEnd` is one level deeper, live or removed (see
   * flat_deepen.ts).
   */
  public deepenEnd?: RGATreeSplitNodeID;

  /**
   * on a marker a split copied: the first marker of the element the copy is
   * a piece of, where the copy's own stored level and type do not tell (see
   * `CRDTFlatTree.elementOf`).
   */
  public splitOf?: RGATreeSplitNodeID;

  /**
   * the range style writes starting at this marker that not every replica
   * knows yet, in ticket order
   */
  public pending: Array<FlatPendingRange> = [];

  constructor(type: string, level: number, attrs?: Array<FlatAttr>) {
    this.type = type;
    this.level = level;
    this.attrs = attrs ?? [];
  }

  /**
   * `getLevel` returns the stored level of the marker: its level in the
   * tree less the deepening it lies in.
   */
  public getLevel(): number {
    return this.level;
  }

  /**
   * `deepen` stores the level of a marker not yet inserted less d, the
   * deepening where it goes in.
   */
  public deepen(d: number): void {
    this.level -= d;
  }

  /**
   * `identity` returns what makes markers made for the same virtual node one
   * node, given the marker's level in the tree (undefined: the marker was
   * not made for a virtual node). A cell's column is part of it: the empty
   * virtual cells a row is padded with are anchored after the same token.
   */
  public identity(level: number): string | undefined {
    if (!this.materialized) {
      return;
    }
    return `${this.type}|${level}|${this.materialized.key()}|${this.colKey}`;
  }

  /**
   * `set` writes one attribute with last-writer-wins. It returns the
   * register before the write (undefined: none) and whether the write
   * applied.
   */
  public set(
    key: string,
    value: string,
    removed: boolean,
    ticket: TimeTicket,
  ): [FlatAttr | undefined, boolean] {
    const at = this.attrs.findIndex((a) => a.key === key);
    const prev = at >= 0 ? this.attrs[at] : undefined;
    if (prev && !ticket.after(prev.updatedAt)) {
      return [prev, false];
    }
    const attr: FlatAttr = { key, value, removed, updatedAt: ticket };
    if (at < 0) {
      this.attrs.push(attr);
    } else {
      this.attrs[at] = attr;
    }
    return [prev, true];
  }

  /**
   * `addPending` keeps a pending range write, in ticket order.
   */
  public addPending(r: FlatPendingRange): void {
    let at = this.pending.length;
    for (let i = 0; i < this.pending.length; i++) {
      const c = this.pending[i].ticket.compare(r.ticket);
      if (c === 0) {
        return;
      }
      if (c > 0) {
        at = i;
        break;
      }
    }
    this.pending.splice(at, 0, r);
  }

  /**
   * `removePending` drops the pending range write of the given ticket.
   */
  public removePending(ticket: TimeTicket): void {
    const i = this.pending.findIndex((p) => p.ticket.compare(ticket) === 0);
    if (i >= 0) {
      this.pending.splice(i, 1);
    }
  }

  /**
   * `toObject` returns the attributes that hold a value.
   */
  public toObject(): Record<string, string> {
    const obj: Record<string, string> = {};
    for (const a of this.attrs) {
      if (!a.removed) {
        obj[a.key] = a.value;
      }
    }
    return obj;
  }

  /**
   * `deepcopy` copies this marker. Pending ranges are immutable and shared.
   */
  public deepcopy(): FlatMarker {
    const m = new FlatMarker(
      this.type,
      this.level,
      this.attrs.map((a) => ({ ...a })),
    );
    m.colKey = this.colKey;
    if (this.materialized) {
      m.materialized = new FlatAnchor(
        this.materialized.id,
        this.materialized.after,
      );
    }
    m.deepenEnd = this.deepenEnd;
    m.splitOf = this.splitOf;
    if (this.pending.length) {
      m.pending = this.pending.slice();
    }
    return m;
  }

  /**
   * `getDataSize` returns the data size of the marker.
   */
  public getDataSize(): DataSize {
    const size = { data: utf16Len(this.type) * 2 + 4, meta: 0 };
    for (const a of this.attrs) {
      size.data += (utf16Len(a.key) + utf16Len(a.value)) * 2;
      size.meta += TimeTicketSize;
    }
    size.data += utf16Len(this.colKey) * 2;
    if (this.materialized?.id) {
      size.meta += TimeTicketSize;
      size.data += 4;
    }
    for (const id of [this.deepenEnd, this.splitOf]) {
      if (id) {
        size.meta += TimeTicketSize;
        size.data += 4;
      }
    }
    for (const r of this.pending) {
      addDataSizes(size, pendingDataSize(r));
    }
    return size;
  }

  /**
   * `toString` shows the marker as <type:level>.
   */
  public toString(): string {
    return `<${this.type}:${this.level}>`;
  }
}

/**
 * `FlatGhostToken` stands in for a character a ghost purge dropped.
 * Characters never change, so a restore refills it from its span.
 */
export class FlatGhostToken {
  public readonly ghost = true;
}

/**
 * `FlatGhost` is the one ghost character token.
 */
export const FlatGhost = new FlatGhostToken();

/**
 * `FlatToken` is a character (a string of one code point), a marker, or a
 * ghost character.
 */
export type FlatToken = string | FlatMarker | FlatGhostToken;

/**
 * `isFlatChar` tells whether the token is a character (not a ghost).
 */
export function isFlatChar(t: FlatToken): t is string {
  return typeof t === 'string';
}

/**
 * `copyTokens` copies the tokens, markers deeply.
 */
function copyTokens(tokens: Array<FlatToken>): Array<FlatToken> {
  return tokens.map((t) => (t instanceof FlatMarker ? t.deepcopy() : t));
}

/**
 * `sameScope` tells whether two scopes are the same.
 */
function sameScope(a?: RGATreeSplitNodeID, b?: RGATreeSplitNodeID): boolean {
  if (!a || !b) {
    return !a && !b;
  }
  return a.equals(b);
}

/**
 * `FlatTokens` is the value of an `RGATreeSplitNode` of a FlatTree: a run of
 * tokens of one insertion. `scope` is the scoped marker the run was inserted
 * in (none: none); the run lives only while that marker does. `ghost` tells
 * that a ghost purge stripped the run (see `toGhost`): a ghost is not
 * garbage, GC leaves it alone and it counts in live.
 */
export class FlatTokens {
  public tokens: Array<FlatToken>;
  public scope?: RGATreeSplitNodeID;
  public ghost: boolean;

  constructor(
    tokens: Array<FlatToken>,
    scope?: RGATreeSplitNodeID,
    ghost = false,
  ) {
    this.tokens = tokens;
    this.scope = scope;
    this.ghost = ghost;
  }

  /**
   * `length` returns the number of tokens.
   */
  public get length(): number {
    return this.tokens.length;
  }

  /**
   * `substring` returns the tokens in [indexStart, indexEnd) as new tokens.
   */
  public substring(indexStart: number, indexEnd?: number): FlatTokens {
    return new FlatTokens(
      copyTokens(this.tokens.slice(indexStart, indexEnd)),
      this.scope,
      this.ghost,
    );
  }

  /**
   * `splitOff` keeps [0, offset) in place and returns [offset, length). The
   * markers move to the right part as they are, not copied: each token is in
   * one part only.
   */
  public splitOff(offset: number): FlatTokens {
    const right = new FlatTokens(
      this.tokens.slice(offset),
      this.scope,
      this.ghost,
    );
    this.tokens.length = Math.max(0, offset);
    return right;
  }

  /**
   * `isSizeAdditive` tells that the data size of a run is the sum of its
   * tokens' (see `RGATreeSplitValue.isSizeAdditive`).
   */
  public isSizeAdditive(): boolean {
    return true;
  }

  /**
   * `truncate` drops the tokens from offset on.
   */
  public truncate(offset: number): void {
    this.tokens.length = Math.max(0, offset);
  }

  /**
   * `deepcopy` copies this run.
   */
  public deepcopy(): FlatTokens {
    return this.substring(0);
  }

  /**
   * `toGhost` drops the characters (GC). Markers stay: their attributes are
   * LWW registers a concurrent write may still change.
   */
  public toGhost(): void {
    this.tokens = this.tokens.map((t) =>
      t instanceof FlatMarker ? t : FlatGhost,
    );
    this.ghost = true;
  }

  /**
   * `isGhost` tells whether a ghost purge stripped this run.
   */
  public isGhost(): boolean {
    return this.ghost;
  }

  /**
   * `canAbsorb` tells whether ghost `next` can join this ghost: both are
   * ghosts in the same scope.
   */
  public canAbsorb(next: unknown): boolean {
    const other = next as FlatTokens;
    return this.ghost && other.ghost && sameScope(this.scope, other.scope);
  }

  /**
   * `absorb` appends the tokens of ghost `next`.
   */
  public absorb(next: unknown): void {
    this.tokens.push(...(next as FlatTokens).tokens);
  }

  /**
   * `fits` tells whether a restore span value starting `offset` tokens
   * before this run has a token of the same kind at every token of the run
   * it covers: a character, never a ghost, for a character or a ghost
   * character, and a marker for a marker. A token keeps its kind for good, a
   * ghost included (see `toGhost`), so every replica answers the same
   * whatever its GC has done; one that fits gives `refill` a character for
   * every ghost.
   */
  public fits(from: unknown, offset: number): boolean {
    const source = (from as FlatTokens).tokens;
    for (let i = 0; i < this.tokens.length; i++) {
      if (offset + i < 0 || offset + i >= source.length) {
        continue;
      }
      const s = source[offset + i];
      if (
        s === FlatGhost ||
        s instanceof FlatMarker !== this.tokens[i] instanceof FlatMarker
      ) {
        return false;
      }
    }
    return true;
  }

  /**
   * `refill` puts back the characters of a ghost from a restore span value,
   * `offset` being where this run starts in it. The run stops being a ghost
   * only when no ghost character is left, so a value that misses one throws,
   * and the run is left as it was.
   */
  public refill(from: unknown, offset: number): void {
    const source = (from as FlatTokens).tokens;
    for (let i = 0; i < this.tokens.length; i++) {
      if (
        this.tokens[i] === FlatGhost &&
        typeof source[offset + i] !== 'string'
      ) {
        throw new YorkieError(
          Code.ErrInvalidArgument,
          `refill a ghost: the span has no character at ${offset + i}`,
        );
      }
    }
    for (let i = 0; i < this.tokens.length; i++) {
      if (this.tokens[i] === FlatGhost) {
        this.tokens[i] = source[offset + i];
      }
    }
    this.ghost = false;
  }

  /**
   * `getDataSize` returns the data size of the run.
   */
  public getDataSize(): DataSize {
    const size = { data: 0, meta: 0 };
    for (const t of this.tokens) {
      if (t instanceof FlatMarker) {
        addDataSizes(size, t.getDataSize());
      } else if (typeof t === 'string') {
        // A ghost keeps no character, only a count of them.
        size.data += 2;
      }
    }
    return size;
  }

  /**
   * `toString` shows markers as <type:level> between the characters.
   */
  public toString(): string {
    return this.tokens
      .map((t) =>
        t instanceof FlatMarker ? t.toString() : t === FlatGhost ? '' : t,
      )
      .join('');
  }
}

/**
 * `FlatRestoreSpan` is a token run of one insertion [start, end) for
 * identity-preserving undo and redo.
 */
export type FlatRestoreSpan = RestoreSpan<FlatTokens>;

/**
 * `FlatStyleRegion` is a range style write in GC: the pending range kept on
 * the marker it starts at. Every piece of that marker's element between it
 * and `last` in the token order gets the write too (LWW, at the write's
 * ticket; see `applyRegion`), so a node someone split off concurrently keeps
 * the style written on what it was split from.
 *
 * A marker that arrives later gets it if it is concurrent with the write
 * (its change does not know the write). So the write stays pending until
 * every replica knows it: it is a GC child whose removal time is its ticket.
 */
export class FlatStyleRegion implements GCChild {
  constructor(
    public readonly markerID: RGATreeSplitNodeID,
    public readonly type: string,
    public readonly last: RGATreeSplitNodeID | undefined,
    public readonly writes: Array<FlatAttrWrite>,
    public readonly ticket: TimeTicket,
  ) {}

  /**
   * `toIDString` returns a string that identifies this write.
   */
  public toIDString(): string {
    return `${this.markerID.toIDString()}#${this.ticket.toIDString()}`;
  }

  /**
   * `getRemovedAt` returns when this write may be dropped: once it is known
   * everywhere, no marker concurrent with it can arrive.
   */
  public getRemovedAt(): TimeTicket {
    return this.ticket;
  }

  /**
   * `getDataSize` returns nothing: the pending range is part of the marker,
   * whose size the purge reports.
   */
  public getDataSize(): DataSize {
    return { data: 0, meta: 0 };
  }
}

/**
 * `FlatTextHint` is what a characters-only edit did: the n characters it
 * put (the node `inserted`) and the tokens it removed. See
 * `FlatView.patchText`.
 */
export type FlatTextHint = {
  n: number;
  inserted?: RGATreeSplitNode<FlatTokens>;
  /** the node right after the edit (a deletion only: find where it was) */
  caret?: RGATreeSplitNode<FlatTokens>;
  /** ids of the removed tokens, as their id strings */
  removed: Array<string>;
  dirtyLen: number;
};

/**
 * `emptySizeDelta` returns a size change of nothing, in live and in gc.
 */
function emptySizeDelta(): { live: DataSize; gc: DataSize } {
  return { live: { data: 0, meta: 0 }, gc: { data: 0, meta: 0 } };
}

/**
 * `FlatVisit` is called for every token of a walk with the deepening it is
 * in (`depth`) and the deepening of a token inserted right after it
 * (`after`); returning false stops the walk.
 */
export type FlatVisit = (
  node: RGATreeSplitNode<FlatTokens>,
  offset: number,
  token: FlatToken,
  depth: number,
  after: number,
) => boolean;

/**
 * `CRDTFlatTree` is the CRDT element of the token-line Tree.
 */
export class CRDTFlatTree extends CRDTElement {
  private rga: RGATreeSplit<FlatTokens>;
  /** the type of the root element of the view */
  private rootType: string;
  /**
   * the view schema as it was given (undefined: none), and what
   * `newFlatSchema` derives of it, the view is corrected with
   */
  private rules?: Array<FlatTreeRule>;
  private schema?: FlatSchema;
  /** the range style writes still pending, by ticket */
  private pending?: Map<string, FlatStyleRegion>;
  /**
   * whether a deepening marker is in the line, once `deepensKnown`. It
   * never goes back to false: removed markers stay and keep deepening.
   */
  private deepens = false;
  private deepensKnown = false;

  /** counts the changes to the tokens (the view cache) */
  public version = 0;

  /**
   * the token ids changes touched since the view last read them, for its
   * block index; `flatDirtyAll` asks for a whole rebuild
   */
  public flatDirty: Array<RGATreeSplitNodeID> = [];
  public flatDirtyAll = false;
  /**
   * one entry per change that wrote `flatDirty`: what a characters-only edit
   * did (for the view's fast path), null for any other change
   */
  // eslint-disable-next-line @typescript-eslint/no-restricted-types
  public flatHints: Array<FlatTextHint | null> = [];

  constructor(
    rga: RGATreeSplit<FlatTokens>,
    createdAt: TimeTicket,
    rootType = 'root',
  ) {
    super(createdAt);
    this.rga = rga;
    // GC keeps a removed run as a ghost, so an undo after GC revives it in
    // place.
    this.rga.setGhostPurge(true);
    this.rootType = rootType;
  }

  /**
   * `create` creates a tree holding the given tokens as one insertion of
   * `createdAt` (the tree's creation).
   */
  public static create(
    createdAt: TimeTicket,
    tokens: Array<FlatToken> = [],
    rootType = 'root',
  ): CRDTFlatTree {
    const rga = RGATreeSplit.create<FlatTokens>();
    if (tokens.length) {
      rga.insertAfter(
        rga.getHead(),
        RGATreeSplitNode.create(
          RGATreeSplitNodeID.of(createdAt, 0),
          new FlatTokens(tokens),
        ),
      );
    }
    return new CRDTFlatTree(rga, createdAt, rootType);
  }

  /**
   * `setRules` sets the view schema of the tree. The rules must make a
   * schema (see `newFlatSchema`), or it throws and leaves the schema as it
   * was; none clears it.
   */
  public setRules(rules: Array<FlatTreeRule> | undefined): void {
    const schema = newFlatSchema(rules);
    this.version++;
    this.flatDirtyAll = true;
    if (!rules || !rules.length) {
      this.rules = undefined;
      this.schema = undefined;
      return;
    }
    this.rules = copyFlatTreeRules(rules);
    this.schema = schema;
  }

  /**
   * `getRules` returns the rules of the view schema (undefined: none). The
   * caller must not change them.
   */
  public getRules(): Array<FlatTreeRule> | undefined {
    return this.rules;
  }

  /**
   * `getSchema` returns the view schema derived from the rules (undefined:
   * none).
   */
  public getSchema(): FlatSchema | undefined {
    return this.schema;
  }

  /**
   * `getRootType` is the type of the root element, as the tree was made
   * with.
   */
  public getRootType(): string {
    return this.rootType || 'root';
  }

  /**
   * `getRGA` returns the RGA the tokens live in.
   */
  public getRGA(): RGATreeSplit<FlatTokens> {
    return this.rga;
  }

  /**
   * `view` returns the Yorkie Tree view of the tree.
   */
  public view(): FlatView {
    return FlatView.of(this);
  }

  /**
   * `markSpansDirty` records the spans an undo or redo brought back or
   * removed again.
   */
  private markSpansDirty(spans: Array<FlatRestoreSpan>): void {
    this.flatHints.push(null);
    for (const sp of spans) {
      this.flatDirty.push(
        RGATreeSplitNodeID.of(sp.createdAt, sp.start),
        RGATreeSplitNodeID.of(sp.createdAt, Math.max(sp.start, sp.end - 1)),
      );
      this.markDeepeningDirty(sp.value);
    }
  }

  /**
   * `markDeepeningDirty` records the extent of every deepening marker of the
   * run: inserting one deepens every token up to its end.
   */
  private markDeepeningDirty(value?: FlatTokens): void {
    for (const t of value?.tokens ?? []) {
      if (t instanceof FlatMarker && t.deepenEnd) {
        this.flatDirty.push(t.deepenEnd);
      }
    }
  }

  /**
   * `takeFlatDirty` hands over what changed and starts over.
   */
  public takeFlatDirty(): Array<RGATreeSplitNodeID> | 'all' {
    const out = this.flatDirtyAll ? 'all' : this.flatDirty;
    this.flatDirty = [];
    this.flatDirtyAll = false;
    this.flatHints = [];
    return out;
  }

  /**
   * `findMarker` returns the marker of the given absolute id, live or not.
   */
  public findMarker(id: RGATreeSplitNodeID): FlatMarker | undefined {
    const node = this.rga.findNode(id);
    if (!node || !node.getValue()) {
      return;
    }
    const idx = id.getOffset() - node.getID().getOffset();
    if (!node.getID().getCreatedAt().equals(id.getCreatedAt())) {
      return;
    }
    const token = node.getValue().tokens[idx];
    return token instanceof FlatMarker ? token : undefined;
  }

  /**
   * `edit` deletes the range and inserts the tokens (if any) at its start.
   * The removed spans carry their own copy of the removed tokens: a ghost
   * purge strips the removed nodes in place later, and a reverse operation
   * must still hold what they were.
   */
  public edit(
    range: RGATreeSplitPosRange,
    value: FlatTokens | undefined,
    editedAt: TimeTicket,
    versionVector?: VersionVector,
  ): [Array<GCPair>, DataSize, Array<FlatRestoreSpan>] {
    this.version++;
    const content = value && value.length ? value : undefined;
    const [caret, pairs, diff, changes, , removedSpans] = this.rga.edit(
      range,
      editedAt,
      content,
      versionVector,
    );
    this.flatDirty.push(range[0].getAbsoluteID(), range[1].getAbsoluteID());
    if (content) {
      this.flatDirty.push(
        RGATreeSplitNodeID.of(editedAt, 0),
        RGATreeSplitNodeID.of(editedAt, content.length - 1),
      );
      this.markDeepeningDirty(content);
    }
    // a characters-only edit: the view may patch one text node in place
    const onlyChars = (ts?: Array<FlatToken>) =>
      !ts || ts.every((x) => typeof x === 'string');
    this.flatHints.push(
      changes.length === 1 &&
        onlyChars(content?.tokens) &&
        removedSpans.every((sp) => onlyChars(sp.value.tokens))
        ? {
            n: content?.length ?? 0,
            inserted: content
              ? this.rga.findNode(RGATreeSplitNodeID.of(editedAt, 0))
              : undefined,
            caret: this.rga.findNode(caret.getID()),
            removed: removedSpans.flatMap((sp) =>
              Array.from({ length: sp.end - sp.start }, (_, i) =>
                RGATreeSplitNodeID.of(sp.createdAt, sp.start + i).toIDString(),
              ),
            ),
            dirtyLen: this.flatDirty.length,
          }
        : null,
    );
    if (content) {
      this.noteDeepening(content);
      // range writes reach only the markers it put in, which are live
      const grew = emptySizeDelta();
      this.applyPending(grew, editedAt, versionVector);
      addDataSizes(diff, grew.live);
    }
    return [pairs, diff, removedSpans];
  }

  /**
   * `validateRestore` checks that `restore` can revive every span, so an
   * undo that re-removes some runs and revives others can be refused before
   * it changes anything (see `RGATreeSplit.validateRestore`). It returns the
   * refusal, if any.
   */
  public validateRestore(
    spans: Array<FlatRestoreSpan>,
  ): YorkieError | undefined {
    return this.rga.validateRestore(spans);
  }

  /**
   * `restore` revives the spans under their original identities (undo).
   * Spans that cannot be restored are refused before anything changes (it
   * throws); a failure past that check comes back as the result's last
   * element with what was done before it, which the caller accounts before
   * it throws.
   */
  public restore(
    spans: Array<FlatRestoreSpan>,
    executedAt: TimeTicket,
    fallbackAnchor?: RGATreeSplitPos,
  ) {
    // refused before anything changes
    const refused = this.validateRestore(spans);
    if (refused) {
      throw refused;
    }
    return this.restoreValidated(spans, executedAt, fallbackAnchor);
  }

  /**
   * `restoreValidated` is `restore` for spans `validateRestore` has passed,
   * which it does not check again.
   */
  public restoreValidated(
    spans: Array<FlatRestoreSpan>,
    executedAt: TimeTicket,
    fallbackAnchor?: RGATreeSplitPos,
  ) {
    this.version++;
    let result;
    try {
      result = this.rga.restoreValidated(spans, executedAt, fallbackAnchor);
    } catch (err) {
      // `rga.restoreValidated` returns a failure past its check as `broken` rather
      // than throwing; this only keeps the view from going stale should
      // something it does not catch throw all the same.
      this.flatDirtyAll = true;
      throw err;
    }
    if (result[5]) {
      // Some of the spans were restored: the view is rebuilt whole.
      this.flatDirtyAll = true;
    }
    for (const node of result[1]) {
      this.noteDeepening(node.getValue());
    }
    this.markSpansDirty(spans);
    return result;
  }

  /**
   * `retombstone` re-removes the spans under their original identities
   * (redo), and returns the spans the removal was recorded on, which a
   * reverse names.
   */
  public retombstone(
    spans: Array<FlatRestoreSpan>,
    executedAt: TimeTicket,
    versionVector?: VersionVector,
  ) {
    this.version++;
    const result = this.rga.retombstone(spans, executedAt, versionVector);
    this.markSpansDirty(spans);
    return result;
  }

  /**
   * `hasCancelledRemovals` reports whether any piece's removal ledger holds
   * a cancel that `pruneLedgers` may drop later.
   */
  public hasCancelledRemovals(): boolean {
    return this.rga.hasCancelledRemovals();
  }

  /**
   * `pruneLedgers` drops the removals whose cancels the given vector covers
   * from the pieces' ledgers, and returns how many pieces still hold a
   * cancel.
   */
  public pruneLedgers(vector: VersionVector): number {
    return this.rga.pruneLedgers(vector);
  }

  /**
   * `normalizePos` converts the position into a single absolute offset.
   */
  public normalizePos(pos: RGATreeSplitPos): RGATreeSplitPos {
    return this.rga.normalizePos(pos);
  }

  // Deepening (see flat_deepen.ts).

  /**
   * `walkDeepening` visits every token, tombstones included, in order with
   * the deepening it is in. It is the one pass that reads deepening from the
   * start of the line. Until a deepening marker is in the line, every
   * deepening is 0 and the walk only visits.
   */
  public walkDeepening(visit: FlatVisit): void {
    if (this.deepensKnown && !this.deepens) {
      for (const node of this.rga) {
        const value = node.getValue();
        if (!value) {
          continue;
        }
        for (let i = 0; i < value.tokens.length; i++) {
          if (!visit(node, i, value.tokens[i], 0, 0)) {
            return;
          }
        }
      }
      return;
    }
    const d = new FlatDeepening();
    let seen = false;
    for (const node of this.rga) {
      const value = node.getValue();
      if (!value) {
        continue;
      }
      const id = node.getID();
      for (let i = 0; i < value.tokens.length; i++) {
        const tok = value.tokens[i];
        const m = tok instanceof FlatMarker ? tok : undefined;
        const depth = d.depth(m);
        if (m?.deepenEnd) {
          seen = true;
        }
        d.step(m, id.getCreatedAt(), id.getOffset() + i, depth);
        if (!visit(node, i, tok, depth, d.size())) {
          return;
        }
      }
    }
    if (!this.deepensKnown) {
      this.deepensKnown = true;
      this.deepens = seen;
    }
  }

  /**
   * `hasDeepening` tells whether a deepening marker is in the line, live or
   * removed.
   */
  public hasDeepening(): boolean {
    if (!this.deepensKnown) {
      this.walkDeepening(() => true);
    }
    return this.deepens;
  }

  /**
   * `noteDeepening` records that content going into the line holds a
   * deepening marker.
   */
  private noteDeepening(content: FlatTokens): void {
    if (this.deepensKnown && this.deepens) {
      return;
    }
    for (const t of content.tokens) {
      if (t instanceof FlatMarker && t.deepenEnd) {
        this.deepensKnown = true;
        this.deepens = true;
        return;
      }
    }
  }

  /**
   * `deepening` is how much deeper than its stored level a token inserted
   * right after the token of the given id (undefined: before every token)
   * is: the deepening there. A change stores its markers' levels less it.
   * For a materialized marker, pass its own (see `FlatDeepening.depth`).
   */
  public deepening(after?: RGATreeSplitNodeID, m?: FlatMarker): number {
    if (!after || (this.deepensKnown && !this.deepens)) {
      return 0;
    }
    const d = new FlatDeepening();
    for (const node of this.rga) {
      const value = node.getValue();
      if (!value) {
        continue;
      }
      const id = node.getID();
      for (let i = 0; i < value.tokens.length; i++) {
        const tok = value.tokens[i];
        const tm = tok instanceof FlatMarker ? tok : undefined;
        d.step(tm, id.getCreatedAt(), id.getOffset() + i, d.depth(tm));
        if (
          id.getOffset() + i === after.getOffset() &&
          id.getCreatedAt().equals(after.getCreatedAt())
        ) {
          return d.depth(m);
        }
      }
    }
    return 0;
  }

  /**
   * `treeLevels` returns the level in the tree of every marker, by id
   * string.
   */
  public treeLevels(): Map<string, number> {
    const out = new Map<string, number>();
    this.walkDeepening((node, i, tok, depth) => {
      if (tok instanceof FlatMarker) {
        const id = node.getID();
        out.set(
          RGATreeSplitNodeID.of(
            id.getCreatedAt(),
            id.getOffset() + i,
          ).toIDString(),
          tok.getLevel() + depth,
        );
      }
      return true;
    });
    return out;
  }

  // Attribute writes.

  /**
   * `setAttrs` writes attributes on the marker of the given id, each a plain
   * LWW register. A `last` makes the write a range up to last (see
   * `FlatStyleRegion`). It returns, per marker it changed (the marker first,
   * then the pieces the range reached in token order), the previous values
   * of the writes that applied, which an undo writes back marker by marker;
   * the GC pairs of a range write; and how much the markers it wrote grew,
   * in live and in gc.
   */
  public setAttrs(
    markerID: RGATreeSplitNodeID,
    writes: Array<FlatAttrWrite>,
    executedAt: TimeTicket,
    last?: RGATreeSplitNodeID,
  ): [Array<FlatMarkerPrev>, Array<GCPair>, { live: DataSize; gc: DataSize }] {
    const grew = emptySizeDelta();
    const marker = this.findMarker(markerID);
    if (!marker || !writes.length) {
      return [[], [], grew];
    }
    this.version++;
    this.flatDirty.push(markerID);
    if (last) {
      this.flatDirty.push(last);
    }
    this.flatHints.push(null);
    const prevs: Array<FlatMarkerPrev> = [];
    const prev: Array<FlatAttrWrite> = [];
    const pairs: Array<GCPair> = [];
    const region = last
      ? new FlatStyleRegion(markerID, marker.type, last, writes, executedAt)
      : undefined;
    this.resize(grew, this.rga.findNode(markerID), marker, (m) => {
      for (const w of writes) {
        const [old, applied] = m.set(w.key, w.value, w.removed, executedAt);
        if (applied) {
          prev.push(prevOf(w.key, old));
        }
      }
      if (region) {
        m.addPending({ ticket: executedAt, last, writes });
      }
    });
    if (prev.length) {
      prevs.push({ markerID, writes: prev });
    }
    if (region) {
      this.pendingRegions().set(executedAt.toIDString(), region);
      this.applyRegion(grew, region, undefined, prevs);
      pairs.push({
        parent: this,
        child: region,
        gcOnlySize: region.getDataSize(),
      });
    }
    return [prevs, pairs, grew];
  }

  /**
   * `pendingRegions` returns the range writes still pending, read from the
   * markers that keep them the first time (a snapshot, a copy).
   */
  private pendingRegions(): Map<string, FlatStyleRegion> {
    if (this.pending) {
      return this.pending;
    }
    this.pending = new Map();
    for (const node of this.rga) {
      const value = node.getValue();
      if (!value) {
        continue;
      }
      const id = node.getID();
      value.tokens.forEach((t, i) => {
        if (!(t instanceof FlatMarker)) {
          return;
        }
        for (const r of t.pending) {
          this.pending!.set(
            r.ticket.toIDString(),
            new FlatStyleRegion(
              RGATreeSplitNodeID.of(id.getCreatedAt(), id.getOffset() + i),
              t.type,
              r.last,
              r.writes,
              r.ticket,
            ),
          );
        }
      });
    }
    return this.pending;
  }

  /**
   * `applyRegion` writes a range write on the markers of its type between
   * its marker and `last` that `pieceOf` accepts, removed ones included (an
   * undo may bring them back), or only on `target` when it is given. It
   * returns whether it reached `target`. When `prevs` is given, what it
   * changed on each marker is added to it.
   *
   * Which markers get the write depends only on what never changes:
   * positions, types, stored levels and `splitOf`. A level in the tree does
   * not do: it depends on deepening markers that may arrive before or after
   * the write, and replicas must give the write to the same markers whatever
   * arrived first.
   */
  private applyRegion(
    grew: { live: DataSize; gc: DataSize },
    region: FlatStyleRegion,
    target?: FlatMarker,
    prevs?: Array<FlatMarkerPrev>,
  ): boolean {
    let reached = false;
    this.eachPiece(region.markerID, region.last, region.type, (id, node, m) => {
      if (target && m !== target) {
        return true;
      }
      const prev: Array<FlatAttrWrite> = [];
      this.resize(grew, node, m, (w) => {
        for (const wr of region.writes) {
          const [old, applied] = w.set(
            wr.key,
            wr.value,
            wr.removed,
            region.ticket,
          );
          if (applied) {
            prev.push(prevOf(wr.key, old));
          }
        }
      });
      if (prevs && prev.length) {
        prevs.push({ markerID: id, writes: prev });
      }
      if (target) {
        reached = true;
        return false;
      }
      return true;
    });
    return reached;
  }

  /**
   * `eachPiece` calls fn, in token order, on the markers of the given type
   * after the marker of markerID and before `until` (undefined: the end)
   * that `pieceOf` accepts, removed ones included, until fn returns false.
   */
  private eachPiece(
    markerID: RGATreeSplitNodeID,
    until: RGATreeSplitNodeID | undefined,
    type: string,
    fn: (
      id: RGATreeSplitNodeID,
      node: RGATreeSplitNode<FlatTokens>,
      m: FlatMarker,
    ) => boolean,
  ): void {
    let node: RGATreeSplitNode<FlatTokens> | undefined =
      this.rga.findNode(markerID);
    if (!node) {
      return;
    }
    const origin = this.findMarker(markerID);
    let i = markerID.getOffset() - node.getID().getOffset() + 1;
    for (; node; node = node.getNext(), i = 0) {
      const value = node.getValue();
      if (!value) {
        continue;
      }
      const id = node.getID();
      const last = !!until && id.getCreatedAt().equals(until.getCreatedAt());
      for (; i < value.tokens.length; i++) {
        if (last && id.getOffset() + i === until!.getOffset()) {
          return;
        }
        const m = value.tokens[i];
        if (
          !(m instanceof FlatMarker) ||
          m.type !== type ||
          !this.pieceOf(m, origin)
        ) {
          continue;
        }
        const at = RGATreeSplitNodeID.of(id.getCreatedAt(), id.getOffset() + i);
        if (!fn(at, node, m)) {
          return;
        }
      }
    }
  }

  /**
   * `undoTargets` returns the writes that undo the range style that started
   * at markerID and ran up to last. Which pieces of the marker there are in
   * the range is read now, not when the style ran, so a split made since is
   * undone too. In token order, the marker first:
   *
   * - a marker the style changed gets back the values it replaced, whatever
   *   it holds now, as Tree's undo writes back what it recorded;
   * - any other piece -- a split the style reached later, or a copy a split
   *   made of a marker that held it -- gets the values the last marker the
   *   style changed before it replaced, for each key that still holds the
   *   style's ticket; a key another write set since keeps its value.
   *
   * Each write is a range up to the next piece (the last one up to last), so
   * a copy a concurrent split makes of the piece gets it too, as it got the
   * style; a piece that gets nothing bounds the write before it all the
   * same, so its copies keep their values. A marker the style changed that
   * the walk does not meet gets a write of its own, on it alone. Mirrors
   * yorkie's `FlatTree.UndoTargets`.
   */
  public undoTargets(
    markerID: RGATreeSplitNodeID,
    last: RGATreeSplitNodeID | undefined,
    undo: FlatStyleUndo,
  ): Array<FlatUndoWrite> {
    const recorded = new Map<string, Array<FlatAttrWrite>>();
    for (const p of undo.prevs) {
      recorded.set(p.markerID.toIDString(), p.writes);
    }
    const pieces: Array<{
      id: RGATreeSplitNodeID;
      writes: Array<FlatAttrWrite>;
    }> = [];
    let cur: Array<FlatAttrWrite> = [];
    const met = new Set<string>();
    const visit = (id: RGATreeSplitNodeID, m: FlatMarker) => {
      const prev = recorded.get(id.toIDString());
      if (prev) {
        met.add(id.toIDString());
        cur = prev;
        pieces.push({ id, writes: prev });
        return;
      }
      const writes = cur.filter((w) =>
        m.attrs.some((a) => a.key === w.key && a.updatedAt.equals(undo.ticket)),
      );
      pieces.push({ id, writes });
    };
    const origin = this.findMarker(markerID);
    if (origin) {
      visit(markerID, origin);
      this.eachPiece(markerID, last, origin.type, (id, _, m) => {
        visit(id, m);
        return true;
      });
    }
    const targets: Array<FlatUndoWrite> = [];
    pieces.forEach((p, i) => {
      if (!p.writes.length) {
        return;
      }
      const end = i + 1 < pieces.length ? pieces[i + 1].id : last;
      targets.push({ markerID: p.id, writes: p.writes, last: end });
    });
    for (const p of undo.prevs) {
      if (!met.has(p.markerID.toIDString())) {
        targets.push({ markerID: p.markerID, writes: p.writes });
      }
    }
    return targets;
  }

  /**
   * `pieceOf` tells whether m, of origin's type, gets a range write that
   * starts at origin: their elements (see `elementOf`) have the same stored
   * level, or were made for the same virtual node.
   */
  private pieceOf(m: FlatMarker, origin?: FlatMarker): boolean {
    if (!origin) {
      return true;
    }
    const a = this.elementOf(m);
    const b = this.elementOf(origin);
    return a.getLevel() === b.getLevel() || sameFlatNode(a, b);
  }

  /**
   * `elementOf` is the first marker of the element m is a piece of: the
   * marker its `splitOf` names, or m itself. A split copy names it unless
   * the copy's stored level is the element's, where the copy answers for
   * it, so a range write reaches the same markers as if every copy named its
   * element.
   */
  public elementOf(m: FlatMarker): FlatMarker {
    if (m.splitOf) {
      const e = this.findMarker(m.splitOf);
      if (e) {
        return e;
      }
    }
    return m;
  }

  /**
   * `applyPending` gives the markers of a run inserted by a change that did
   * not know a pending range write the write, when they fall in its range.
   */
  private applyPending(
    grew: { live: DataSize; gc: DataSize },
    executedAt: TimeTicket,
    versionVector?: VersionVector,
  ): void {
    if (!versionVector || !versionVector.size()) {
      return;
    }
    const pending = this.pendingRegions();
    if (!pending.size) {
      return;
    }
    // In ticket order: LWW makes the result independent of it, but the
    // order a marker first gets its keys in is part of its encoding.
    const regions = [...pending.values()]
      .filter((r) => !versionVector.afterOrEqual(r.ticket))
      .sort((a, b) => a.ticket.compare(b.ticket));
    if (!regions.length) {
      return;
    }
    const node = this.rga.findNode(RGATreeSplitNodeID.of(executedAt, 0));
    if (!node || !node.getValue()) {
      return;
    }
    const count = node.getValue().tokens.length;
    for (let i = 0; i < count; i++) {
      for (const region of regions) {
        // read it again: a write replaces the marker with a copy (resize)
        const t = node.getValue().tokens[i];
        if (t instanceof FlatMarker && region.type === t.type) {
          this.applyRegion(grew, region, t);
        }
      }
    }
  }

  /**
   * `purge` drops a range write once every replica knows it, and reports
   * how much its marker shrank.
   */
  public purge(child: GCChild): PurgeResult | void {
    if (!(child instanceof FlatStyleRegion)) {
      return;
    }
    this.pendingRegions().delete(child.ticket.toIDString());
    const shrank = emptySizeDelta();
    const marker = this.findMarker(child.markerID);
    if (marker) {
      this.version++;
      this.flatHints.push(null);
      this.resize(shrank, this.rga.findNode(child.markerID), marker, (m) =>
        m.removePending(child.ticket),
      );
    }
    return shrank;
  }

  /**
   * `resize` applies `change` to `marker` of `node` and adds how much the
   * marker grew to `grew`, in live or in gc as the node is: a marker changes
   * in place, under no insertion or removal that would count it. A ghost
   * counts in live.
   */
  private resize(
    grew: { live: DataSize; gc: DataSize },
    node: RGATreeSplitNode<FlatTokens> | undefined,
    marker: FlatMarker,
    change: (marker: FlatMarker) => void,
  ): void {
    const before = marker.getDataSize();
    // Copy on write: views built before this change hold the marker object
    // and read its attributes lazily, so the write goes to a copy put in its
    // place; the blocks the change touched are rebuilt from the copy.
    const tokens = node?.getValue()?.tokens;
    const at = tokens ? tokens.indexOf(marker) : -1;
    if (at >= 0) {
      marker = marker.deepcopy();
      tokens![at] = marker;
      // the view must rebuild the block of every marker written, not only
      // the ones the change names (a range reaches further)
      if (!node!.isRemoved()) {
        this.flatDirty.push(
          RGATreeSplitNodeID.of(
            node!.getID().getCreatedAt(),
            node!.getID().getOffset() + at,
          ),
        );
      }
    }
    change(marker);
    const bucket =
      node?.isRemoved() && !node.getValue()?.ghost ? grew.gc : grew.live;
    addDataSizes(bucket, marker.getDataSize());
    subDataSize(bucket, before);
  }

  /**
   * `getDataSize` returns the data usage of the live nodes and the rules.
   */
  public getDataSize(): DataSize {
    const size = { data: 0, meta: 0 };
    for (const node of this.rga) {
      if (!node.getValue()) {
        continue;
      }
      // A ghost stays until an undo revives it, so it counts in live.
      if (node.isRemoved() && !node.getValue().ghost) {
        continue;
      }
      addDataSizes(size, node.getDataSize());
    }
    addDataSizes(size, flatRulesDataSize(this.rules));
    return { data: size.data, meta: size.meta + this.getMetaUsage() };
  }

  /**
   * `getGCPairs` returns the tombstoned nodes and the pending range writes.
   */
  public getGCPairs(): Array<GCPair> {
    const pairs: Array<GCPair> = [];
    for (const node of this.rga) {
      // A ghost is what GC already left behind, not garbage.
      if (node.getRemovedAt() && !node.getValue()?.ghost) {
        pairs.push({
          parent: this.rga,
          child: node,
          gcOnlySize: node.getDataSize(),
        });
      }
    }
    for (const region of this.pendingRegions().values()) {
      pairs.push({
        parent: this,
        child: region,
        gcOnlySize: region.getDataSize(),
      });
    }
    return pairs;
  }

  /**
   * `toJSON` returns the JSON encoding of the view, in the format of
   * `CRDTTree.toJSON`.
   */
  public toJSON(): string {
    return this.view().toJSON();
  }

  /**
   * `toSortedJSON` returns the JSON encoding with sorted keys.
   */
  public toSortedJSON(): string {
    return this.toJSON();
  }

  /**
   * `toXML` returns the XML of the view.
   */
  public toXML(): string {
    return this.view().toXML();
  }

  /**
   * `toString` returns the live tokens.
   */
  public toString(): string {
    let s = '';
    for (const node of this.rga) {
      if (!node.isRemoved() && node.getValue()) {
        s += node.getValue().toString();
      }
    }
    return s;
  }

  /**
   * `toJSForTest` returns the element for Devtools, as a Tree.
   */
  public toJSForTest(): Devtools.JSONElement {
    return {
      createdAt: this.getCreatedAt().toTestString(),
      value: JSON.parse(this.toJSON()),
      type: 'YORKIE_TREE',
    };
  }

  /**
   * `toJSInfoForTest` returns the nodes of the view for Devtools, as a Tree
   * shows them.
   */
  public toJSInfoForTest(): Devtools.TreeNodeInfo {
    return this.view().toJSInfoForTest(this.getCreatedAt().toTestString());
  }

  /**
   * `toTestString` shows every node, tombstones included.
   */
  public toTestString(): string {
    return this.rga.toTestString();
  }

  /**
   * `deepcopy` copies itself deeply, removal ledgers included.
   */
  public deepcopy(): CRDTFlatTree {
    const clone = new CRDTFlatTree(
      this.rga.deepcopy(),
      this.getCreatedAt(),
      this.rootType,
    );
    // The schema is never changed once derived, so the copy shares it.
    clone.rules = this.rules;
    clone.schema = this.schema;
    clone.setRemovedAt(this.getRemovedAt());
    clone.setMovedAt(this.getMovedAt());
    return clone;
  }
}

/**
 * `sameFlatNode` tells whether two materialized markers were made for the
 * same virtual node: the same type, anchor and column.
 */
function sameFlatNode(a: FlatMarker, b: FlatMarker): boolean {
  return (
    !!a.materialized &&
    !!b.materialized &&
    a.type === b.type &&
    a.materialized.key() === b.materialized.key() &&
    a.colKey === b.colKey
  );
}
