/*
 * Copyright 2025 The Yorkie Authors. All rights reserved.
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
 * `RevisionSummary` represents a document revision for version management.
 * It stores a snapshot of document content at a specific point in time,
 * enabling features like rollback, audit, and version history tracking.
 */
export interface RevisionSummary {
  /**
   * `id` is the unique identifier of the revision.
   */
  id: string;

  /**
   * `label` is a user-friendly name for this revision.
   */
  label: string;

  /**
   * `description` is a detailed explanation of this revision.
   */
  description: string;

  /**
   * `snapshot` is the serialized document content in YSON format at this revision point.
   *
   * Use `YSON.parse()` to convert this string to a typed JavaScript object:
   *
   * ```javascript
   * import { YSON } from 'yorkie-js-sdk';
   * const snapshot = YSON.parse(revision.snapshot);
   * ```
   */
  snapshot: string;

  /**
   * `createdAt` is the time when this revision was created.
   */
  createdAt: Date;

  /**
   * `serverSeq` is the server sequence of the last change the document had
   * when this revision was taken. Together with `epoch`, it anchors the
   * revision in the document's change history: changes after this revision
   * are those with a larger `serverSeq` within the same `epoch`.
   *
   * It is `0n` for revisions created by a server older than v0.7.32, which
   * did not record the anchor.
   */
  serverSeq: bigint;

  /**
   * `epoch` is the document's compaction epoch when this revision was taken.
   * A `serverSeq` is only meaningful within its epoch: once the document is
   * compacted, the epoch changes and the history before it is gone.
   *
   * It is `0n` for revisions created by a server older than v0.7.32.
   */
  epoch: bigint;
}
