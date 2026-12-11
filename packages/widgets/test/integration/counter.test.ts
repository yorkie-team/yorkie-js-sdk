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
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { Code, DocEventType, type Client, type Document } from '@yorkie-js/sdk';
import '../../src/index';
import { resetCountedForTest } from '../../src/views';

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
 * `mount` adds a counter for `documentKey` to the page.
 */
function mount(documentKey: string): ShadowRoot {
  const node = document.createElement('yorkie-counter') as HTMLElement;
  node.setAttribute('rpc-addr', rpcAddr);
  node.setAttribute('document-key', documentKey);
  document.body.append(node);
  return node.shadowRoot!;
}

/**
 * `freshKey` is a document key no other run has used.
 */
function freshKey(id: string): string {
  return `views-el-${id}-${Date.now()}`.replace(/[^\w.-]/g, '-');
}

const phase = (root: ShadowRoot) =>
  root.querySelector('.w')!.getAttribute('data-phase');
const sr = (root: ShadowRoot, kind: string) =>
  root.querySelector(`[data-sr="${kind}"]`)!.textContent;
const session = (root: ShadowRoot) =>
  (
    root.host as unknown as {
      session?: { client: Client; doc?: Document<unknown> };
    }
  ).session;
// The view this page counted has reached the server.
const pushed = (root: ShadowRoot) =>
  session(root)?.doc?.hasLocalChanges() === false;

