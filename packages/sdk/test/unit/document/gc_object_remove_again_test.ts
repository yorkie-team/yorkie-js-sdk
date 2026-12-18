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

// Ported to Go as pkg/document/gc_object_remove_again_test.go: deleting an
// object key a second time, after a peer collected the first removal, must not
// wedge that peer.

import { describe, it, expect } from 'vitest';
import { Change } from '@yorkie-js/sdk/src/document/change/change';
import { CRDTObject } from '@yorkie-js/sdk/src/document/crdt/object';
import { RemoveOperation } from '@yorkie-js/sdk/src/document/operation/remove_operation';
import { SetOperation } from '@yorkie-js/sdk/src/document/operation/set_operation';
import { TimeTicket } from '@yorkie-js/sdk/src/document/time/ticket';
import {
  AdvClient,
  AdvServer,
  newAdvClients,
} from '@yorkie-js/sdk/test/helper/adv_sync';

type Doc = { o: { z?: number; x?: number } };
type Client = AdvClient<Doc>;

function syncAll(srv: AdvServer, rounds: number, ...cs: Array<Client>): void {
  for (let i = 0; i < rounds; i++) {
    for (const c of cs) {
      srv.sync(c, true);
    }
  }
}

// removeAgainWindow leaves A's removal of `o.z` collected on B and seen, but
// not yet collected, on A: B has reported a vector that covers the removal,
// and no reply has handed A one yet.
function removeAgainWindow(): {
  srv: AdvServer;
  a: Client;
  b: Client;
  oCreatedAt: TimeTicket;
  zCreatedAt: TimeTicket;
} {
  const srv = new AdvServer();
  const [a, b] = newAdvClients<Doc>(2);
  a.doc.update((r) => {
    r.o = { z: 1 };
  });
  syncAll(srv, 1, a, b);
  const o = a.doc.getRootObject().get('o') as CRDTObject;
  const oCreatedAt = o.getCreatedAt();
  const zCreatedAt = o.get('z')!.getCreatedAt();

  a.doc.update((r) => {
    delete r.o.z;
  });
  srv.sync(a, true);
  syncAll(srv, 2, b);
  expect(a.doc.getGarbageLen(), 'A holds the tombstone').toBe(1);
  expect(b.doc.getGarbageLen(), 'B collected the tombstone').toBe(0);

  return { srv, a, b, oCreatedAt, zCreatedAt };
}

describe('Removing an object key again after a peer collected it', () => {
  it('emits no removal for a removed key', () => {
    const { srv, a, b } = removeAgainWindow();

    a.doc.update((r) => {
      delete r.o.z;
      r.o.x = 1;
    });
    const changes = a.doc.createChangePack().getChanges();
    expect(changes).toHaveLength(1);
    expect(changes[0].getOperations()).toHaveLength(1);
    expect(changes[0].getOperations()[0]).toBeInstanceOf(SetOperation);

    syncAll(srv, 3, a, b);
    expect(a.doc.toSortedJSON()).toBe('{"o":{"x":1}}');
    expect(b.doc.toSortedJSON()).toBe('{"o":{"x":1}}');
  });

  // Clients up to v0.7.33 named the removed key again, and their changes stay
  // on the servers: every replica must take them.
  it("takes an older client's removal of a collected member as a no-op", () => {
    const { srv, a, b, oCreatedAt, zCreatedAt } = removeAgainWindow();

    a.doc.update((r) => {
      r.o.x = 1;
    });
    const r = srv.request(a);
    const last = srv.log.length - 1;
    const stored = srv.log[last];
    srv.log[last] = Change.create({
      id: stored.getID(),
      operations: [
        RemoveOperation.create(
          oCreatedAt,
          zCreatedAt,
          stored.getID().createTimeTicket(0),
        ),
        ...stored.getOperations(),
      ],
      presenceChange: stored.getPresenceChange(),
      message: stored.getMessage(),
    });
    srv.reply(r, true);

    srv.sync(b, true);
    syncAll(srv, 3, a, b);
    expect(a.doc.toSortedJSON()).toBe('{"o":{"x":1}}');
    expect(b.doc.toSortedJSON()).toBe('{"o":{"x":1}}');
    expect(a.doc.getGarbageLen()).toBe(0);
  });
});
