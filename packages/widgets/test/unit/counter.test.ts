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
import '../../src/index';
import { YorkieCounter } from '../../src/index';

/**
 * `mount` adds a counter with the given attributes.
 */
function mount(attrs: Record<string, string>): HTMLElement {
  const node = document.createElement('yorkie-counter');
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  document.body.append(node);
  return node;
}

/**
 * `Internals` reaches the private state a server would otherwise fill.
 */
type Internals = {
  core: { loaded: boolean };
  views?: number;
  renderViews: () => void;
  setReaders: (count: number) => void;
};

/**
 * `show` renders `views` and `readers` as a loaded session would.
 */
function show(node: HTMLElement, views: number | undefined, readers: number) {
  const internals = node as unknown as Internals;
  internals.core.loaded = true;
  internals.views = views;
  internals.renderViews();
  internals.setReaders(readers);
}

const faces = (root: ShadowRoot, kind: string) =>
  [...root.querySelectorAll(`[data-count="${kind}"] .flap`)].map(
    (flap) => flap.textContent,
  );
const sr = (root: ShadowRoot, kind: string) =>
  root.querySelector(`[data-sr="${kind}"]`)!.textContent;
const phase = (root: ShadowRoot) =>
  root.querySelector('.w')!.getAttribute('data-phase');

/**
 * `until` polls until `check` passes or `timeout` runs out.
 */
