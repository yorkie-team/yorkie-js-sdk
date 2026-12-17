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

// These tests pin where a set on a moved array element lands. Its producer
// inserts the value after the slot it sees the element in and sends the set
// as Add + Remove (`ArraySetOperation.lower`). A received ArraySet keeps
// inserting after the element's first slot, because stored changes depend on
// it. Go's pkg/document/gc_set_anchor_test.go is the counterpart.

import { readFileSync } from 'fs';
import { resolve } from 'path';
import { fromBinary } from '@bufbuild/protobuf';
import { describe, it, expect } from 'vitest';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { ChangePackSchema as PbChangePackSchema } from '@yorkie-js/sdk/src/api/yorkie/v1/resources_pb';
import { Change } from '@yorkie-js/sdk/src/document/change/change';
import { ChangeEventsCapability } from '@yorkie-js/sdk/src/document/change/change_event';
import { ChangePack } from '@yorkie-js/sdk/src/document/change/change_pack';
import { Checkpoint } from '@yorkie-js/sdk/src/document/change/checkpoint';
import { CRDTArray } from '@yorkie-js/sdk/src/document/crdt/array';
import {
  DocEventType,
  DocStatus,
  Document,
  ReissueToken,
} from '@yorkie-js/sdk/src/document/document';
import { JSONArray } from '@yorkie-js/sdk/src/document/json/array';
import {
  OpInfo,
  Operation,
} from '@yorkie-js/sdk/src/document/operation/operation';
import {
  InitialVersionVector,
  VersionVector,
} from '@yorkie-js/sdk/src/document/time/version_vector';
import {
  AdvClient,
  AdvServer,
  newAdvClients,
  wireChanges,
} from '@yorkie-js/sdk/test/helper/adv_sync';

type Doc = { arr: JSONArray<any> };
type Client = AdvClient<Doc>;

function update(c: Client, fn: (arr: JSONArray<any>) => void): void {
  c.doc.update((r) => fn(r.arr));
}

function sync(srv: AdvServer, gc: boolean, ...cs: Array<Client>): void {
  for (const c of cs) {
    srv.sync(c, gc);
  }
}

function arrOf(doc: Document<Doc>): CRDTArray {
  return doc.getRootObject().get('arr') as CRDTArray;
}

// json returns the array of the root, after checking that the clone updaters
// edit holds the same one.
function json(c: Client): string {
  expect(c.doc.getRoot().toJSON!(), 'clone').toBe(c.doc.toJSON());
  return arrOf(c.doc).toJSON();
}

// trio returns three clients that all hold the given array.
function trio(
  values: Array<any> = ['a', 'b', 'c'],
): [AdvServer, Client, Client, Client] {
  const srv = new AdvServer();
  const cs = newAdvClients<Doc>(3);
  cs[0].doc.update((r) => {
    r.arr = values as unknown as JSONArray<any>;
  });
  cs[0].doc.clearHistory();
  sync(srv, true, ...cs, ...cs);
  return [srv, cs[0], cs[1], cs[2]];
}

function opNames(changes: Array<Change<any>>): Array<string> {
  return changes
    .flatMap((c) => c.getOperations())
    .map((op: Operation) => op.constructor.name.replace('Operation', ''));
}

function pendingOps(c: Client): Array<string> {
  return opNames(c.doc.createChangePack().getChanges());
}

// slots lists every slot of the array in order: its ticket, the element it
// holds and the ticket that killed the slot or removed the element.
function slots(doc: Document<Doc>): Array<string> {
  return arrOf(doc)
    .getAllRGANodes()
    .map((n) => {
      const elem = n.getElement();
      const removedAt = elem ? elem.getRemovedAt() : n.getRemovedAt();
      return [
        n.getPositionCreatedAt().toIDString(),
        elem?.getCreatedAt().toIDString() ?? 'dead',
        n.getPositionMovedAt()?.toIDString() ?? '-',
        removedAt?.toIDString() ?? '-',
      ].join(' ');
    });
}

function expectSameState(a: Document<Doc>, b: Document<Doc>): void {
  expect(b.toSortedJSON()).toBe(a.toSortedJSON());
  expect(slots(b)).toEqual(slots(a));
  expect(b.getGarbageLen()).toBe(a.getGarbageLen());
}

function newDoc(actor = '99'): Document<Doc> {
  const doc = new Document<Doc>('adv-doc');
  doc.setActor(actor.padStart(24, '0'));
  return doc;
}

