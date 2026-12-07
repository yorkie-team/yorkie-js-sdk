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

import { TimeTicket } from '@yorkie-js/sdk/src/document/time/ticket';
import {
  VersionVector,
  ticketKnown,
} from '@yorkie-js/sdk/src/document/time/version_vector';
import { CRDTRoot } from '@yorkie-js/sdk/src/document/crdt/root';
import {
  RGATreeSplitNodeID,
  RGATreeSplitPos,
} from '@yorkie-js/sdk/src/document/crdt/rga_tree_split';
import {
  CRDTFlatTree,
  FlatRestoreSpan,
  FlatTokens,
} from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import {
  FlatIndexStats,
  FlatView,
  isFlatViewCheck,
  readAttr,
} from '@yorkie-js/sdk/src/document/crdt/flat_view';
import {
  applyFlatChange,
  EvNode,
  evIndexToPath,
  FlatTreeChange,
  flatTreeChanges,
  flatTreeOf,
  flatViewChanges,
} from '@yorkie-js/sdk/src/document/crdt/flat_events';
import {
  ExecutionResult,
  Operation,
  OpInfo,
  OpSource,
} from '@yorkie-js/sdk/src/document/operation/operation';
import { FlatTreeStyleOperation } from '@yorkie-js/sdk/src/document/operation/flat_tree_style_operation';
import type { RestoreMode } from '@yorkie-js/sdk/src/document/operation/edit_operation';
import type { Indexable } from '@yorkie-js/sdk/src/document/document';
import type {
  ElementNode,
  TreeNode,
} from '@yorkie-js/sdk/src/document/crdt/tree';
import { addDataSizes, DataSize } from '@yorkie-js/sdk/src/util/resource';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';
import { logger } from '@yorkie-js/sdk/src/util/logger';

/**
 * `findFlatTree` returns the FlatTree created at the given time.
 */
export function findFlatTree(
  root: CRDTRoot,
  createdAt: TimeTicket,
): CRDTFlatTree {
  const elem = root.findByCreatedAt(createdAt);
  if (!elem) {
    throw new YorkieError(Code.ErrInvalidArgument, `fail to find ${createdAt}`);
  }
  if (!(elem instanceof CRDTFlatTree)) {
    throw new YorkieError(
      Code.ErrInvalidArgument,
      `fail to execute, only FlatTree can execute this operation`,
    );
  }
  return elem;
}

/**
 * `FlatEventTap` sees the views an operation went between and the changes
 * computed from them (for tests that compare the events with yorkie's).
 */
export type FlatEventTap = (
  before: FlatView,
  after: FlatView,
  fine: Array<FlatTreeChange>,
  block: Array<FlatTreeChange>,
) => void;

let flatEventTap: FlatEventTap | undefined;

/**
 * `setFlatEventTap` sets the tap that sees every event computation
 * (undefined: none).
 */
export function setFlatEventTap(tap: FlatEventTap | undefined): void {
  flatEventTap = tap;
}

/**
 * `flatOpInfos` are the events of an operation on a FlatTree: the
 * fine-grained changes from the view before it to the view after it (or the
 * changed blocks replaced), as Tree events. Nothing visible: no event.
 */
