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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../src/index';
import {
  loadIdentity,
  presenceIdentityKey,
  presenceQuietKey,
  resetIdentityForTest,
} from '../../src/presence';
import { palette } from '../../src/presence/names';

/**
 * `mount` adds a presence strip with the given attributes.
 */
function mount(attrs: Record<string, string> = {}): HTMLElement {
  const node = document.createElement('yorkie-presence');
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  document.body.append(node);
  return node;
}

type Internals = {
  core: { loaded: boolean; session?: unknown };
  render: () => void;
  overlay?: unknown;
};

/**
 * `show` renders the stack for `presences` as a loaded session would, with
 * `self` as this visitor's client.
 */
function show(
  node: HTMLElement,
  self: string,
  presences: Array<{ clientID: string; presence: unknown }>,
) {
  const internals = node as unknown as Internals;
  internals.core.loaded = true;
  internals.core.session = {
    client: { isActive: () => false },
    doc: {
      getChangeID: () => ({ getActorID: () => self }),
      getPresences: () => presences,
      update: () => undefined,
    },
    unsubs: [],
  };
  internals.render();
}

const root = (node: HTMLElement) => node.shadowRoot!;
const faces = (node: HTMLElement) =>
  [...root(node).querySelectorAll('[data-count="here"] .flap')].map(
    (flap) => flap.textContent,
  );
const avatars = (node: HTMLElement) =>
  [...root(node).querySelectorAll('.avatar')].map((a) => ({
    initial: a.textContent,
    title: a.getAttribute('title'),
    self: a.classList.contains('self'),
  }));
const sr = (node: HTMLElement) =>
  root(node).querySelector('[data-sr="here"]')!.textContent;
const tool = (node: HTMLElement, name: string) =>
  root(node).querySelector<HTMLButtonElement>(`[data-tool="${name}"]`)!;

const peer = (name: string, color = palette[0].color) => ({
  name,
  color,
  cursor: null,
  ink: null,
});

