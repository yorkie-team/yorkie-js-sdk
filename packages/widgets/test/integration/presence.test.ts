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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client, Document, type Indexable } from '@yorkie-js/sdk';
import '../../src/index';
import {
  presenceIdentityKey,
  resetIdentityForTest,
  type PresenceUpdate,
} from '../../src/presence';
import { readPeer } from '../../src/presence/model';
import { palette } from '../../src/presence/names';

const rpcAddr = process.env.TEST_RPC_ADDR || 'http://127.0.0.1:8080';

/**
 * `waitFor` polls until `check` passes.
 */
async function waitFor(check: () => boolean, timeout = 20000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

type Element = HTMLElement & {
  session?: { doc?: Document<Indexable> };
  sendPresence: (update: PresenceUpdate) => void;
};

/**
 * `mount` adds a presence strip for `documentKey` as a visitor named
 * `name`: each element reads the identity stored when it is created.
 */
function mount(
  documentKey: string,
  name: string,
  color: string,
  attrs: Record<string, string> = {},
): Element {
  localStorage.setItem(presenceIdentityKey, JSON.stringify({ name, color }));
  resetIdentityForTest();
  const node = document.createElement('yorkie-presence') as unknown as Element;
  node.setAttribute('rpc-addr', rpcAddr);
  node.setAttribute('document-key', documentKey);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  document.body.append(node);
  return node;
}

/**
 * `freshKey` is a document key no other run has used.
 */
function freshKey(id: string): string {
  return `presence-el-${id}-${Date.now()}`.replace(/[^\w.-]/g, '-');
}

const root = (node: HTMLElement) => node.shadowRoot!;
const phase = (node: HTMLElement) =>
  root(node).querySelector('.w')!.getAttribute('data-phase');
const sr = (node: HTMLElement) =>
  root(node).querySelector('[data-sr="here"]')!.textContent ?? '';
const names = (node: HTMLElement) =>
  [...root(node).querySelectorAll('.avatar')].map((a) =>
    a.getAttribute('title'),
  );
const doc = (node: Element) => node.session!.doc!;
const selfId = (node: Element) => doc(node).getChangeID().getActorID();

/**
 * `cursorOf` reads `from`'s cursor as `at` sees it, through `readPeer`.
 */
function cursorOf(at: Element, from: Element) {
  const entry = doc(at)
    .getPresences()
    .find((p) => p.clientID === selfId(from));
  return entry ? readPeer(entry.presence)?.cursor : undefined;
}

describe('<yorkie-presence> against a server', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    document.body.replaceChildren();
    resetIdentityForTest();
  });

  it('shows two visitors to each other and carries a cursor', async ({
    task,
  }) => {
    const key = freshKey(task.id);
    const a = mount(key, 'Amber Otter', palette[0].color);
    const b = mount(key, 'Brisk Heron', palette[4].color);
    await waitFor(() => phase(a) === 'live' && phase(b) === 'live');
    await waitFor(
      () =>
        sr(a).startsWith('You and 1 other are here.') &&
        sr(b).startsWith('You and 1 other are here.'),
    );
    expect(names(a)).toEqual(['Amber Otter (you)', 'Brisk Heron']);
    expect(names(b)).toEqual(['Brisk Heron (you)', 'Amber Otter']);
    expect(sr(a)).toBe('You and 1 other are here. Brisk Heron.');
    // Nothing but presence is ever written.
    expect(doc(a).getRoot().toJSON!()).toBe('{}');

    a.sendPresence({ cursor: { x: 1234, y: 5678 } });
    await waitFor(() => cursorOf(b, a)?.x === 1234);
    expect(cursorOf(b, a)).toEqual({ x: 1234, y: 5678 });

    a.sendPresence({ cursor: null });
    await waitFor(() => cursorOf(b, a) === null);

    // Leaving drops the visitor from the other's count.
    a.remove();
    await waitFor(() => sr(b) === 'You are the only one here.', 30000);
    expect(names(b)).toEqual(['Brisk Heron (you)']);
  });

  it('stops sending the cursor under Quiet', async ({ task }) => {
    const key = freshKey(task.id);
    const a = mount(key, 'Calm Lynx', palette[1].color, { cursors: '' });
    const b = mount(key, 'Deft Crane', palette[2].color);
    await waitFor(() => phase(a) === 'live' && phase(b) === 'live');
    await waitFor(() => sr(b).startsWith('You and 1 other'));

    a.sendPresence({ cursor: { x: 100, y: 200 } });
    await waitFor(() => cursorOf(b, a)?.x === 100);

    root(a).querySelector<HTMLButtonElement>('[data-tool="quiet"]')!.click();
    await waitFor(() => cursorOf(b, a) === null);

    a.sendPresence({ cursor: { x: 300, y: 400 }, ink: { points: [1, 2] } });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(cursorOf(b, a)).toBeNull();
    const seen = doc(b)
      .getPresences()
      .find((p) => p.clientID === selfId(a))!.presence;
    expect(readPeer(seen)?.ink).toBeNull();
  });

  it('renders a hostile presence without breaking', async ({ task }) => {
    const key = freshKey(task.id);
    const b = mount(key, 'Eager Wren', palette[3].color);
    await waitFor(() => phase(b) === 'live');

    const client = new Client({ rpcAddr });
    await client.activate();
    const raw = new Document<Indexable, Indexable>(key);
    try {
      await client.attach(raw, {
        initialPresence: {
          name: '‮' + 'x'.repeat(5000),
          color: 'expression(alert(1))',
          cursor: { x: 'NaN', y: Infinity },
          ink: { points: new Array(5001).fill(7) },
        },
      });
      await waitFor(() => sr(b).startsWith('You and 1 other'));
      const dots = root(b).querySelectorAll<HTMLElement>('.avatar');
      expect(dots).toHaveLength(2);
      expect(dots[1].title.length).toBeLessThanOrEqual(40);
      expect(dots[1].title).not.toContain('‮');
      expect(
        palette.some((p) => p.color === dots[1].style.getPropertyValue('--c')),
      ).toBe(true);

      // A garbage update keeps the strip rendering.
      raw.update((_, p) => p.set({ name: 42, cursor: [1, 2], ink: 'x' }));
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(sr(b)).toMatch(/^You and 1 other are here\./);
      expect(root(b).querySelectorAll('.avatar')).toHaveLength(2);
    } finally {
      await client.deactivate();
    }
  });
});