export function flatOpInfos(
  root: CRDTRoot,
  tree: CRDTFlatTree,
  before: FlatView,
  after: FlatView,
): Array<OpInfo> {
  const schema = tree.getSchema();
  const { fine, block } = flatViewChanges(schema, before, after);
  if (isFlatViewCheck()) {
    // the window events must be the whole-view comparison's
    FlatIndexStats.eventsChecked++;
    const whole = flatTreeChanges(
      schema,
      flatTreeOf(before),
      flatTreeOf(after),
    );
    const got = JSON.stringify(fine.length ? fine : block);
    const want = JSON.stringify(whole.fine.length ? whole.fine : whole.block);
    if (got !== want) {
      FlatIndexStats.eventMismatches++;
      if (!FlatIndexStats.eventExample) {
        FlatIndexStats.eventExample = `window ${got}\nwhole  ${want}`;
      }
    }
  }
  flatEventTap?.(before, after, fine, block);
  let changes = fine.length ? fine : block;
  if (!changes.length) {
    return [];
  }
  // The operation has already run: an event that cannot be located must
  // not undo that, or a replica would apply half a pack. Fine changes that
  // cannot be located give way to the block fallback, and should that not
  // be located either, to one replacement of the whole content, which a
  // binding applies right where empty paths would read as the start.
  let paths = flatChangePaths(before, changes);
  if (!paths && changes !== block && block.length) {
    changes = block;
    paths = flatChangePaths(before, changes);
  }
  if (!paths) {
    logger.warn(
      '[FlatTree] the events of an operation could not be located; ' +
        'sending one replacement of the whole content instead',
    );
    const whole = flatTreeOf(before);
    const end = before.len();
    changes = [
      {
        kind: 'replace',
        from: 0,
        to: end,
        value: flatTreeOf(after).children ?? [],
      },
    ];
    paths = [
      [
        evIndexToPath(whole, 0) ?? [0],
        evIndexToPath(whole, end) ?? [whole.children?.length ?? 0],
      ],
    ];
  }
  const located = paths;
  const path = root.createPath(tree.getCreatedAt());
  // events carry attribute values as the user wrote them (as Tree does);
  // the views keep the stored strings
  const readAttrs = (a?: Record<string, string>) =>
    a &&
    (Object.fromEntries(
      Object.entries(a).map(([k, v]) => [k, readAttr(v)]),
    ) as Indexable);
  const readNodes = (ns?: Array<EvNode>): Array<TreeNode> | undefined =>
    ns?.map((n) => {
      if (n.type === 'text') {
        return { type: n.type, value: n.value ?? '' };
      }
      const out: ElementNode = {
        type: n.type,
        children: readNodes(n.children) ?? [],
      };
      if (n.attributes) {
        out.attributes = readAttrs(n.attributes);
      }
      return out;
    });
  return changes.map((c, i): OpInfo => {
    const [fromPath, toPath] = located[i];
    if (c.kind === 'style') {
      return {
        type: 'tree-style',
        path,
        from: c.from,
        to: c.to,
        fromPath,
        toPath,
        value: c.attributes
          ? { attributes: readAttrs(c.attributes) }
          : { attributesToRemove: c.removedKeys },
      };
    }
    return {
      type: 'tree-edit',
      path,
      from: c.from,
      to: c.to,
      value: readNodes(c.value),
      splitLevel: c.splitLevel ?? 0,
      fromPath,
      toPath,
    };
  });
}

/**
 * `flatChangePaths` gives each change the paths of its positions. The
 * changes apply one after another, as a binding applies them, so the
 * positions of each are in the tree the ones before it left: those of the
 * first, and of any that only styles came before, are found in "before";
 * after a change that moved something, in "before" with the changes so far
 * applied (see `applyFlatChange`), read as a plain tree. It returns
 * undefined when a change cannot be applied or a position is not in its
 * tree; it never throws, as it runs after the operation changed the tree.
 */
function flatChangePaths(
  before: FlatView,
  changes: Array<FlatTreeChange>,
): Array<[Array<number>, Array<number>]> | undefined {
  const out: Array<[Array<number>, Array<number>]> = [];
  let tree: EvNode | undefined;
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    if (tree) {
      const from = evIndexToPath(tree, c.from);
      const to = evIndexToPath(tree, c.to);
      if (!from || !to) {
        return;
      }
      out.push([from, to]);
    } else {
      if (c.from < 0 || c.to < c.from || c.to > before.len()) {
        return;
      }
      try {
        out.push([before.indexToPath(c.from), before.indexToPath(c.to)]);
      } catch {
        return;
      }
    }
    if (c.kind !== 'style' && i < changes.length - 1) {
      tree = applyFlatChange(tree ?? flatTreeOf(before), c);
      if (!tree) {
        return;
      }
    }
  }
  return out;
}

