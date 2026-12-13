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

// A peer and the inspected document exchange real changes on `todos`, then
// the SDK reports a rejected write and the local changes it dropped, followed
// by a `synced` that would otherwise sit on top of them.
import yorkie, { DocEventType } from '@yorkie-js/sdk';
import { buildRoadmap, onRelay, peers } from '../roadmap';

const doc = buildRoadmap();
const peer = new yorkie.Document<any, any>('docs/product-roadmap-2026');
(peer as any).setActor(peers[0].clientID);
(peer as any).applyChanges(doc.createChangePack().getChanges(), 'remote');
peer.update((root: any) => {
  root.todos.push('Review the timeline');
}, 'add a todo');
(doc as any).applyChanges(peer.createChangePack().getChanges(), 'remote');
doc.update((root: any) => {
  root.todos.delete(0);
}, 'remove the first todo');

const now = Date.now();
onRelay('doc::notification::full', (m) => ({
  ...m,
  notifications: [
    ...(m.notifications || []),
    {
      timestamp: now - 3000,
      event: { type: DocEventType.ConnectionChanged, value: 'connected' },
    },
    {
      timestamp: now - 2000,
      event: {
        type: DocEventType.WriteRejected,
        source: 'local',
        value: {
          code: 'ErrDocumentSizeExceedsLimit',
          reason: 'document size exceeds the limit',
          method: 'PushPull',
        },
      },
    },
    {
      timestamp: now - 1000,
      event: {
        type: DocEventType.LocalChangesDropped,
        source: 'local',
        value: { reason: 'epoch-reanchor', changes: [{}, {}] },
      },
    },
    {
      timestamp: now - 500,
      event: { type: DocEventType.SyncStatusChanged, value: 'synced' },
    },
  ],
}));
