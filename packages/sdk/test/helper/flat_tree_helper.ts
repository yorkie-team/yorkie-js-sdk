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

import { Document } from '@yorkie-js/sdk/src/document/document';
import { ChangePack } from '@yorkie-js/sdk/src/document/change/change_pack';
import { Checkpoint } from '@yorkie-js/sdk/src/document/change/checkpoint';
import { InitialVersionVector } from '@yorkie-js/sdk/src/document/time/version_vector';
import { converter } from '@yorkie-js/sdk/src/api/converter';

/**
 * `wire` sends a change pack through the protobuf converter, as the server
 * would carry it.
 */
function wire(pack: ChangePack<any>): ChangePack<any> {
  return converter.fromChangePack(converter.toChangePack(pack));
}

/**
 * `syncFlat` exchanges the pending local changes of two in-process
 * documents through the protobuf converter, mimicking a server round trip
 * (no GC: an empty version vector).
 */
export function syncFlat<T>(d1: Document<T>, d2: Document<T>): void {
  const p1 = wire(d1.createChangePack());
  const p2 = wire(d2.createChangePack());
  const deliver = (to: Document<T>, pack: ChangePack<any>) =>
    to.applyChangePack(
      ChangePack.create(
        pack.getDocumentKey(),
        Checkpoint.of(0n, 0),
        false,
        pack.getChanges(),
        InitialVersionVector,
      ),
    );
  deliver(d2, p1);
  deliver(d1, p2);
  const ack = (pack: ChangePack<any>) => {
    const changes = pack.getChanges();
    const lastSeq = changes.length
      ? changes[changes.length - 1].getID().getClientSeq()
      : 0;
    return ChangePack.create(
      pack.getDocumentKey(),
      Checkpoint.of(0n, lastSeq),
      false,
      [],
      InitialVersionVector,
    );
  };
  d1.applyChangePack(ack(p1));
  d2.applyChangePack(ack(p2));
}