/**
 * `validateFlatRestore` checks the identity-preserving half of an edit
 * against the version vector of the change that carries it: every span must
 * address tokens an insertion can hold, and every span identity and the
 * edit's own ticket must be causally known to that change.
 */
function validateFlatRestore(
  spans: Array<Array<FlatRestoreSpan> | undefined>,
  executedAt: TimeTicket,
  versionVector?: VersionVector,
): void {
  for (const set of spans) {
    for (const span of set ?? []) {
      if (span.start < 0 || span.end < span.start) {
        throw new YorkieError(
          Code.ErrInvalidArgument,
          'restore span offset is out of range',
        );
      }
      if (!ticketKnown(versionVector, span.createdAt)) {
        throw new YorkieError(
          Code.ErrInvalidArgument,
          'restore span identity is not causally known',
        );
      }
    }
  }
  if (!ticketKnown(versionVector, executedAt)) {
    throw new YorkieError(
      Code.ErrInvalidArgument,
      'restore span identity is not causally known',
    );
  }
}

/**
 * `FlatTreeEditOperation` deletes the tokens in [from, to) of a FlatTree and
 * inserts content at from, or, as an undo or redo, revives and re-removes
 * token runs by identity (restore and retombstone spans). Its reverse
 * addresses tokens by identity, so an undo needs no position reconciliation
 * against concurrent edits.
 */
export class FlatTreeEditOperation extends Operation {
  private fromPos: RGATreeSplitPos;
  private toPos: RGATreeSplitPos;
  private content?: FlatTokens;
  private restoreSpans?: Array<FlatRestoreSpan>;
  private restoreMode?: RestoreMode;
  private retombstoneSpans?: Array<FlatRestoreSpan>;

  // `lasting` marks a local edit an undo does not take back: the markers
  // that make a virtual node real (see `setLasting`). It is not encoded;
  // only the local execution reads it.
  private lasting = false;

  constructor(
    parentCreatedAt: TimeTicket,
    fromPos: RGATreeSplitPos,
    toPos: RGATreeSplitPos,
    content: FlatTokens | undefined,
    executedAt?: TimeTicket,
    restoreSpans?: Array<FlatRestoreSpan>,
    restoreMode?: RestoreMode,
    retombstoneSpans?: Array<FlatRestoreSpan>,
  ) {
    super(parentCreatedAt, executedAt);
    this.fromPos = fromPos;
    this.toPos = toPos;
    this.content = content;
    this.restoreSpans = restoreSpans;
    this.restoreMode = restoreMode;
    this.retombstoneSpans = retombstoneSpans;
  }

  /**
   * `create` creates a new instance of FlatTreeEditOperation.
   */
  public static create(
    parentCreatedAt: TimeTicket,
    fromPos: RGATreeSplitPos,
    toPos: RGATreeSplitPos,
    content: FlatTokens | undefined,
    executedAt?: TimeTicket,
    restoreSpans?: Array<FlatRestoreSpan>,
    restoreMode?: RestoreMode,
    retombstoneSpans?: Array<FlatRestoreSpan>,
  ): FlatTreeEditOperation {
    return new FlatTreeEditOperation(
      parentCreatedAt,
      fromPos,
      toPos,
      content,
      executedAt,
      restoreSpans,
      restoreMode,
      retombstoneSpans,
    );
  }

  /**
   * `setLasting` makes an undo leave the edit in place. An edit that makes a
   * virtual node real is not undone with the change it serves: the view
   * shows the node the same either way, and the markers written inside it
   * store their levels less its deepening, which a removal would take away.
   * Its reverse writes nothing (an empty style on its first marker that
   * keeps reversing to itself), so a change made of it alone still takes one
   * undo step and one redo step, as when the reverse removed it.
   */
  public setLasting(): void {
    this.lasting = true;
  }

