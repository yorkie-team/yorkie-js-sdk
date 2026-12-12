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

import { describe, it, assert } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { RevisionSummarySchema as PbRevisionSummarySchema } from '@yorkie-js/sdk/src/api/yorkie/v1/resources_pb';

describe('converter.toRevisionSummary', function () {
  it('carries the server_seq and epoch anchor', function () {
    const createdAt = new Date('2026-12-12T00:00:00Z');
    const revision = converter.toRevisionSummary(
      create(PbRevisionSummarySchema, {
        id: 'rev-1',
        label: 'v1',
        description: 'first',
        snapshot: '{"counter":1}',
        createdAt: timestampFromDate(createdAt),
        serverSeq: 42n,
        epoch: 3n,
      }),
    );

    assert.equal(revision.id, 'rev-1');
    assert.equal(revision.label, 'v1');
    assert.equal(revision.description, 'first');
    assert.equal(revision.snapshot, '{"counter":1}');
    assert.equal(revision.createdAt.getTime(), createdAt.getTime());
    assert.equal(revision.serverSeq, 42n);
    assert.equal(revision.epoch, 3n);
  });

  it('keeps int64 values beyond Number.MAX_SAFE_INTEGER exact', function () {
    const big = BigInt(Number.MAX_SAFE_INTEGER) + 2n;
    const revision = converter.toRevisionSummary(
      create(PbRevisionSummarySchema, { serverSeq: big, epoch: big }),
    );

    assert.equal(revision.serverSeq, big);
    assert.equal(revision.epoch, big);
  });

  // A server older than v0.7.32 does not send the fields, so a revision it
  // returns decodes with both at the proto default.
  it('defaults the anchor to 0n when the server omits it', function () {
    const revision = converter.toRevisionSummary(
      create(PbRevisionSummarySchema, { id: 'rev-old' }),
    );

    assert.equal(typeof revision.serverSeq, 'bigint');
    assert.equal(revision.serverSeq, 0n);
    assert.equal(revision.epoch, 0n);
  });
});