function deliver(
  doc: Document<Doc>,
  changes: Array<Change<any>>,
  vector: VersionVector = InitialVersionVector,
  snapshot?: Uint8Array,
): void {
  doc.applyChangePack(
    ChangePack.create(
      doc.getKey(),
      Checkpoint.of(0n, 0),
      false,
      changes,
      vector,
      snapshot,
    ),
  );
}

type Fixture = {
  name: string;
  want: string;
  changes: () => Array<Change<any>>;
};

// fixtures reads change packs a Go SDK produced, one `FIX name json base64`
// per line. `changes` decodes the pack anew for each replica.
function fixtures(file: string): Map<string, Fixture> {
  const path = resolve(__dirname, 'testdata', file);
  const out = new Map<string, Fixture>();
  for (const line of readFileSync(path, 'utf8').trim().split('\n')) {
    const [, name, want, bytes] = line.split(' ');
    const changes = () =>
      converter
        .fromChangePack<any>(
          fromBinary(PbChangePackSchema, Buffer.from(bytes, 'base64')),
        )
        .getChanges();
    out.set(name, { name, want, changes });
  }
  return out;
}

const stored = fixtures('array_set_v0.7.33.txt');
const lowered = fixtures('array_set_lowered.txt');
const setUp = ['Set', 'Add', 'Add', 'Add', 'Move'];

describe('ArraySet wire fixtures', () => {
  for (const [origin, all] of [
    ['v0.7.33', stored],
    ['lowered', lowered],
  ] as Array<[string, Map<string, Fixture>]>) {
    for (const { name, want, changes } of all.values()) {
      it(`${origin} ${name}: one pack`, () => {
        const doc = newDoc();
        deliver(doc, changes());
        expect(doc.toSortedJSON()).toBe(want);
      });

      it(`${origin} ${name}: one change at a time`, () => {
        const doc = newDoc();
        for (const change of changes()) {
          deliver(doc, [change]);
        }
        expect(doc.toSortedJSON()).toBe(want);
      });

      it(`${origin} ${name}: from a snapshot cut at every change`, () => {
        for (let cut = 1; cut <= changes().length; cut++) {
          const base = newDoc();
          deliver(base, changes().slice(0, cut));
          const doc = newDoc();
          deliver(
            doc,
            [],
            InitialVersionVector,
            converter.snapshotToBytes(base.getRootObject(), new Map()),
          );
          for (const change of changes().slice(cut)) {
            deliver(doc, [change]);
          }
          expect(doc.toSortedJSON(), `cut ${cut}`).toBe(want);
        }
      });
    }
  }

  it('has the expected results and operations', () => {
    const results = (m: Map<string, Fixture>) =>
      [...m.values()].map((f) => [f.name, f.want]);
    expect(results(stored)).toEqual([
      ['move-set', '{"arr":[7,"b","c"]}'],
      ['move-set-undo', '{"arr":["a","b","c"]}'],
      ['move-set-undo-redo', '{"arr":[7,"b","c"]}'],
    ]);
    expect(results(lowered)).toEqual([
      ['move-set', '{"arr":["b","c",7]}'],
      ['move-set-undo', '{"arr":["b","c","a"]}'],
      ['move-set-undo-redo', '{"arr":["b","c",7]}'],
    ]);

    const last = 'move-set-undo-redo';
    expect(opNames(stored.get(last)!.changes())).toEqual([
      ...setUp,
      ...['ArraySet', 'ArraySet', 'ArraySet'],
    ]);
    // Only the first set targets a moved element.
    expect(opNames(lowered.get(last)!.changes())).toEqual([
      ...setUp,
      ...['Add', 'Remove', 'ArraySet', 'ArraySet'],
    ]);
  });

  // A collected first slot changes what a stored ArraySet resolves to, which
  // is the divergence lowering closes: only the lowered bytes are immune.
  it('lowered bytes place the value the same after collection', () => {
    const { changes, want } = lowered.get('move-set')!;
    const doc = newDoc();
    const [init, move, set] = changes();
    deliver(doc, [init, move], move.getID().getVersionVector());
    expect(doc.getGarbageLen(), 'the first slot must be collected').toBe(0);
    deliver(doc, [set]);
    expect(doc.toSortedJSON()).toBe(want);
  });

  it('produces the operations Go produces', () => {
    const doc = newDoc('1');
    doc.update((r) => {
      r.arr = [] as unknown as JSONArray<any>;
      for (const value of ['a', 'b', 'c']) {
        r.arr.push(value);
      }
    });
    doc.update((r) => r.arr.moveAfterByIndex!(2, 0));
    doc.update((r) => {
      r.arr[2] = 7;
    });
    // The setup change is left out: Go and JS encode a new array differently.
    const bytes = (changes: Array<Change<any>>) =>
      changes
        .slice(1)
        .map((c) =>
          c
            .getOperations()
            .map((op) => converter.bytesToHex(converter.operationToBinary(op))),
        );
    const check = (name: string) => {
      const { changes, want } = lowered.get(name)!;
      expect(doc.toSortedJSON()).toBe(want);
      expect(bytes(doc.createChangePack().getChanges())).toEqual(
        bytes(changes()),
      );
    };
    check('move-set');
    doc.history.undo();
    check('move-set-undo');
    doc.history.redo();
    check('move-set-undo-redo');
  });
});