  /**
   * `isRestore` tells whether this is an identity-preserving edit (an undo
   * or a redo).
   */
  private isRestore(): boolean {
    return (
      !!this.restoreMode ||
      !!this.restoreSpans?.length ||
      !!this.retombstoneSpans?.length
    );
  }

  /**
   * `execute` executes this operation on the given `CRDTRoot`.
   */
  public execute(
    root: CRDTRoot,
    source: OpSource,
    versionVector?: VersionVector,
    replay = false,
  ): ExecutionResult {
    const tree = findFlatTree(root, this.getParentCreatedAt());
    const before = FlatView.of(tree);
    let reverseOp: Operation | undefined;
    if (this.isRestore()) {
      validateFlatRestore(
        [this.restoreSpans, this.retombstoneSpans],
        this.getExecutedAt(),
        versionVector,
      );
      reverseOp = this.executeRestore(
        root,
        tree,
        source,
        versionVector,
        replay,
      );
    } else {
      const content = this.content ? this.content.deepcopy() : undefined;
      const [pairs, diff, removedSpans] = tree.edit(
        [this.fromPos, this.toPos],
        content,
        this.getExecutedAt(),
        versionVector,
      );
      root.acc(diff);
      for (const pair of pairs) {
        root.registerGCPair(pair);
      }
      if (source !== OpSource.Remote) {
        reverseOp = this.toReverseOperation(tree, removedSpans);
      }
    }
    return {
      opInfos: flatOpInfos(root, tree, before, FlatView.of(tree)),
      reverseOp,
    };
  }

  private toReverseOperation(
    tree: CRDTFlatTree,
    removedSpans: Array<FlatRestoreSpan>,
  ): Operation | undefined {
    if (this.lasting) {
      return FlatTreeStyleOperation.placeholder(
        this.getParentCreatedAt(),
        RGATreeSplitNodeID.of(this.getExecutedAt(), 0),
      );
    }
    let inserted: Array<FlatRestoreSpan> | undefined;
    if (this.content && this.content.length) {
      inserted = [
        {
          createdAt: this.getExecutedAt(),
          start: 0,
          end: this.content.length,
          value: this.content.deepcopy(),
        },
      ];
    }
    if (!removedSpans.length && !inserted) {
      return;
    }
    const anchor = tree.normalizePos(this.fromPos);
    return FlatTreeEditOperation.create(
      this.getParentCreatedAt(),
      anchor,
      anchor,
      undefined,
      undefined,
      removedSpans,
      'restore',
      inserted,
    );
  }

