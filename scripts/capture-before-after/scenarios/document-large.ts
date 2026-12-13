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

// A document too big to read row by row: a 300-key object, a Tree 12 levels
// deep, a ~200 KB Text and a Tree of 5,001 nodes. `window.__docLarge.edit(k)`
// sets `seq` to k and inserts one character into the Text, for timing a
// change while a big value is selected.
import yorkie from '@yorkie-js/sdk';

const hex = (n: number) => n.toString(16).padStart(24, '0');

const doc = new yorkie.Document<any, any>('docs/large', {
  enableDevtools: true,
});
(doc as any).setActor(hex(0xa11ce));

doc.update((root: any) => {
  root.seq = 0;
  root.settings = { theme: 'dark', collaborators: { max: 8, invite: true } };
  root.users = {};
  for (let i = 0; i < 300; i++) {
    root.users[`user-${String(i).padStart(3, '0')}`] = {
      name: `User ${i}`,
      role: i % 7 ? 'viewer' : 'editor',
    };
  }
  let node: any = { type: 'text', value: 'needle' };
  for (let d = 0; d < 12; d++) {
    node = { type: d % 2 ? 'section' : 'div', children: [node] };
  }
  const paras = Array.from({ length: 40 }, (_, i) => ({
    type: 'p',
    children: [{ type: 'text', value: `para ${i}` }],
  }));
  root.content = new yorkie.Tree({
    type: 'doc',
    children: [...paras.slice(0, 25), node, ...paras.slice(25)],
  });
  root.text = new yorkie.Text();
}, 'init');

// ~200 KB in 2,000 edits of 100 characters, in 20 changes.
const chunk = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do '
  .repeat(2)
  .slice(0, 100);
for (let c = 0; c < 20; c++) {
  doc.update((root: any) => {
    for (let i = 0; i < 100; i++) {
      const len = root.text.length;
      root.text.edit(len, len, chunk);
    }
  }, 'text');
}

// 2,500 paragraphs of one text node each: 5,001 nodes.
doc.update((root: any) => {
  const children = [];
  for (let i = 0; i < 2500; i++) {
    children.push({
      type: 'p',
      children: [{ type: 'text', value: `para ${i}` }],
    });
  }
  root.tree = new yorkie.Tree({ type: 'doc', children });
}, 'tree');

doc.update((root: any) => {
  root.seq = 1;
  root.settings.collaborators.max = 10;
}, 'mark');

(window as any).__docLarge = {
  edit: (k: number) =>
    doc.update((root: any) => {
      root.seq = k;
      root.text.edit(0, 0, 'x');
    }, 'edit'),
};
