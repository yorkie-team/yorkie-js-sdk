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
import {
  groundOf,
  isDarkHost,
  isLightBoard,
  isMac,
  parsePaint,
} from '../../src/element';
import { styles } from '../../src/styles';
import { identityStorageKey } from '../../src/identity';
import { bodyMax } from '../../src/thread';

/**
 * `mount` adds a widget with the given attributes.
 */
function mount(attrs: Record<string, string>): HTMLElement {
  const node = document.createElement('yorkie-comments');
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  document.body.append(node);
  return node;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('<yorkie-comments> without a server', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('renders an open shadow root with labeled controls', () => {
    const node = mount({ 'api-key': 'k', 'rpc-addr': 'http://127.0.0.1:1' });
    const root = node.shadowRoot!;
    expect(root).toBeTruthy();
    for (const id of ['name', 'body']) {
      const label = root.querySelector(`label[for="${id}"]`);
      expect(label?.textContent).toBeTruthy();
    }
    expect(root.querySelector('#name')!.getAttribute('maxlength')).toBe('40');
    expect(root.querySelector('#body')!.getAttribute('maxlength')).toBe('2000');
    expect(root.querySelector('[aria-live="polite"]')).toBeTruthy();
    expect(root.querySelector('.foot a')!.textContent).toBe(
      'Powered by Yorkie',
    );
  });

  it('tells the developer when api-key is missing', async () => {
    const node = mount({});
    await flush();
    const root = node.shadowRoot!;
    expect(root.querySelector('.w')!.getAttribute('data-phase')).toBe('config');
    expect(root.querySelector('.notice')!.textContent).toContain('api-key');
    expect((root.querySelector('form') as HTMLFormElement).hidden).toBe(true);
    const link = root.querySelector('.notice a') as HTMLAnchorElement;
    expect(link.textContent).toBe('Yorkie Dashboard');
    expect(link.href).toBe('https://yorkie.dev/dashboard');
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener');
  });

  it('starts with the quiet strip and keeps the counts readable', () => {
    const root = mount({ theme: 'light' }).shadowRoot!;
    expect(root.querySelector('.w')!.getAttribute('data-strip')).toBe('quiet');
    // The screen-reader text lives outside the parts the quiet form hides.
    for (const sr of root.querySelectorAll('.board .sr')) {
      expect(sr.closest('[aria-hidden], .flaps, .readers-label')).toBeNull();
    }
  });

  it('shows the counts with blank leading tiles and full screen-reader text', () => {
    const node = mount({ theme: 'light' });
    const root = node.shadowRoot!;
    const counts = node as unknown as {
      setCount(kind: 'readers' | 'comments', value: number): void;
    };
    const faces = (kind: string) =>
      [...root.querySelectorAll(`[data-count="${kind}"] .flap`)].map(
        (flap) => flap.textContent,
      );
    counts.setCount('readers', 2);
    counts.setCount('comments', 0);
    expect(faces('readers')).toEqual(['', '2']);
    expect(faces('comments')).toEqual(['', '0']);
    expect(root.querySelector('[data-count="readers"] .flap')).toHaveProperty(
      'className',
      'flap blank',
    );
    expect(root.querySelector('[data-sr="readers"]')!.textContent).toBe(
      '2 reading now.',
    );
    expect(root.querySelector('[data-sr="comments"]')!.textContent).toBe(
      '0 comments.',
    );

    counts.setCount('comments', 12);
    expect(faces('comments')).toEqual(['1', '2']);
  });

  it('gives the thread a heading for heading navigation', () => {
    const root = mount({ theme: 'light' }).shadowRoot!;
    const section = root.querySelector('.w')!;
    const heading = section.firstElementChild!;
    expect(heading.tagName).toBe('H2');
    expect(heading.textContent).toBe('Comments');
    expect(section.getAttribute('aria-labelledby')).toBe(heading.id);
  });

  it('notes where the name goes until a post saves one', () => {
    localStorage.removeItem(identityStorageKey);
    window.dispatchEvent(
      new StorageEvent('storage', { key: identityStorageKey }),
    );
    const root = mount({ theme: 'light' }).shadowRoot!;
    const note = root.querySelector('.note') as HTMLElement;
    const name = root.querySelector('#name')!;
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe(
      'Your name is shown with your comment and saved in this browser.',
    );
    expect(name.getAttribute('aria-describedby')).toBe('note');

    // Another tab posted under a name.
    localStorage.setItem(
      identityStorageKey,
      JSON.stringify({ id: 'visitor', name: 'mina' }),
    );
    window.dispatchEvent(
      new StorageEvent('storage', { key: identityStorageKey }),
    );
    expect(note.hidden).toBe(true);
    expect(name.hasAttribute('aria-describedby')).toBe(false);
    localStorage.removeItem(identityStorageKey);
    window.dispatchEvent(
      new StorageEvent('storage', { key: identityStorageKey }),
    );
  });

  it('leaves the setup message when rpc-addr arrives later', async () => {
    const node = mount({});
    await flush();
    const root = node.shadowRoot!;
    const phase = () => root.querySelector('.w')!.getAttribute('data-phase');
    expect(phase()).toBe('config');
    node.setAttribute('rpc-addr', 'http://127.0.0.1:1');
    await flush();
    expect(phase()).not.toBe('config');
    expect((root.querySelector('form') as HTMLFormElement).hidden).toBe(false);
  });

  it('rejects an invalid document-key', async () => {
    const node = mount({ 'api-key': 'k', 'document-key': 'a b' });
    await flush();
    expect(node.shadowRoot!.querySelector('.notice')!.textContent).toContain(
      'document-key',
    );
  });

  it('announces the characters left only at 50, 10 and 0', () => {
    const node = mount({ theme: 'light' });
    const root = node.shadowRoot!;
    const body = root.querySelector('#body') as HTMLTextAreaElement;
    const status = root.querySelector('[data-status]')!;
    expect(root.querySelector('.left')!.hasAttribute('aria-live')).toBe(false);
    const type = (n: number) => {
      body.value = 'x'.repeat(n);
      body.dispatchEvent(new Event('input'));
    };
    type(1900);
    expect(status.textContent).toBe('');
    type(1950);
    expect(status.textContent).toBe('50 characters left.');
    type(1960);
    expect(status.textContent).toBe('50 characters left.');
    type(1991);
    expect(status.textContent).toBe('9 characters left.');
    type(2000);
    expect(status.textContent).toBe('Character limit reached.');
    type(10);
    type(1950);
    expect(status.textContent).toBe('50 characters left.');
  });

  it('leaves the error notice when an attribute changes', async () => {
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    const root = node.shadowRoot!;
    const phase = () => root.querySelector('.w')!.getAttribute('data-phase');
    for (let i = 0; i < 200 && phase() !== 'error'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(phase()).toBe('error');
    // The board offers its own "Try again" beside the status word.
    const again = root.querySelector('.board .again') as HTMLButtonElement;
    expect(again.hidden).toBe(false);
    expect(again.previousElementSibling!.textContent).toBe('Not connected');
    // One "Try again" only: the notice explains and names no action.
    const notice = root.querySelector('.notice')!;
    expect(notice.querySelector('button')).toBeNull();
    expect(notice.textContent).toBe(
      'Couldn’t load comments. Check your connection.',
    );
    again.click();
    expect(phase()).toBe('connecting');
    expect(again.hidden).toBe(true);
    for (let i = 0; i < 200 && phase() !== 'error'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(phase()).toBe('error');
    // A retry that fails again hands focus back to the board's action.
    expect(root.activeElement).toBe(again);
    // Out of view: the observer never fires, so only the reset clears it.
    const real = globalThis.IntersectionObserver;
    // `new` on a function that returns an object yields that object.
    globalThis.IntersectionObserver = function () {
      return { observe: () => undefined, disconnect: () => undefined };
    } as unknown as typeof IntersectionObserver;
    try {
      node.setAttribute('document-key', 'another-page');
      expect(phase()).toBe('idle');
    } finally {
      globalThis.IntersectionObserver = real;
    }
  });

  it('counts the body in the units its maxlength uses', async () => {
    const node = mount({});
    await flush();
    const root = node.shadowRoot!;
    const body = root.querySelector('#body') as HTMLTextAreaElement;
    // Each emoji is two UTF-16 units; the field is full at bodyMax / 2.
    body.value = '😀'.repeat(bodyMax / 2);
    body.dispatchEvent(new Event('input'));
    expect(root.querySelector('.left')!.textContent).toBe('0 characters left');
  });

  it('ignores Ctrl+Enter while an IME is composing', async () => {
    const node = mount({});
    await flush();
    const root = node.shadowRoot!;
    const body = root.querySelector('#body') as HTMLTextAreaElement;
    const error = root.querySelector('.error') as HTMLElement;
    body.value = '안녕';
    const enter = (isComposing: boolean) =>
      body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          ctrlKey: true,
          isComposing,
        }),
      );
    enter(true);
    expect(error.hidden).toBe(true);
    enter(false);
    expect(error.hidden).toBe(false);
  });

  it('follows the theme attribute', () => {
    const node = mount({ theme: 'dark' });
    const w = node.shadowRoot!.querySelector('.w')!;
    expect(w.classList.contains('dark')).toBe(true);
    node.setAttribute('theme', 'light');
    expect(w.classList.contains('dark')).toBe(false);
  });
});

