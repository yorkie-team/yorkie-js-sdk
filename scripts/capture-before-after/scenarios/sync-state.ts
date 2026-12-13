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

// The scripted document after a push the server acknowledged, then two local
// changes it has not seen yet: History shows both pushed and pending changes.
import { buildRoadmap, onRelay } from '../roadmap';

// `buildRoadmap` plays the ack of a push, so its changes read as pushed.
const doc = buildRoadmap();
doc.update((root: any) => {
  root.todos.push('Review the timeline');
}, 'add a todo');
doc.update((root: any) => {
  root.settings.theme = 'dark';
}, 'switch to dark');

// A real server would also have handed out a server seq by now.
onRelay('doc::checkpoint', (m) => ({ ...m, serverSeq: '12' }));