async function until(check: () => boolean, timeout = 5000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * `offscreen` stands in an IntersectionObserver that never fires, as for an
 * element far below the fold, and returns the restore.
 */
function offscreen(): () => void {
  const real = globalThis.IntersectionObserver;
  // `new` on a function that returns an object yields that object.
  globalThis.IntersectionObserver = function () {
    return { observe: () => undefined, disconnect: () => undefined };
  } as unknown as typeof IntersectionObserver;
  return () => {
    globalThis.IntersectionObserver = real;
  };
}

describe('<yorkie-counter> without a server', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('is defined by the shared entry', () => {
    expect(customElements.get('yorkie-counter')).toBe(YorkieCounter);
    expect(document.createElement('yorkie-counter')).toBeInstanceOf(
      YorkieCounter,
    );
  });

  it('tells the developer when api-key is missing', async () => {
    const root = mount({}).shadowRoot!;
    await until(() => phase(root) === 'config');
    expect(root.querySelector('.w')!.getAttribute('data-phase')).toBe('config');
    expect(root.querySelector('.status')!.textContent).toBe('Setup needed');
    const notice = root.querySelector('.notice') as HTMLParagraphElement;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toContain('The counter needs an API key.');
    expect(notice.textContent).toContain('<yorkie-counter>');
    const link = notice.querySelector('a') as HTMLAnchorElement;
    expect(link.href).toBe('https://yorkie.dev/dashboard');
    expect(link.target).toBe('_blank');
  });

  it('leaves the setup message once an address is set', async () => {
    const node = mount({});
    await until(() => phase(node.shadowRoot!) === 'config');
    node.setAttribute('rpc-addr', 'http://127.0.0.1:1');
    expect(
      (node.shadowRoot!.querySelector('.notice') as HTMLElement).hidden,
    ).toBe(true);
  });

  it('names an invalid document-key', async () => {
    const root = mount({
      'rpc-addr': 'http://127.0.0.1:1',
      'document-key': 'no spaces allowed',
    }).shadowRoot!;
    await until(() => phase(root) === 'config');
    expect(root.querySelector('.w')!.getAttribute('data-phase')).toBe('config');
    expect(root.querySelector('.notice')!.textContent).toContain(
      'This document-key is not valid.',
    );
  });

  it('shows dashes and no counts until it loads, and never folds', () => {
    const root = mount({ theme: 'light' }).shadowRoot!;
    expect(faces(root, 'readers')).toEqual(['–', '–']);
    expect(faces(root, 'views')).toEqual(['–', '–']);
    expect(sr(root, 'readers')).toBe('');
    expect(sr(root, 'views')).toBe('');
    expect(root.querySelector('.w')!.getAttribute('data-strip')).toBe('full');
    // No brand link in a host's meta line.
    expect(root.querySelector('a[href="https://yorkie.dev"]')).toBeNull();
  });

  it('renders the counts on tiles and in full for screen readers', () => {
    const node = mount({ theme: 'light' });
    const root = node.shadowRoot!;
    show(node, 1248, 3);
    expect(faces(root, 'views')).toEqual(['1', '2', '4', '8']);
    expect(faces(root, 'readers')).toEqual(['0', '3']);
    expect(sr(root, 'views')).toBe('1,248 views.');
    expect(sr(root, 'readers')).toBe('3 reading now.');

    show(node, 1, 1);
    expect(faces(root, 'views')).toEqual(['0', '1']);
    expect(sr(root, 'views')).toBe('1 view.');
    expect(sr(root, 'readers')).toBe('1 reading now.');
  });

  it('draws the point of a compact count as a narrow separator', () => {
    const node = mount({ theme: 'light' });
    const root = node.shadowRoot!;
    show(node, 1_234_567, 2);
    expect(faces(root, 'views')).toEqual(['1', '.', '2', 'M']);
    const flaps = [...root.querySelectorAll('[data-count="views"] .flap')];
    expect(flaps.map((flap) => flap.classList.contains('sep'))).toEqual([
      false,
      true,
      false,
      false,
    ]);
    expect(sr(root, 'views')).toBe('1,234,567 views.');

    show(node, 12_000_000, 2);
    expect(faces(root, 'views')).toEqual(['1', '2', 'M']);
    expect(root.querySelector('.sep')).toBeNull();
  });

  it('shows dashes for a stored value that is not a count', () => {
    const node = mount({ theme: 'light' });
    const root = node.shadowRoot!;
    show(node, undefined, 1);
    expect(faces(root, 'views')).toEqual(['–', '–']);
    expect(sr(root, 'views')).toBe('Views unavailable.');
  });

  it('connects wherever it sits, while comments waits for the viewport', async () => {
    const restore = offscreen();
    try {
      const counter = mount({ 'rpc-addr': 'http://127.0.0.1:1' }).shadowRoot!;
      const comments = document.createElement('yorkie-comments');
      comments.setAttribute('rpc-addr', 'http://127.0.0.1:1');
      document.body.append(comments);
      // Not before the shell renders: it waits for the page to be idle.
      expect(phase(counter)).toBe('idle');
      await until(() => phase(counter) !== 'idle');
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(phase(comments.shadowRoot!)).toBe('idle');
    } finally {
      restore();
    }
  });

  it('shows the failure and keeps focus sensible after Try again', async () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    const root = node.shadowRoot!;
    await until(() => phase(root) === 'error');
    const notice = root.querySelector('.notice') as HTMLElement;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toBe(
      'Couldn’t load the view count. Check your connection.',
    );
    const again = root.querySelector('.again') as HTMLButtonElement;
    const board = root.querySelector('.board') as HTMLElement;

    // The button hides under focus; the board holds it while connecting,
    // and the button takes it back when the retry fails.
    again.focus();
    again.click();
    expect(phase(root)).toBe('connecting');
    expect(notice.hidden).toBe(true);
    expect(root.activeElement).toBe(board);
    await until(() => phase(root) === 'error');
    expect(root.activeElement).toBe(again);
    expect(notice.hidden).toBe(false);

    // Focus the reader moves elsewhere meanwhile is left alone.
    again.click();
    expect(root.activeElement).toBe(board);
    outside.focus();
    await until(() => phase(root) === 'error');
    expect(document.activeElement).toBe(outside);
    expect(
      (node as unknown as { core: { refocus: boolean } }).core.refocus,
    ).toBe(false);
  });

  it('follows the theme attribute', () => {
    const node = mount({ theme: 'dark' });
    const w = node.shadowRoot!.querySelector('.w')!;
    expect(w.classList.contains('dark')).toBe(true);
    node.setAttribute('theme', 'light');
    expect(w.classList.contains('dark')).toBe(false);
  });
});