describe('shortcut hint', () => {
  const nav = (platform: string, data?: string) =>
    ({
      platform,
      userAgentData: data === undefined ? undefined : { platform: data },
    }) as unknown as Navigator;

  it('names ⌘ only on a Mac, not on iPhone or iPad', () => {
    expect(isMac(nav('MacIntel'))).toBe(true);
    expect(isMac(nav('', 'macOS'))).toBe(true);
    expect(isMac(nav('iPhone'))).toBe(false);
    expect(isMac(nav('iPad'))).toBe(false);
    expect(isMac(nav('Win32', 'Windows'))).toBe(false);
    expect(isMac(nav('Linux armv8l', 'Android'))).toBe(false);
  });

  it('hides the shortcut on coarse pointers', () => {
    expect(styles.replace(/\s+/g, ' ')).toContain(
      '@media (hover: none) and (pointer: coarse) { .keys { display: none; } }',
    );
  });
});

describe('host scheme', () => {
  const dark = (text: string, ...layers: Array<string>) =>
    isDarkHost(parsePaint(text), groundOf(layers, undefined));

  it('reads dark from the ground, not only from the text', () => {
    // minima's dark skin: dim text, luma 0.584, on #181818.
    expect(dark('rgb(149, 149, 149)', 'rgb(24, 24, 24)')).toBe(true);
    // VitePress dark: #dfdfd6 on #1b1b1f.
    expect(dark('rgb(223, 223, 214)', 'rgb(27, 27, 31)')).toBe(true);
    // PaperMod dark: --primary on --theme.
    expect(dark('rgb(218, 218, 219)', 'rgb(29, 30, 32)')).toBe(true);
    // A cream light theme: #3c3a33 on #fdf6e3.
    expect(dark('rgb(60, 58, 51)', 'rgb(253, 246, 227)')).toBe(false);
    expect(dark('rgb(28, 29, 31)', 'rgb(255, 255, 255)')).toBe(false);
  });

  it('walks a transparent chain down to the canvas', () => {
    const clear = 'rgba(0, 0, 0, 0)';
    expect(dark('rgb(28, 29, 31)', clear, clear)).toBe(false);
    expect(
      isDarkHost(parsePaint('rgb(240, 240, 240)'), groundOf([clear], 0)),
    ).toBe(true);
    // With no ground to read, the text decides: light text means something
    // dark paints the page (an image, say), as the text-only check did.
    expect(dark('rgb(240, 240, 240)', clear)).toBe(true);
    // The nearest opaque layer wins over what is under it.
    expect(
      dark('rgb(28, 29, 31)', clear, 'rgb(255, 255, 255)', 'rgb(0, 0, 0)'),
    ).toBe(false);
    // A thin white wash over a dark ground is still dark.
    expect(
      dark(
        'rgb(220, 220, 220)',
        'rgba(255, 255, 255, 0.05)',
        'rgb(24, 24, 24)',
      ),
    ).toBe(true);
  });

  it('reads luminance and alpha from computed color forms', () => {
    expect(parsePaint('canvastext')).toBeUndefined();
    expect(parsePaint('rgb(255, 255, 255)')!.y).toBeCloseTo(1);
    expect(parsePaint('rgba(0, 0, 0, 0)')!.alpha).toBe(0);
    expect(parsePaint('color(srgb 1 1 1 / 0.5)')!.alpha).toBe(0.5);
    expect(parsePaint('color(srgb 0.95 0.95 0.95)')!.y).toBeGreaterThan(0.8);
    expect(parsePaint('oklch(0.967 0.003 264.5)')!.y).toBeGreaterThan(0.8);
    expect(parsePaint('oklch(0.21 0.034 264.7)')!.y).toBeLessThan(0.02);
    expect(parsePaint('oklab(0.9 0 0)')!.y).toBeGreaterThan(0.7);
    expect(parsePaint('lab(90 0 0)')!.y).toBeGreaterThan(0.7);
    expect(parsePaint('lch(20 10 200)')!.y).toBeLessThan(0.05);
    expect(parsePaint('color(display-p3 0.95 0.95 0.95)')!.y).toBeGreaterThan(
      0.8,
    );
    expect(parsePaint('color(display-p3 0.1 0.1 0.1)')!.y).toBeLessThan(0.02);
  });

  it('gives a light board board-ink figures', () => {
    // VitePress --vp-c-brand-1 in dark (#a8b1ff) and in light (#646cff).
    expect(isLightBoard(parsePaint('rgb(168, 177, 255)'))).toBe(true);
    expect(isLightBoard(parsePaint('rgb(100, 108, 255)'))).toBe(true);
    // The default board ink, plain and lifted.
    expect(isLightBoard(parsePaint('rgb(22, 24, 27)'))).toBe(false);
    expect(isLightBoard(parsePaint('color(srgb 0.17 0.18 0.19)'))).toBe(false);
    expect(isLightBoard(parsePaint('rgb(30, 58, 138)'))).toBe(false);
    expect(isLightBoard(undefined)).toBe(false);
  });
});