describe('Set anchor', () => {
  // "a" moves, peers collect its first slot while the mover still holds it,
  // then the mover sets the moved element. The value lands where the element
  // is on every replica.
  it('lands on the current slot after peers collected the first slot', () => {
    const [srv, a, b, c] = trio();
    update(a, (arr) => arr.moveAfterByIndex!(2, 0));
    sync(srv, true, a, b, c, b, c);
    expect(json(c)).toBe('["b","c","a"]');
    expect(c.doc.getGarbageLen(), 'c must have collected the slot').toBe(0);
    expect(
      a.doc.getGarbageLen(),
      'a must hold the slot uncollected',
    ).toBeGreaterThan(0);

    update(a, (arr) => (arr[2] = 7));
    expect(json(a)).toBe('["b","c",7]');
    sync(srv, true, a, b, c, a, b, c);
    for (const x of [a, b, c]) {
      expect(json(x)).toBe('["b","c",7]');
    }
  });

  // A set whose producer has not seen a concurrent move still lands where the
  // producer saw the element, with collection on and off alike.
  it('lands where the producer saw the element under a concurrent move', () => {
    const run = (gc: boolean): [string, number] => {
      const [srv, a, b, c] = trio();
      update(a, (arr) => arr.moveAfterByIndex!(1, 0));
      sync(srv, gc, a, b, c, a, b, c);
      expect(json(b)).toBe('["b","a","c"]');

      update(a, (arr) => arr.moveAfterByIndex!(2, 1));
      update(b, (arr) => (arr[1] = 7));
      sync(srv, gc, a, c, b, a, c, b, a, c);
      expect(json(b)).toBe(json(a));
      expect(json(c)).toBe(json(a));
      const garbage = [a, b, c].reduce((n, x) => n + x.doc.getGarbageLen(), 0);
      return [json(a), garbage];
    };
    const [arrOff, garbageOff] = run(false);
    const [arrOn, garbageOn] = run(true);
    expect(arrOff).toBe('["b",7,"c"]');
    expect(arrOn).toBe(arrOff);
    expect(garbageOn, 'the gc run must have collected').toBeLessThan(
      garbageOff,
    );
  });

  // minVV does not cover the move that kills the slot an in-flight set names
  // until the set has been delivered, so a collected snapshot handed out in
  // between still holds it.
  it('resolves an in-flight set on a replica loaded from a snapshot', () => {
    const [srv, a, b, c] = trio();
    // Moves everyone has seen: the slots they killed are collectable.
    update(a, (arr) => arr.moveAfterByIndex!(2, 0));
    update(a, (arr) => arr.moveAfterByIndex!(0, 2));
    sync(srv, true, a, b, c, a, b, c);
    expect(json(b)).toBe('["b","a","c"]');

    // b sets "a" while a moves it away. a holds the dead slot b names.
    update(b, (arr) => (arr[1] = 7));
    update(a, (arr) => arr.moveAfterByIndex!(2, 1));
    sync(srv, true, a, c, a, c);
    expect(a.doc.getGarbageLen()).toBe(1);

    const late = newDoc();
    deliver(
      late,
      [],
      a.doc.getVersionVector(),
      converter.snapshotToBytes(a.doc.getRootObject(), new Map()),
    );
    const inFlight = b.doc.createChangePack().getChanges();
    expect(opNames(inFlight)).toEqual(['Add', 'Remove']);
    deliver(late, wireChanges(inFlight));
    sync(srv, true, b, a, c, b, a, c);
    for (const x of [a, b, c]) {
      expect(json(x)).toBe('["b",7,"c"]');
    }
    expect(arrOf(late).toJSON()).toBe('["b",7,"c"]');
  });

  it('a set on an unmoved element leaves the change as it was', () => {
    const [, a] = trio();
    update(a, (arr) => (arr[1] = 7));
    expect(pendingOps(a)).toEqual(['ArraySet']);
  });
});

