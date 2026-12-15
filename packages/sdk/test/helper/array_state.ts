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

// Helpers for tests that compare one array document slot by slot across
// replicas.

import { expect } from 'vitest';
import { Change } from '@yorkie-js/sdk/src/document/change/change';
import { ChangePack } from '@yorkie-js/sdk/src/document/change/change_pack';
import { Checkpoint } from '@yorkie-js/sdk/src/document/change/checkpoint';
import { CRDTArray } from '@yorkie-js/sdk/src/document/crdt/array';
import { Document } from '@yorkie-js/sdk/src/document/document';
import { JSONArray } from '@yorkie-js/sdk/src/document/json/array';
import { Operation } from '@yorkie-js/sdk/src/document/operation/operation';
import { TimeTicket } from '@yorkie-js/sdk/src/document/time/ticket';
import { InitialVersionVector } from '@yorkie-js/sdk/src/document/time/version_vector';
import {
  AdvClient,
  AdvServer,
  wireChanges,
} from '@yorkie-js/sdk/test/helper/adv_sync';

/**
 * `Doc` is the document these helpers read.
 */
export type Doc = { arr: JSONArray<any> };
/**
 * `Client` is a replica of that document on an `AdvServer`.
 */
export type Client = AdvClient<Doc>;

/**
 * `actorOf` returns the n-th actor.
 */
export const actorOf = (n: number) => String(n).padStart(24, '0');
/**
 * `edit` runs one change on the document.
 */
export function edit(doc: Document<Doc>, fn: (r: Doc) => void): void {
  doc.update((r) => fn(r as Doc));
}

/**
 * `update` runs one change on the array.
 */
export function update(
  target: Client | Document<Doc>,
  fn: (arr: JSONArray<any>) => void,
): void {
  edit(target instanceof Document ? target : target.doc, (r) => fn(r.arr));
}

/**
 * `idAt` returns the identity of the element at the index.
 */
export function idAt(arr: JSONArray<any>, i: number): TimeTicket {
  return arr.getElementByIndex!(i)!.getID!();
}

/**
 * `json` returns the content of the array.
 */
export function json(target: Client | Document<Doc>): string {
  const doc = target instanceof Document ? target : target.doc;
  return JSON.stringify(JSON.parse(doc.toJSON()).arr);
}

/**
 * `sync` runs one PushPull per given client.
 */
export function sync(srv: AdvServer, gc: boolean, ...cs: Array<Client>): void {
  for (const c of cs) {
    srv.sync(c, gc);
  }
}

/**
 * `deliver` applies the changes, as they read off the wire, to the document.
 */
export function deliver(doc: Document<Doc>, changes: Array<Change<any>>): void {
  doc.applyChangePack(
    ChangePack.create(
      doc.getKey(),
      Checkpoint.of(0n, 0),
      false,
      wireChanges(changes),
      InitialVersionVector,
    ),
  );
}

/**
 * `crdtArr` returns the CRDT array of the document root.
 */
export function crdtArr(doc: Document<Doc>): CRDTArray {
  return doc.getRootObject().get('arr') as unknown as CRDTArray;
}

/**
 * `slots` lists every slot in order with what collection and later inserts
 * read from it: its identity, its element's, and both removals.
 */
export function slots(arr: CRDTArray): Array<string> {
  const key = (ticket?: TimeTicket) => ticket?.toIDString() ?? '-';
  return arr.getAllRGANodes().map((node) => {
    const elem = node.getElement();
    const slot = `${key(node.getPositionCreatedAt())} ${key(node.getRemovedAt())}`;
    return elem
      ? `${slot} ${key(elem.getCreatedAt())}=${elem.toJSON()} ` +
          `${key(elem.getMovedAt())} ${key(elem.getRemovedAt())}`
      : slot;
  });
}

/**
 * `expectSameState` checks that two replicas hold the same array down to its
 * slots and the size accounting, and that each clone agrees with its root.
 */
export function expectSameState(got: Document<Doc>, want: Document<Doc>): void {
  expect(json(got)).toBe(json(want));
  expect(slots(crdtArr(got))).toEqual(slots(crdtArr(want)));
  expect(got.getGarbageLen()).toBe(want.getGarbageLen());
  expect(got.getDocSize()).toEqual(want.getDocSize());
  for (const doc of [got, want]) {
    expect(doc.getRoot().toJSON!()).toBe(doc.toJSON());
  }
}

/**
 * `queued` returns the changes the document has not had acknowledged.
 */
export function queued(doc: Document<Doc>): Array<Change<any>> {
  return doc.createChangePack().getChanges();
}

/**
 * `opsOf` returns the operations of the changes.
 */
export function opsOf(changes: Array<Change<any>>): Array<Operation> {
  return changes.flatMap((change) => change.getOperations());
}