describe('<yorkie-presence>', () => {
  beforeEach(() => {
    localStorage.clear();
    resetIdentityForTest();
  });
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('asks for an API key without api-key or rpc-addr', async () => {
    const node = mount();
    await new Promise((resolve) => setTimeout(resolve, 400));
    const notice = root(node).querySelector('.notice')!;
    expect(notice.hasAttribute('hidden')).toBe(false);
    expect(notice.textContent).toContain('needs an API key');
    expect(notice.textContent).toContain('<yorkie-presence>');
    expect(root(node).querySelector('.w')!.getAttribute('data-phase')).toBe(
      'config',
    );
  });

  it('shows dashes and no dots before it connects', () => {
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    expect(faces(node)).toEqual(['–', '–']);
    expect(avatars(node)).toEqual([]);
    expect(sr(node)).toBe('');
  });

  it('keeps one identity per browser and remakes a broken one', () => {
    const first = loadIdentity();
    expect(first.name).toMatch(/^\S+ \S+$/);
    expect(palette.some((p) => p.color === first.color)).toBe(true);
    resetIdentityForTest();
    expect(loadIdentity()).toEqual(first);

    localStorage.setItem(
      presenceIdentityKey,
      JSON.stringify({ name: 'Mallory', color: 'red' }),
    );
    resetIdentityForTest();
    const fresh = loadIdentity();
    expect(fresh.color).not.toBe('red');
    expect(palette.some((p) => p.color === fresh.color)).toBe(true);
  });

  it('renders the visitor first, then others, with +K past five', () => {
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    const me = loadIdentity();
    show(node, 'a', [
      { clientID: 'a', presence: {} },
      { clientID: 'b', presence: peer('Brave Fox') },
    ]);
    expect(faces(node)).toEqual(['0', '2']);
    expect(avatars(node)).toEqual([
      { initial: me.name[0], title: `${me.name} (you)`, self: true },
      { initial: 'B', title: 'Brave Fox', self: false },
    ]);
    expect(sr(node)).toBe('You and 1 other are here. Brave Fox.');

    const many = ['Cold', 'Dry', 'Even', 'Fair', 'Glad', 'Hazy', 'Icy'].map(
      (word, i) => ({ clientID: `p${i}`, presence: peer(`${word} Owl`) }),
    );
    show(node, 'a', [{ clientID: 'a', presence: {} }, ...many]);
    expect(faces(node)).toEqual(['0', '8']);
    expect(avatars(node).map((a) => a.initial)).toEqual([
      me.name[0],
      'C',
      'D',
      'E',
      'F',
    ]);
    expect(root(node).querySelector('.rest')!.textContent).toBe('+3');
    // Names stay out of the sentence once there are more than a few.
    expect(sr(node)).toBe('You and 7 others are here.');
  });

  it('fires presencechange only when the count changes', () => {
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    const counts: Array<number> = [];
    node.addEventListener('presencechange', (event) =>
      counts.push((event as CustomEvent<{ count: number }>).detail.count),
    );
    show(node, 'a', [{ clientID: 'a', presence: {} }]);
    show(node, 'a', [
      { clientID: 'a', presence: {} },
      { clientID: 'b', presence: peer('Brave Fox') },
    ]);
    // A cursor move from the same visitor keeps the count.
    show(node, 'a', [
      { clientID: 'a', presence: {} },
      {
        clientID: 'b',
        presence: { ...peer('Brave Fox'), cursor: { x: 1, y: 2 } },
      },
    ]);
    show(node, 'a', [{ clientID: 'a', presence: {} }]);
    expect(counts).toEqual([1, 2, 1]);
  });

  it('paints hostile presences only in palette colors and capped names', () => {
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    show(node, 'a', [
      { clientID: 'a', presence: {} },
      {
        clientID: 'x',
        presence: {
          name: 'x'.repeat(500),
          color: 'url(javascript:alert(1))',
          cursor: 'nope',
          ink: { points: 'nope' },
        },
      },
      { clientID: 'y', presence: null },
      { clientID: 'z', presence: [1, 2] },
    ]);
    const dots = root(node).querySelectorAll<HTMLElement>('.avatar');
    expect(dots).toHaveLength(2);
    const hostile = dots[1];
    expect(hostile.title.length).toBeLessThanOrEqual(40);
    expect(
      palette.some((p) => p.color === hostile.style.getPropertyValue('--c')),
    ).toBe(true);
    // Presences that are not objects are skipped, not counted as visitors.
    expect(faces(node)).toEqual(['0', '2']);
  });

  it('shows Quiet only with cursors and Draw only with ink', () => {
    const plain = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    expect(tool(plain, 'quiet').hidden).toBe(true);
    expect(tool(plain, 'draw').hidden).toBe(true);

    const inkOnly = mount({ 'rpc-addr': 'http://127.0.0.1:1', ink: '' });
    expect(tool(inkOnly, 'draw').hidden).toBe(true);

    const both = mount({
      'rpc-addr': 'http://127.0.0.1:1',
      cursors: '',
      ink: '',
    });
    expect(tool(both, 'quiet').hidden).toBe(false);
    expect(tool(both, 'draw').hidden).toBe(false);
    expect(tool(both, 'quiet').getAttribute('aria-label')).toBe('Quiet');
    expect(tool(both, 'draw').getAttribute('aria-label')).toBe('Draw');

    // Toggled at runtime.
    both.removeAttribute('ink');
    expect(tool(both, 'draw').hidden).toBe(true);
    both.removeAttribute('cursors');
    expect(tool(both, 'quiet').hidden).toBe(true);
    plain.setAttribute('cursors', '');
    expect(tool(plain, 'quiet').hidden).toBe(false);
  });

  it('remembers Quiet, and drawing turns it off', () => {
    const node = mount({
      'rpc-addr': 'http://127.0.0.1:1',
      cursors: '',
      ink: '',
    });
    tool(node, 'quiet').click();
    expect(tool(node, 'quiet').getAttribute('aria-pressed')).toBe('true');
    expect(localStorage.getItem(presenceQuietKey)).toBe('1');

    const again = mount({ 'rpc-addr': 'http://127.0.0.1:1', cursors: '' });
    expect(tool(again, 'quiet').getAttribute('aria-pressed')).toBe('true');

    tool(node, 'draw').click();
    expect(tool(node, 'draw').getAttribute('aria-pressed')).toBe('true');
    expect(tool(node, 'quiet').getAttribute('aria-pressed')).toBe('false');
    expect(localStorage.getItem(presenceQuietKey)).toBeNull();

    // Quiet leaves draw mode.
    tool(node, 'quiet').click();
    expect(tool(node, 'draw').getAttribute('aria-pressed')).toBe('false');
  });

  it('adds no overlay without cursors, and one with it', async () => {
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1', area: 'main' });
    show(node, 'a', [{ clientID: 'a', presence: {} }]);
    (node as unknown as { syncFeatures: () => void }).syncFeatures();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.querySelector('yorkie-presence-layer')).toBeNull();

    node.setAttribute('cursors', '');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const layer = document.querySelector('yorkie-presence-layer');
    expect(layer).not.toBeNull();
    expect(layer!.getAttribute('aria-hidden')).toBe('true');

    node.removeAttribute('cursors');
    expect(document.querySelector('yorkie-presence-layer')).toBeNull();
  });

  it('gives the overlay its strip and ink opt-in, and warns once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const node = mount({
      'rpc-addr': 'http://127.0.0.1:1',
      cursors: '',
      area: '#later',
    });
    show(node, 'a', [{ clientID: 'a', presence: {} }]);
    const internals = node as unknown as {
      syncFeatures: () => void;
      overlay?: { strip?: Element; ink: boolean; area?: Element };
    };
    internals.syncFeatures();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const overlay = internals.overlay!;
    expect(overlay.strip).toBe(node);
    // A cursors-only page draws no ink, and a missing area is not the body.
    expect(overlay.ink).toBe(false);
    expect(overlay.area).toBeUndefined();
    internals.syncFeatures();
    expect(
      warn.mock.calls.filter((c) => String(c[1]).includes('#later')),
    ).toHaveLength(1);

    node.setAttribute('ink', '');
    expect(overlay.ink).toBe(true);
    const later = document.createElement('div');
    later.id = 'later';
    document.body.append(later);
    node.setAttribute('area', '#later ');
    expect(overlay.area).toBe(later);
    node.remove();
    warn.mockRestore();
  });
});