describe('Lowered set', () => {
  const values: Array<[string, unknown]> = [
    ['primitive', 7],
    ['object', { k: 'v', o: { n: 1 } }],
    ['array', [1, [2, 3]]],
  ];
  for (const [name, value] of values) {
    it(`leaves the state of the unlowered one: ${name}`, () => {
      const [srv, a, b] = trio();
      update(b, (arr) => arr.moveAfterByIndex!(2, 0));
      sync(srv, false, b, a);

      update(a, (arr) => (arr[2] = value));
      expect(pendingOps(a)).toEqual(['Add', 'Remove']);
      sync(srv, false, a, b);
      expect(JSON.parse(json(a))).toEqual(['b', 'c', value]);
      // a ran the ArraySet, b the operations on the wire.
      expectSameState(a.doc, b.doc);
      // Not compared after the undo below: the primitive it restores keeps
      // its movedAt on a alone, as the wire format of one has no such field.
      expect(b.doc.getDocSize()).toEqual(a.doc.getDocSize());

      a.doc.history.undo();
      expect(json(a)).toBe('["b","c","a"]');
      sync(srv, false, a, b);
      expectSameState(a.doc, b.doc);

      a.doc.history.redo();
      expect(JSON.parse(json(a))).toEqual(['b', 'c', value]);
      sync(srv, false, a, b);
      expectSameState(a.doc, b.doc);
    });
  }

  it('undo and redo after a peer moved the new value', () => {
    for (const gc of [false, true]) {
      const [srv, a, b, c] = trio();
      update(a, (arr) => (arr[0] = 7));
      sync(srv, gc, a, b, c);
      update(b, (arr) => arr.moveAfterByIndex!(2, 0));
      // b and c may collect the first slot of 7; a holds it.
      sync(srv, gc, b, c, a, b, c);
      expect(json(a)).toBe('["b","c",7]');

      a.doc.history.undo();
      expect(json(a)).toBe('["b","c","a"]');
      expect(pendingOps(a)).toEqual(['Add', 'Remove']);
      sync(srv, gc, a, b, c);
      expect(json(b)).toBe('["b","c","a"]');
      expect(json(c)).toBe('["b","c","a"]');

      update(c, (arr) => arr.moveAfterByIndex!(0, 2));
      sync(srv, gc, c, b, a, c, b);
      a.doc.history.redo();
      expect(json(a)).toBe('["b",7,"c"]');
      expect(pendingOps(a)).toEqual(['Add', 'Remove']);
      sync(srv, gc, a, b, c, a, b, c);
      expect(json(b)).toBe('["b",7,"c"]');
      expect(json(c)).toBe('["b",7,"c"]');
    }
  });

  // The move's own slot is not seen by anyone before the change lands, and
  // the slot it kills is linked when the change applies, so the set stays on
  // the slot the element had before the change.
  it('move and set in one change keeps the slot before the change', () => {
    const [srv, a, b, c] = trio();
    update(a, (arr) => arr.moveAfterByIndex!(1, 0));
    sync(srv, true, a, b, c, a, b, c, a);
    expect(json(a)).toBe('["b","a","c"]');

    update(a, (arr) => {
      arr.moveAfterByIndex!(2, 1);
      arr[2] = 7;
    });
    expect(json(a)).toBe('["b",7,"c"]');
    expect(pendingOps(a)).toEqual(['Move', 'Add', 'Remove']);
    sync(srv, true, a, b, c);
    expect(json(b)).toBe(json(a));
    expect(json(c)).toBe(json(a));

    a.doc.history.undo();
    sync(srv, true, a, b, c, a, b, c);
    expect(json(a)).toBe('["b","a","c"]');
    expect(json(b)).toBe(json(a));
    expect(json(c)).toBe(json(a));
  });

  it('survives a pre-attach reissue', () => {
    const doc = new Document<Doc>('adv-doc');
    doc.update((r) => {
      r.arr = ['a', 'b', 'c'] as unknown as JSONArray<any>;
    });
    doc.update((r) => r.arr.moveAfterByIndex!(2, 0));
    doc.update((r) => {
      r.arr[2] = 7;
    });
    const before = opNames(doc.createChangePack().getChanges());

    doc.setActor('1'.padStart(24, '0'), { reissue: ReissueToken });
    expect(doc.toSortedJSON()).toBe('{"arr":["b","c",7]}');
    const changes = doc.createChangePack().getChanges();
    expect(opNames(changes)).toEqual(before);
    expect(before.slice(-3)).toEqual(['Move', 'Add', 'Remove']);

    const peer = newDoc();
    deliver(peer, wireChanges(changes));
    expectSameState(doc, peer);
  });

  it('keeps the change events and what each side observes', () => {
    const [srv, a, b] = trio();
    update(b, (arr) => arr.moveAfterByIndex!(2, 0));
    sync(srv, false, b, a);
    a.doc.applyChangePack(
      ChangePack.create(
        a.doc.getKey(),
        Checkpoint.of(0n, 0),
        false,
        [],
        InitialVersionVector,
        undefined,
        0n,
        [ChangeEventsCapability],
      ),
    );
    a.doc.applyStatus(DocStatus.Attached);

    const seen = new Map<string, Array<OpInfo['type']>>();
    for (const c of [a, b]) {
      c.doc.subscribe((event) => {
        if (
          event.type === DocEventType.LocalChange ||
          event.type === DocEventType.RemoteChange
        ) {
          seen.set(
            event.type,
            event.value.operations.map((op) => op.type),
          );
        }
      });
    }

    const mention = { type: 'comment.mention', payload: { to: 'u2' } };
    a.doc.update(
      (r) => {
        r.arr[2] = 7;
      },
      { message: 'set', events: [mention] },
    );
    expect(pendingOps(a)).toEqual(['Add', 'Remove']);
    const [pbChange] = converter.toChangePack(a.doc.createChangePack()).changes;
    expect(pbChange.message).toBe('set');
    expect(pbChange.events.map((e) => e.type)).toEqual(['comment.mention']);

    srv.sync(a, false);
    srv.sync(b, false);
    expect(seen.get(DocEventType.LocalChange)).toEqual(['array-set']);
    expect(seen.get(DocEventType.RemoteChange)).toEqual(['add', 'remove']);
  });

  it('is what devtools replays', () => {
    const doc = new Document<Doc>('adv-doc', { enableDevtools: true });
    const raw: Array<any> = [];
    doc.subscribe('all', (events) => {
      for (const event of events) {
        if ('rawChange' in event && event.rawChange) {
          raw.push(event.rawChange);
        }
      }
    });
    doc.update((r) => {
      r.arr = ['a', 'b', 'c'] as unknown as JSONArray<any>;
    });
    doc.update((r) => r.arr.moveAfterByIndex!(2, 0));
    doc.update((r) => {
      r.arr[2] = 7;
    });
    const replayed = newDoc();
    deliver(
      replayed,
      raw.map((struct) => Change.fromStruct<any>(struct)),
    );
    expect(replayed.toSortedJSON()).toBe(doc.toSortedJSON());
  });

  // A queued undo replays under OpSource.UndoRedo, where a Remove skips a
  // target a peer already removed. The replica that replays it then records
  // an older removedAt than its peers do. Every replica must still converge
  // and collect everything.
  it('queued undo on a snapshot in which a peer removed the element', () => {
    for (const collected of [false, true]) {
      const [srv, a, b, c] = trio();
      update(a, (arr) => (arr[0] = 7));
      sync(srv, true, a, b, c);
      update(b, (arr) => arr.moveAfterByIndex!(2, 0));
      sync(srv, true, b, c, a, b, c);

      a.doc.history.undo();
      expect(pendingOps(a)).toEqual(['Add', 'Remove']);
      const undo = a.doc.createChangePack().getChanges()[0];
      expect(undo.isUndoRedo()).toBe(true);

      update(b, (arr) => arr.delete!(2));
      sync(srv, true, b, c);

      // The server answers a's next request with a snapshot: a build of the
      // log without a's undo, collected with minVV or not.
      const build = newDoc();
      deliver(
        build,
        wireChanges(srv.log),
        collected ? srv.minVV() : InitialVersionVector,
      );
      a.cursor = srv.log.length;
      deliver(
        a.doc,
        [],
        snapshotVector(srv),
        converter.snapshotToBytes(build.getRootObject(), new Map()),
      );
      expect(json(a)).toBe('["b","c","a"]');

      sync(srv, true, a, b, c, a, b, c, a, b, c);
      for (const x of [a, b, c]) {
        expect(json(x)).toBe('["b","c","a"]');
        expect(x.doc.getGarbageLen(), `garbage of ${x.id}`).toBe(0);
      }
    }
  });
});

// snapshotVector returns the vector a snapshot of the whole log carries.
function snapshotVector(srv: AdvServer): VersionVector {
  const vector = new VersionVector(new Map());
  for (const change of srv.log) {
    for (const [actor, lamport] of change.getID().getVersionVector()) {
      if (lamport > (vector.get(actor) ?? 0n)) {
        vector.set(actor, lamport);
      }
    }
  }
  return vector;
}
