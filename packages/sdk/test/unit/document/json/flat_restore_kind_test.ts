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

// A port of yorkie's pkg/document/flat_restore_kind_test.go.

import { describe, it, expect } from 'vitest';
import { Document } from '@yorkie-js/sdk/src/document/document';
import { FlatTree } from '@yorkie-js/sdk/src/yorkie';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { ChangePack } from '@yorkie-js/sdk/src/document/change/change_pack';
import { Checkpoint } from '@yorkie-js/sdk/src/document/change/checkpoint';
import { Change } from '@yorkie-js/sdk/src/document/change/change';
import { InitialVersionVector } from '@yorkie-js/sdk/src/document/time/version_vector';
import {
  FlatMarker,
  FlatRestoreSpan,
} from '@yorkie-js/sdk/src/document/crdt/flat_tree';
import { TimeTicket } from '@yorkie-js/sdk/src/document/time/ticket';
import { FlatTreeEditOperation } from '@yorkie-js/sdk/src/document/operation/flat_tree_edit_operation';
import { maxVectorOf } from '@yorkie-js/sdk/test/helper/helper';

type Doc = { f: FlatTree };

const actorA = '000000000000000000000001';
const actorB = '000000000000000000000002';
const actorC = '000000000000000000000003';

/**
 * `broadcast` sends the local changes of `from` to every other document
 * through the wire encoding, then acknowledges them on `from`.
 */
function broadcast(from: Document<Doc>, ...tos: Array<Document<Doc>>) {
  const pack = from.createChangePack();
  const pb = converter.toChangePack(pack);
  for (const to of tos) {
    to.applyChangePack(
      ChangePack.create(
        pack.getDocumentKey(),
        Checkpoint.of(0n, 0),
        false,
        converter.fromChangePack(pb).getChanges(),
        InitialVersionVector,
      ),
    );
  }
  from.applyChangePack(
    ChangePack.create(
      pack.getDocumentKey(),
      pack.getCheckpoint(),
      false,
      [],
      InitialVersionVector,
    ),
  );
}

/**
 * `forgeRestoreSpans` applies `forge` to every FlatTree restore span the
 * changes carry and returns how many it saw.
 */
function forgeRestoreSpans(
  changes: Array<Change<any>>,
  forge: (span: FlatRestoreSpan) => void,
): number {
  let forged = 0;
  for (const c of changes) {
    for (const op of c.getOperations()) {
      if (!(op instanceof FlatTreeEditOperation)) {
        continue;
      }
      for (const span of op.getRestoreSpans() ?? []) {
        forge(span);
        forged++;
      }
    }
  }
  return forged;
}

/**
 * `restoreForgeries` are restore spans no honest undo sends, each refused on
 * every replica whatever its GC has done.
 */
const restoreForgeries: Record<string, (span: FlatRestoreSpan) => void> = {
  // the run is a ghost on one replica and a tombstone on the other
  'a marker where a character was': (span) => {
    span.value.tokens[1] = new FlatMarker('p', 0);
  },
  // what no piece covers would be made up from the span
  'a range past the end of the run': (span) => {
    span.end += 4;
    span.value.tokens.push('w', 'x', 'y', 'z');
  },
  'an insertion that has no piece': (span) => {
    span.createdAt = TimeTicket.of(
      span.createdAt.getLamport(),
      span.createdAt.getDelimiter() + 100,
      span.createdAt.getActorID(),
    );
  },
};

const flatXML = (d: Document<Doc>) => d.getRoot().f.toXML();
const snapshot = (d: Document<Doc>) =>
  converter.snapshotToBytes(d.getRootObject(), new Map());
const paras = (s: string): any => ({
  type: 'root',
  children: [{ type: 'p', children: [{ type: 'text', value: s }] }],
});

describe('FlatTree forged restore', () => {
  // A restore span no honest undo sends is refused alike on a replica whose
  // run is a ghost, which would have to refill from it, and on one that
  // still holds the tombstone, which never reads it: the edit is a no-op on
  // both, never an error that would stop the replay of a stored change, and
  // never makes up tokens no piece holds.
  it.each(Object.entries(restoreForgeries))('%s', (_, forge) => {
    const d1 = new Document<Doc>('restore-kind');
    const d2 = new Document<Doc>('restore-kind');
    const d3 = new Document<Doc>('restore-kind');
    d1.setActor(actorA);
    d2.setActor(actorB);
    d3.setActor(actorC);
    d1.update((r) => {
      r.f = new FlatTree(paras('abcd'));
    });
    broadcast(d1, d2, d3);
    d1.clearHistory();
    d1.update((r) => r.f.edit(2, 4, undefined, 0), 'remove bc');
    broadcast(d1, d2, d3);

    // d2 strips the removed run to a ghost; d3 keeps the tombstone
    const everything = maxVectorOf([actorA, actorB, actorC]);
    expect(d2.garbageCollect(everything)).toBe(1);

    // the undo, forged on its way out
    d1.history.undo();
    const pack = d1.createChangePack();
    expect(forgeRestoreSpans(pack.getChanges(), forge)).toBe(1);
    const pb = converter.toChangePack(pack);
    for (const d of [d2, d3]) {
      // the converter checks only the length
      const changes = converter.fromChangePack(pb).getChanges();
      d.applyChangePack(
        ChangePack.create(
          pack.getDocumentKey(),
          Checkpoint.of(0n, 0),
          false,
          changes,
          InitialVersionVector,
        ),
      );
    }
    expect(flatXML(d2)).toBe('<root><p>ad</p></root>');
    expect(flatXML(d3)).toBe('<root><p>ad</p></root>');

    // once both have collected everything, nothing tells them apart
    d2.garbageCollect(everything);
    d3.garbageCollect(everything);
    expect(d2.getDocSize()).toEqual(d3.getDocSize());
    expect(snapshot(d2)).toEqual(snapshot(d3));
  });
});

describe('FlatTree forged restore in a queued undo', () => {
  // Only a user's own undo or redo reports a refused restore; a queued undo
  // replayed into a rebuilt root (here after a reload, as the offline log
  // replays it) skips it as a remote change does, rather than aborting the
  // whole replay.
  it('is a no-op when the queue is replayed', () => {
    const live = new Document<Doc>('queued-restore');
    live.update((r) => {
      r.f = new FlatTree(paras('abcd'));
    });
    live.update((r) => r.f.edit(2, 4, undefined, 0), 'remove bc');
    const snapshot = live.toBytes();
    const before = live.getPendingChangeStructs().length;

    live.history.undo();
    const changes = live.createChangePack().getChanges();
    expect(
      forgeRestoreSpans(
        changes.slice(before),
        restoreForgeries['a marker where a character was'],
      ),
    ).toBe(1);
    const appended = live.getPendingChangeStructs().slice(before);
    expect(appended.length).toBe(1);

    const restored = Document.fromBytes<Doc>('queued-restore', snapshot);
    restored.restoreAppendedChanges(appended);
    expect(flatXML(restored)).toBe('<root><p>ad</p></root>');
    expect(restored.getPendingChangeStructs().length).toBe(
      live.getPendingChangeStructs().length,
    );
  });
});
