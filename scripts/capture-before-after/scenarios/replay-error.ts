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

// A remote change the panel cannot read, spliced into the full sync, so the
// replay throws midway through the history.
import { DocEventType } from '@yorkie-js/sdk';
import { buildRoadmap, onRelay } from '../roadmap';

buildRoadmap();
onRelay('doc::sync::full', (m) => {
  const events = [...m.events];
  events.splice(4, 0, [
    {
      type: DocEventType.RemoteChange,
      source: 'remote',
      value: [],
      rawChange: { id: 'bogus', operations: [{ bad: true }] },
    },
  ]);
  return { ...m, events };
});