  /**
   * `executeRestore` runs an undo or redo: it re-removes one span set and
   * revives the other, by identity.
   */
  private executeRestore(
    root: CRDTRoot,
    tree: CRDTFlatTree,
    source: OpSource,
    versionVector: VersionVector | undefined,
    replay: boolean,
  ): Operation | undefined {
    const isRetombstone = this.restoreMode === 'retombstone';
    const toRestore =
      (isRetombstone ? this.retombstoneSpans : this.restoreSpans) ?? [];
    const toRetombstone =
      (isRetombstone ? this.restoreSpans : this.retombstoneSpans) ?? [];
    const total: DataSize = { data: 0, meta: 0 };

    // Checked before the re-removal. A span no honest undo sends (tokens of
    // other kinds than those it names, or a range no piece covers) is
    // refused alike on every replica, whatever its GC has done (see
    // `RGATreeSplit.validateRestore`). A replayed edit is then a no-op
    // rather than an error: yorkie's push path cannot check it without the
    // document, so a change carrying one may be stored, and its replay must
    // not stop the document from loading. Only the user's own undo or redo
    // reports it: a queued one replayed into a rebuilt root skips it too.
    if (toRestore.length) {
      const refused = tree.validateRestore(toRestore);
      if (refused) {
        if (source === OpSource.Remote || replay) {
          return;
        }
        throw refused;
      }
    }

    // The reverse names only the pieces the removal was recorded on, as
    // `CRDTFlatTree.edit` does: naming it on a piece someone else removed
    // would cancel a removal that piece never had.
    let recorded: Array<FlatRestoreSpan> | undefined;
    // What ran is accounted for even if the restore throws.
    try {
      if (toRetombstone.length) {
        const [pairs, , diff, spans] = tree.retombstone(
          toRetombstone,
          this.getExecutedAt(),
          versionVector,
        );
        recorded = spans;
        addDataSizes(total, diff);
        for (const pair of pairs) {
          root.registerGCPair(pair);
        }
      }
      if (toRestore.length) {
        const [untombstoned, , , liveDiff, pending, broken] =
          tree.restoreValidated(toRestore, this.getExecutedAt(), this.fromPos);
        if (tree.hasCancelledRemovals()) {
          root.registerLedgerHolder(tree);
        }
        // Register first: a pending pair whose child was revived was never
        // registered under its own id (it was born by splitting a larger
        // tombstone), so the unregister below can only move its size back
        // from gc to live if it is registered here first.
        for (const pair of pending) {
          root.registerGCPair(pair);
        }
        for (const node of untombstoned) {
          root.unregisterGCPair({ parent: tree.getRGA(), child: node });
        }
        addDataSizes(total, liveDiff);
        if (broken) {
          // accounted above, as far as it went
          throw broken;
        }
      }
    } finally {
      root.acc(total);
    }

    if (source === OpSource.Remote) {
      return;
    }
    // The reverse keeps the span sets and flips the direction; the
    // re-removed set is the pieces the removal was recorded on.
    let restoreSpans = this.restoreSpans;
    let retombstoneSpans = this.retombstoneSpans;
    if (toRetombstone.length) {
      if (isRetombstone) {
        restoreSpans = recorded;
      } else {
        retombstoneSpans = recorded;
      }
    }
    return FlatTreeEditOperation.create(
      this.getParentCreatedAt(),
      this.fromPos,
      this.toPos,
      undefined,
      undefined,
      restoreSpans,
      isRetombstone ? 'restore' : 'retombstone',
      retombstoneSpans,
    );
  }

  /**
   * `getEffectedCreatedAt` returns the creation time of the effected element.
   */
  public getEffectedCreatedAt(): TimeTicket {
    return this.getParentCreatedAt();
  }

  /**
   * `toTestString` returns a string containing the meta data.
   */
  public toTestString(): string {
    const parent = this.getParentCreatedAt().toTestString();
    const from = this.fromPos.toTestString();
    const to = this.toPos.toTestString();
    return `${parent}.FLATEDIT(${from},${to},${this.content?.toString() ?? ''})`;
  }

  /**
   * `getFromPos` returns the start of the edited range.
   */
  public getFromPos(): RGATreeSplitPos {
    return this.fromPos;
  }

  /**
   * `getToPos` returns the end of the edited range.
   */
  public getToPos(): RGATreeSplitPos {
    return this.toPos;
  }

  /**
   * `getContent` returns the inserted tokens (undefined: none). Its scope is
   * the scope of the insertion.
   */
  public getContent(): FlatTokens | undefined {
    return this.content;
  }

  /**
   * `getRestoreSpans` returns the spans an undo revives.
   */
  public getRestoreSpans(): Array<FlatRestoreSpan> | undefined {
    return this.restoreSpans;
  }

  /**
   * `getRestoreMode` returns the restore direction.
   */
  public getRestoreMode(): RestoreMode | undefined {
    return this.restoreMode;
  }

  /**
   * `getRetombstoneSpans` returns the spans an undo re-removes.
   */
  public getRetombstoneSpans(): Array<FlatRestoreSpan> | undefined {
    return this.retombstoneSpans;
  }
}
