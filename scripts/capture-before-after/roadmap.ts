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

// The document most scenarios start from: one of each CRDT type, a handful of
// local changes, and two peers whose presence arrives with the full sync.
// `@yorkie-js/sdk` is the SDK of the `--root` checkout being shot.
import yorkie, { DocEventType, DocStatus } from '@yorkie-js/sdk';

const hex = (n: number) => n.toString(16).padStart(24, '0');

export const peers = [
  {
    clientID: hex(0xb0b),
    presence: { name: 'Bob', color: '#30a46c', cursor: { x: 10, y: 20 } },
  },
  {
    clientID: hex(0xca201),
    presence: { name: 'Carol', color: '#0090ff', selection: [3, 9] },
  },
];

/**
 * `onRelay` rewrites every SDK message of type `msg` before the panel sees it.
 */
export function onRelay(msg: string, rewrite: (message: any) => any) {
  window.__captureRelays = window.__captureRelays || [];
  window.__captureRelays.push((m) => (m.msg === msg ? rewrite(m) : m));
}

/**
 * `buildRoadmap` creates the scripted document with devtools enabled and
 * splices the peers' presence into the full sync the panel receives.
 */
export function buildRoadmap() {
  const doc = new yorkie.Document<any, any>('docs/product-roadmap-2026', {
    enableDevtools: true,
  });
  (doc as any).setActor(hex(0xa11ce));
  // NOTE(hackerwins): Attaching records the `status-changed` that carries the
  // actor, as a real attach does, so the panel can tell which client is the
  // inspected one.
  (doc as any).applyStatus(DocStatus.Attached);
  doc.update((root: any, p: any) => {
    root.title = new yorkie.Text();
    root.title.edit(0, 0, 'Product roadmap 2026');
    root.views = new yorkie.Counter(0);
    root.todos = ['Ship devtools theme', 'Fix tree selection'];
    root.settings = {
      theme: 'light',
      fontSize: 14,
      collaborators: { max: 8, guests: false },
    };
    p.set({ name: 'Alice', color: '#e5484d', cursor: { x: 120, y: 48 } });
  }, 'init');
  doc.update((root: any) => {
    root.content = new yorkie.Tree({
      type: 'doc',
      children: [
        { type: 'p', children: [{ type: 'text', value: 'Hello world' }] },
        {
          type: 'p',
          children: [
            {
              type: 'text',
              value: 'Second paragraph with a long line to show wrapping',
            },
          ],
        },
      ],
    });
  }, 'add tree');
  for (let i = 0; i < 6; i++) {
    doc.update((root: any) => root.views.increase(1), 'view');
  }
  doc.update((root: any) => {
    root.title.edit(0, 7, 'Platform');
    root.todos.push('Write release notes with a long label that overflows');
  });
  doc.update((root: any) => {
    root.content.edit(6, 6, { type: 'text', value: ' there,' });
  });
  doc.update((root: any, p: any) => {
    root.settings.theme = 'dark';
    p.set({ cursor: { x: 300, y: 96 } });
  });

  onRelay('doc::sync::full', (m) => {
    const events = [...m.events];
    const remote = (type: string, value: unknown) => [
      { type, source: 'remote', value },
    ];
    events.splice(1, 0, remote(DocEventType.Watched, peers[0]));
    events.splice(3, 0, remote(DocEventType.Watched, peers[1]));
    events.push(
      remote(DocEventType.PresenceChanged, {
        clientID: peers[0].clientID,
        presence: { ...peers[0].presence, cursor: { x: 44, y: 70 } },
      }),
    );
    return { ...m, events };
  });
  // NOTE(hackerwins): The capture never reaches a server, so the ack a push
  // would get is played here; without it every change reads as pending.
  const pack = doc.createChangePack();
  roadmapChanges = pack.getChanges();
  (doc as any).acknowledgePushedChanges(pack);
  return doc;
}

/**
 * `roadmapChanges` holds the changes `buildRoadmap` made, as a push would
 * have sent them, so a scenario can hand them to a peer after the ack.
 */
export let roadmapChanges: Array<any> = [];
