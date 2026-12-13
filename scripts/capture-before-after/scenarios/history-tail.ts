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

// A document with 700 changes. `window.__history.append(n, ms)` appends `n`
// more at `ms` intervals and resolves with when each one reached the
// Document tree, so a steps module can time History following the tail.
import yorkie from '@yorkie-js/sdk';

declare global {
  interface Window {
    __history: any;
  }
}

const Seed = 700;

const readSeq = (): number | undefined => {
  for (const el of document.querySelectorAll('.tree-item')) {
    const t = (el.textContent || '').replace(/\u00a0/g, ' ');
    if (t.startsWith('seq')) {
      return Number(el.querySelector('.tree-value')?.textContent);
    }
  }
  return undefined;
};

const longtasks: Array<{ start: number; dur: number }> = [];
try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      longtasks.push({ start: e.startTime, dur: e.duration });
    }
  }).observe({ type: 'longtask', buffered: true });
} catch {
  // NOTE(hackerwins): Long tasks are not observable everywhere; the latency
  // numbers still are.
}

const doc = new yorkie.Document<any, any>('docs/history-tail', {
  enableDevtools: true,
});
(doc as any).setActor('000000000000000000a11ce0');
doc.update((root: any, p: any) => {
  root.seq = 0;
  root.title = new yorkie.Text();
  root.views = new yorkie.Counter(0);
  root.items = [];
  p.set({ name: 'Alice', cursor: { x: 0, y: 0 } });
}, 'init');

let seq = 0;
const one = (message: string) => {
  const s = ++seq;
  doc.update((root: any, p: any) => {
    root.seq = s;
    if (s % 3 === 0) root.title.edit(0, 0, `w${s} `);
    else if (s % 3 === 1) root.views.increase(1);
    else {
      if (root.items.length >= 5) root.items.delete(0);
      root.items.push(`item ${s}`);
    }
    if (s % 10 === 0) p.set({ cursor: { x: s, y: s } });
  }, message);
};
for (let i = 0; i < Seed; i++) one(`seed ${i + 1}`);

window.__history = {
  seed: Seed,
  longtasks,
  readSeq,
  append: (count: number, intervalMs: number) =>
    new Promise((resolve) => {
      const sentAt: Array<number> = [];
      const doneAt: Array<number> = [];
      const base = seq;
      const finish = (timeout: boolean) => {
        mo.disconnect();
        resolve({ sentAt, doneAt, endAt: performance.now(), timeout });
      };
      const mo = new MutationObserver(() => {
        const v = readSeq();
        if (v === undefined) return;
        for (let k = base + 1; k <= v; k++) {
          if (doneAt[k - base - 1] === undefined && sentAt[k - base - 1]) {
            doneAt[k - base - 1] = performance.now();
          }
        }
        if (v === base + count) finish(false);
      });
      mo.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
      let k = 0;
      const tick = () => {
        sentAt[k] = performance.now();
        one(`append ${k + 1}`);
        k++;
        if (k < count) setTimeout(tick, intervalMs);
      };
      tick();
      setTimeout(() => finish(true), 60000);
    }),
};