describe('<yorkie-counter> against a server', () => {
  beforeEach(() => resetCountedForTest());
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('counts once per page load and key, and shows readers', async ({
    task,
  }) => {
    const key = freshKey(task.id);
    const a = mount(key);
    await waitFor(() => phase(a) === 'live' && sr(a, 'views') === '1 view.');
    await waitFor(() => sr(a, 'readers') === '1 reading now.');
    expect(
      [...a.querySelectorAll('[data-count="views"] .flap')].map(
        (flap) => flap.textContent,
      ),
    ).toEqual(['0', '1']);

    // A second counter with the same key on this page reads, not counts.
    const b = mount(key);
    await waitFor(() => phase(b) === 'live' && sr(b, 'views') === '1 view.');
    await waitFor(() => sr(a, 'readers') === '2 reading now.');
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(sr(a, 'views')).toBe('1 view.');
    expect(sr(b, 'views')).toBe('1 view.');
  });

  it('goes up live when another page loads', async ({ task }) => {
    const key = freshKey(task.id);
    const a = mount(key);
    await waitFor(() => phase(a) === 'live' && sr(a, 'views') === '1 view.');
    // Two first views racing to create the counter lose one; that is
    // accepted, so let the first land before the second page loads.
    await waitFor(() => pushed(a));

    // Another page load: its own client, with a fresh set of counted keys.
    resetCountedForTest();
    const b = mount(key);
    await waitFor(() => sr(b, 'views') === '2 views.');
    await waitFor(() => sr(a, 'views') === '2 views.');
  });

  it('reconnects once after an epoch mismatch without counting again', async ({
    task,
  }) => {
    const key = freshKey(task.id);
    const a = mount(key);
    await waitFor(() => phase(a) === 'live' && sr(a, 'views') === '1 view.');
    await waitFor(() => pushed(a));
    const first = session(a)!;
    // The sync loop publishes this when the server compacted the document.
    first.doc!.publish([
      { type: DocEventType.EpochMismatch, value: { method: 'PushPull' } },
    ]);
    await waitFor(
      () =>
        session(a) !== undefined &&
        session(a) !== first &&
        phase(a) === 'live' &&
        sr(a, 'views') === '1 view.',
    );
    await waitFor(() => !first.client.isActive());
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(sr(a, 'views')).toBe('1 view.');
  });

  it('waits for Try again after a second epoch mismatch', async ({ task }) => {
    const key = freshKey(task.id);
    const a = mount(key);
    await waitFor(() => phase(a) === 'live' && sr(a, 'views') === '1 view.');
    await waitFor(() => pushed(a));
    const first = session(a)!;
    first.doc!.publish([
      { type: DocEventType.EpochMismatch, value: { method: 'PushPull' } },
    ]);
    await waitFor(
      () =>
        session(a) !== undefined && session(a) !== first && phase(a) === 'live',
    );
    // The fresh attach has synced nothing yet, so a second mismatch would
    // loop: the widget stops and offers "Try again" instead.
    const second = session(a)!;
    second.doc!.publish([
      { type: DocEventType.EpochMismatch, value: { method: 'PushPull' } },
    ]);
    await waitFor(() => phase(a) === 'error');
    expect(session(a)).toBeUndefined();
    expect(a.querySelector('.notice')!.textContent).toBe(
      'Couldn’t load the view count. The count changed on the server.',
    );
    await waitFor(() => !second.client.isActive());
  });

  it('reconnects after a refused write without counting again', async ({
    task,
  }) => {
    const key = freshKey(task.id);
    const a = mount(key);
    await waitFor(() => phase(a) === 'live' && sr(a, 'views') === '1 view.');
    await waitFor(() => pushed(a));
    const first = session(a)!;
    first.doc!.publish([
      {
        type: DocEventType.WriteRejected,
        value: {
          code: Code.ErrDocumentSizeExceedsLimit,
          reason: 'test',
          method: 'PushPull',
        },
      },
    ]);
    await waitFor(
      () =>
        session(a) !== undefined &&
        session(a) !== first &&
        phase(a) === 'live' &&
        sr(a, 'views') === '1 view.',
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(sr(a, 'views')).toBe('1 view.');
  });

  it('does not count again after a back/forward restore', async ({ task }) => {
    const key = freshKey(task.id);
    const a = mount(key);
    await waitFor(() => phase(a) === 'live' && sr(a, 'views') === '1 view.');
    await waitFor(() => pushed(a));
    const first = session(a)!;
    window.dispatchEvent(new Event('pagehide'));
    await waitFor(() => !first.client.isActive());
    window.dispatchEvent(
      Object.assign(new Event('pageshow'), { persisted: true }),
    );
    await waitFor(
      () =>
        session(a) !== undefined &&
        session(a) !== first &&
        phase(a) === 'live' &&
        sr(a, 'views') === '1 view.',
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(sr(a, 'views')).toBe('1 view.');
  });

  it('counts a new document-key once', async ({ task }) => {
    const key = freshKey(task.id);
    const next = freshKey(`${task.id}-next`);
    const a = mount(key);
    await waitFor(() => phase(a) === 'live' && sr(a, 'views') === '1 view.');
    await waitFor(() => pushed(a));
    (a.host as HTMLElement).setAttribute('document-key', next);
    await waitFor(
      () =>
        session(a)?.doc?.getKey() === next &&
        phase(a) === 'live' &&
        sr(a, 'views') === '1 view.',
    );
    await waitFor(() => pushed(a));
    // Back to the first key: counted already in this page load.
    (a.host as HTMLElement).setAttribute('document-key', key);
    await waitFor(
      () =>
        session(a)?.doc?.getKey() === key &&
        phase(a) === 'live' &&
        sr(a, 'views') === '1 view.',
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(sr(a, 'views')).toBe('1 view.');
  });

  it('counts a reader who never scrolls to it', async ({ task }) => {
    const real = globalThis.IntersectionObserver;
    // Far below the fold: the observer never reports it.
    globalThis.IntersectionObserver = function () {
      return { observe: () => undefined, disconnect: () => undefined };
    } as unknown as typeof IntersectionObserver;
    try {
      const a = mount(freshKey(task.id));
      await waitFor(
        () => phase(a) === 'live' && sr(a, 'views') === '1 view.',
        5000,
      );
      await waitFor(() => pushed(a));
    } finally {
      globalThis.IntersectionObserver = real;
    }
  });

  it('releases its session when removed', async ({ task }) => {
    const key = freshKey(task.id);
    const a = mount(key);
    await waitFor(() => phase(a) === 'live');
    const { client } = session(a)!;
    expect(client.isActive()).toBe(true);
    a.host.remove();
    await waitFor(() => !client.isActive());
    expect(session(a)).toBeUndefined();
  });
});
