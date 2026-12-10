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
import { afterEach, describe, expect, it } from 'vitest';
import { Client, DocEventType, Document } from '@yorkie-js/sdk';
import '../../src/index';
import { addComment, CommentsRoot } from '../../src/thread';

const rpcAddr = process.env.TEST_RPC_ADDR || 'http://127.0.0.1:8080';

/**
 * `waitFor` polls until `check` passes.
 */
async function waitFor(check: () => boolean, timeout = 15000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * `mount` adds a widget for `documentKey` to the page.
 */
function mount(documentKey: string): ShadowRoot {
  const node = document.createElement('yorkie-comments') as HTMLElement;
  node.setAttribute('rpc-addr', rpcAddr);
  node.setAttribute('document-key', documentKey);
  document.body.append(node);
  return node.shadowRoot!;
}

const rows = (root: ShadowRoot) => [...root.querySelectorAll('.row')];

describe('<yorkie-comments> on two pages', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('shows a comment and a reaction from the other reader', async ({
    task,
  }) => {
    const key = `comments-el-${task.id}-${Date.now()}`.replace(/[^\w.-]/g, '-');
    const a = mount(key);
    const b = mount(key);
    const phase = (root: ShadowRoot) =>
      root.querySelector('.w')!.getAttribute('data-phase');
    await waitFor(() => phase(a) === 'live' && phase(b) === 'live');
    expect(b.querySelector('.notice')!.textContent).toContain(
      'No comments yet',
    );

    (a.querySelector('#name') as HTMLInputElement).value = 'mina';
    const body = a.querySelector('#body') as HTMLTextAreaElement;
    body.value = '<img src=x onerror=alert(1)> Does this hold for Tree edits?';
    body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }),
    );

    // The author's row shows at once, pending, then settles.
    // Rendered in a microtask, before any push can answer.
    await Promise.resolve();
    expect(rows(a)).toHaveLength(1);
    expect(rows(a)[0].className).toBe('row pending');
    expect(body.value).toBe('');
    await waitFor(() => !rows(a)[0].classList.contains('pending'));
    // Once synced, the author's row gets the same arrival moment.
    expect(rows(a)[0].classList.contains('arrived')).toBe(true);

    await waitFor(() => rows(b).length === 1);
    const row = rows(b)[0];
    expect(row.querySelector('.who')!.textContent).toBe('mina');
    expect(row.querySelector('.body')!.textContent).toBe(
      '<img src=x onerror=alert(1)> Does this hold for Tree edits?',
    );
    expect(row.querySelector('img')).toBeNull();
    expect(row.classList.contains('arrived')).toBe(true);

    const chip = row.querySelector('.chip') as HTMLButtonElement;
    expect(chip.hidden).toBe(true);
    chip.click();
    await waitFor(() => {
      const theirs = rows(a)[0].querySelector('.chip') as HTMLButtonElement;
      return !theirs.hidden && theirs.textContent!.includes('1');
    });
    // Both widgets share this browser's identity, so both mark it as own.
    expect(chip.getAttribute('aria-pressed')).toBe('true');
  });

  it('opens the board when a second reader or a comment arrives', async ({
    task,
  }) => {
    const key = `comments-el-${task.id}-${Date.now()}`.replace(/[^\w.-]/g, '-');
    const strip = (root: ShadowRoot) =>
      root.querySelector('.w')!.getAttribute('data-strip');
    const sr = (root: ShadowRoot, kind: string) =>
      root.querySelector(`[data-sr="${kind}"]`)!.textContent;
    const a = mount(key);
    await waitFor(
      () =>
        a.querySelector('.w')!.getAttribute('data-phase') === 'live' &&
        sr(a, 'readers') === '1 reading now.',
    );
    // Alone with no comments: quiet, with the counts still in the SR text.
    expect(strip(a)).toBe('quiet');
    expect(sr(a, 'comments')).toBe('0 comments.');

    const b = mount(key);
    await waitFor(() => sr(a, 'readers') === '2 reading now.');
    expect(strip(a)).toBe('full');
    await waitFor(() => strip(b) === 'full');

    // It stays open when the other reader leaves (the server's count can
    // take a while to drop, so set it the way a presence event would).
    b.host.remove();
    (
      a.host as unknown as { setCount: (kind: string, n: number) => void }
    ).setCount('readers', 1);
    expect(sr(a, 'readers')).toBe('1 reading now.');
    expect(strip(a)).toBe('full');

    // On another thread, alone again, it folds; the first comment opens it.
    (a.host as HTMLElement).setAttribute('document-key', `${key}-next`);
    expect(strip(a)).toBe('quiet');
    await waitFor(
      () => a.querySelector('.w')!.getAttribute('data-phase') === 'live',
    );
    const body = a.querySelector('#body') as HTMLTextAreaElement;
    body.value = 'First';
    body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }),
    );
    await waitFor(() => strip(a) === 'full');
    expect(sr(a, 'comments')).toBe('1 comment.');
  });

  it('caps how far a bulk write widens an open thread', async ({ task }) => {
    const key = `comments-el-${task.id}-${Date.now()}`.replace(/[^\w.-]/g, '-');
    const root = mount(key);
    await waitFor(
      () => root.querySelector('.w')!.getAttribute('data-phase') === 'live',
    );
    const client = new Client({ rpcAddr });
    await client.activate();
    const doc = new Document<CommentsRoot>(key);
    await client.attach(doc);
    doc.update((r) => {
      for (let i = 1; i <= 250; i++) {
        addComment(r, {
          id: `bulk-${i}`,
          author: { id: 'seed', name: 'seed' },
          body: `bulk ${i}`,
          createdAt: Date.now() + i,
        });
      }
    });
    await client.sync();
    await client.deactivate();

    const older = root.querySelector('.older') as HTMLButtonElement;
    await waitFor(() => !older.hidden);
    expect(rows(root)).toHaveLength(200);
    expect(older.textContent).toBe('Show 50 older comments');
    // The burst arrives once, on its newest row.
    const arrived = rows(root).filter((r) => r.classList.contains('arrived'));
    expect(arrived.map((r) => r.querySelector('.body')!.textContent)).toEqual([
      'bulk 250',
    ]);
  });

  it('shows the newest 50 and reveals older ones on request', async ({
    task,
  }) => {
    const key = `comments-el-${task.id}-${Date.now()}`.replace(/[^\w.-]/g, '-');
    const client = new Client({ rpcAddr });
    await client.activate();
    const doc = new Document<CommentsRoot>(key);
    await client.attach(doc);
    doc.update((root) => {
      for (let i = 1; i <= 55; i++) {
        addComment(root, {
          id: `old-${i}`,
          author: { id: 'seed', name: 'seed' },
          body: `comment ${i}`,
          createdAt: 1765375320000 + i * 1000,
        });
      }
    });
    await client.sync();
    await client.deactivate();

    const root = mount(key);
    await waitFor(() => rows(root).length === 50);
    const older = root.querySelector('.older') as HTMLButtonElement;
    expect(older.hidden).toBe(false);
    expect(older.textContent).toBe('Show 5 older comments');
    expect(rows(root)[0].querySelector('.body')!.textContent).toBe(
      'comment 55',
    );
    expect(root.querySelector('[data-sr="comments"]')!.textContent).toBe(
      '55 comments.',
    );

    older.click();
    expect(rows(root)).toHaveLength(55);
    expect(older.hidden).toBe(true);
    expect(root.activeElement).toBe(rows(root)[50]);
    expect(rows(root)[50].querySelector('.body')!.textContent).toBe(
      'comment 5',
    );
  });

  it('removes a deleted row without moving the rows below it', async ({
    task,
  }) => {
    const key = `comments-el-${task.id}-${Date.now()}`.replace(/[^\w.-]/g, '-');
    const a = mount(key);
    const b = mount(key);
    const phase = (root: ShadowRoot) =>
      root.querySelector('.w')!.getAttribute('data-phase');
    await waitFor(() => phase(a) === 'live' && phase(b) === 'live');
    const text = (row: Element) => row.querySelector('.body')!.textContent;
    const body = a.querySelector('#body') as HTMLTextAreaElement;
    for (const value of ['one', 'two', 'three']) {
      body.value = value;
      body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }),
      );
      await waitFor(() => rows(b).some((row) => text(row) === value));
    }
    expect(rows(b).map(text)).toEqual(['three', 'two', 'one']);

    // Moving a row (insertBefore) records a removal, and takes focus with it.
    const removed: Array<Node> = [];
    const watch = new MutationObserver((records) => {
      for (const record of records) removed.push(...record.removedNodes);
    });
    watch.observe(b.querySelector('.rows')!, { childList: true });
    await waitFor(() => rows(a).every((row) => !row.matches('.pending')));
    const del = rows(a)[0].querySelector('.del') as HTMLButtonElement;
    del.click();
    del.click();
    await waitFor(() => rows(b).length === 2);
    await new Promise((resolve) => setTimeout(resolve, 0));
    watch.disconnect();
    expect(rows(b).map(text)).toEqual(['two', 'one']);
    expect(removed.map((node) => text(node as Element))).toEqual(['three']);
  });

  it('reattaches once after an epoch mismatch and keeps unsent text', async ({
    task,
  }) => {
    const key = `comments-el-${task.id}-${Date.now()}`.replace(/[^\w.-]/g, '-');
    const root = mount(key);
    const phase = () => root.querySelector('.w')!.getAttribute('data-phase');
    await waitFor(() => phase() === 'live');
    type Live = { client: Client; doc: Document<CommentsRoot> };
    const current = () => (root.host as unknown as { session?: Live }).session;
    // The sync loop publishes this when the server compacted the thread.
    const mismatch = () =>
      current()!.doc.publish([
        { type: DocEventType.EpochMismatch, value: { method: 'PushPull' } },
      ]);

    const body = root.querySelector('#body') as HTMLTextAreaElement;
    body.value = 'Sent as the thread was compacted';
    body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }),
    );
    expect(body.value).toBe('');
    const first = current()!;
    mismatch();
    await waitFor(() => body.value === 'Sent as the thread was compacted');
    expect(root.querySelector('.error')!.textContent).toContain(
      'back in the box',
    );
    expect(root.querySelector('[data-status]')!.textContent).toBe(
      'The thread changed on the server. Reconnecting.',
    );
    await waitFor(() => phase() === 'live' && !first.client.isActive());
    expect(current()).not.toBe(first);

    // Whether the fresh session has synced yet is up to the network, so read
    // the flag right before the event (the handler runs in a microtask, so
    // nothing can flip it in between) and check the path it decides.
    type Recovering = Live & { recovered: boolean };
    let second = current()! as Recovering;
    for (let i = 0; i < 3 && !second.recovered; i++) {
      // A sync went through: the widget reconnects again, and that newer
      // session has not synced when the next mismatch arrives.
      mismatch();
      await waitFor(() => phase() === 'live' && current() !== second);
      second = current()! as Recovering;
    }
    expect(second.recovered).toBe(true);
    // A recovered session hit again before syncing: no automatic reconnect,
    // the board offers "Try again" and the notice only explains.
    mismatch();
    await waitFor(() => phase() === 'error');
    expect(root.querySelector('.notice')!.textContent).toBe(
      'Couldn’t load comments. The thread changed on the server.',
    );
    expect(root.querySelector('.notice button')).toBeNull();
    (root.querySelector('.board .again') as HTMLButtonElement).click();
    await waitFor(() => phase() === 'live');
  });

  it('follows a document-key change after connect', async ({ task }) => {
    const key = `comments-el-${task.id}-${Date.now()}`.replace(/[^\w.-]/g, '-');
    const root = mount(key);
    const phase = () => root.querySelector('.w')!.getAttribute('data-phase');
    await waitFor(() => phase() === 'live');
    const body = root.querySelector('#body') as HTMLTextAreaElement;
    body.value = 'On the first page';
    body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }),
    );
    await waitFor(
      () => rows(root).length === 1 && !rows(root)[0].matches('.pending'),
    );

    // A framework reuses the element on another route.
    (root.host as HTMLElement).setAttribute('document-key', `${key}-next`);
    expect(rows(root)).toHaveLength(0);
    await waitFor(() => phase() === 'live');
    expect(rows(root)).toHaveLength(0);
    expect(root.querySelector('.notice')!.textContent).toContain(
      'No comments yet',
    );
  });

  it('keeps keyboard focus in the row for reactions and delete', async ({
    task,
  }) => {
    const key = `comments-el-${task.id}-${Date.now()}`.replace(/[^\w.-]/g, '-');
    const root = mount(key);
    await waitFor(
      () => root.querySelector('.w')!.getAttribute('data-phase') === 'live',
    );
    const body = root.querySelector('#body') as HTMLTextAreaElement;
    body.value = 'Focus check';
    body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }),
    );
    // Rendered in a microtask: Delete waits until the server has the row.
    await Promise.resolve();
    const row = rows(root)[0];
    expect(row.classList.contains('pending')).toBe(true);
    expect(row.querySelector('.del')).toBeNull();
    await waitFor(() => !row.classList.contains('pending'));
    expect(row.querySelector('.del')).not.toBeNull();
    const add = row.querySelector('.add') as HTMLButtonElement;
    const first = row.querySelector('.chip') as HTMLButtonElement;
    const status = root.querySelector('[data-status]')!;
    const rx = row.querySelector('.rx') as HTMLElement;
    // With no reactions, add leads the time line and the reactions line
    // takes no room.
    expect(add.parentElement!.className).toBe('line');
    expect(rx.hidden).toBe(true);

    // Opening the picker moves focus to the first choice; Escape returns it.
    add.click();
    expect(add.parentElement).toBe(rx);
    expect(rx.hidden).toBe(false);
    expect(add.getAttribute('aria-expanded')).toBe('true');
    expect(add.getAttribute('aria-controls')).toBe(
      row.querySelector('.rx')!.id,
    );
    expect(root.activeElement).toBe(first);
    first.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(add.getAttribute('aria-expanded')).toBe('false');
    expect(root.activeElement).toBe(add);
    expect(add.parentElement!.className).toBe('line');

    // Un-reacting the only reaction moves focus to add before the chip hides.
    add.click();
    first.click();
    await waitFor(() => !first.hidden && first.textContent!.includes('1'));
    first.focus();
    first.click();
    await waitFor(() => first.hidden);
    expect(root.activeElement).toBe(add);

    // Delete arms, announces, and disarms on blur.
    const del = row.querySelector('.del') as HTMLButtonElement;
    del.focus();
    del.click();
    expect(del.hasAttribute('data-armed')).toBe(true);
    expect(status.textContent).toBe('Press again to delete.');
    del.blur();
    expect(del.hasAttribute('data-armed')).toBe(false);
    del.click();
    del.click();
    await waitFor(() => rows(root).length === 0);
    expect(status.textContent).toBe('Comment deleted.');
  });
});
