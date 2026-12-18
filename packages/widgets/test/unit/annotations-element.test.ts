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
import { YorkieAnnotations } from '../../src/annotations';
import {
  addNote,
  type AnnotationsRoot,
  type NoteInput,
  setResolved,
} from '../../src/annotations/model';
import { penColors } from '../../src/annotations/pens';
import { identities, identityStorageKey } from '../../src/identity';
import { resetIdentityForTest } from '../../src/presence';

const sky = penColors[1].color;

const note = (over: Partial<NoteInput> = {}): NoteInput => ({
  id: 'note-1',
  author: 'other',
  name: 'Ada',
  color: sky,
  text: 'Move this button left',
  createdAt: 1_700_000_000_000,
  x: 50000,
  y: 25000,
  w: 1000,
  strokes: [],
  ...over,
});

type Internals = {
  core: { loaded: boolean; session?: unknown };
  lib?: unknown;
  layer?: { host: HTMLElement };
  render: () => void;
  syncLayer: () => void;
};

/**
 * `mount` adds the element with the given attributes.
 */
function mount(attrs: Record<string, string> = {}): HTMLElement {
  const node = document.createElement('yorkie-annotations');
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  document.body.append(node);
  return node;
}

/**
 * `fakeDoc` is a document over a plain root that records presence writes,
 * one array per update.
 */
function fakeDoc(root: AnnotationsRoot, presences: Array<unknown> = []) {
  const updates: Array<Array<Record<string, unknown>>> = [];
  return {
    root,
    updates,
    getRoot: () => root,
    getChangeID: () => ({
      getActorID: () => 'self',
      getClientSeq: () => updates.length,
    }),
    getCheckpoint: () => ({ getClientSeq: () => 0 }),
    getPresences: () => presences,
    update: (
      fn: (r: AnnotationsRoot, p: { set: (v: unknown) => void }) => void,
    ) => {
      const sets: Array<Record<string, unknown>> = [];
      fn(root, { set: (v) => sets.push(v as Record<string, unknown>) });
      updates.push(sets);
    },
  };
}

/**
 * `load` makes `node` act as if its session loaded `doc` and the layer
 * chunk arrived.
 */
async function load(node: HTMLElement, doc: ReturnType<typeof fakeDoc>) {
  const internals = node as unknown as Internals;
  internals.core.loaded = true;
  internals.core.session = {
    client: { isActive: () => false },
    doc,
    unsubs: [],
  };
  internals.lib = await import('../../src/annotations/layer');
  internals.syncLayer();
}

const root = (node: HTMLElement) => node.shadowRoot!;
const faces = (node: HTMLElement) =>
  [...root(node).querySelectorAll('[data-count="open"] .flap')].map(
    (flap) => flap.textContent,
  );
const sr = (node: HTMLElement) =>
  root(node).querySelector('[data-sr="notes"]')!.textContent;
const status = (node: HTMLElement) =>
  root(node).querySelector('[data-status]')!.textContent;
const tool = (node: HTMLElement, name: string) =>
  root(node).querySelector<HTMLButtonElement>(`[data-tool="${name}"]`)!;
const layerRoot = () =>
  document.querySelector('yorkie-annotations-layer')!.shadowRoot!;

describe('<yorkie-annotations>', () => {
  beforeEach(() => {
    localStorage.clear();
    identities.forget();
    resetIdentityForTest();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => null,
    );
  });
  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('asks for an API key without api-key or rpc-addr', async () => {
    const node = mount();
    await new Promise((resolve) => setTimeout(resolve, 400));
    const notice = root(node).querySelector('.notice')!;
    expect(notice.hasAttribute('hidden')).toBe(false);
    expect(notice.textContent).toContain('need an API key');
    expect(notice.textContent).toContain('<yorkie-annotations>');
  });

  it('shows dashes and disabled toggles before it loads', () => {
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    expect(faces(node)).toEqual(['–', '–']);
    expect(sr(node)).toBe('');
    expect(tool(node, 'annotate').disabled).toBe(true);
    expect(tool(node, 'hide').disabled).toBe(true);
    expect(YorkieAnnotations.observedAttributes).toContain('area');
  });

  it('counts open notes and says how many are resolved', async () => {
    const data = {} as AnnotationsRoot;
    addNote(data, note({ id: 'a', createdAt: 1 }));
    addNote(data, note({ id: 'b', createdAt: 2 }));
    addNote(data, note({ id: 'c', createdAt: 3 }));
    setResolved(data, 'c', true);
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    await load(node, fakeDoc(data));
    expect(faces(node)).toEqual(['0', '2']);
    expect(sr(node)).toBe('2 open notes, 1 resolved.');
    expect(tool(node, 'annotate').disabled).toBe(false);
    expect(layerRoot().querySelectorAll('.marker')).toHaveLength(3);
  });

  it('announces a note someone else posts', async () => {
    const data = {} as AnnotationsRoot;
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    await load(node, fakeDoc(data));
    addNote(data, note());
    (node as unknown as Internals).render();
    expect(status(node)).toBe('New note 1 from Ada.');
  });

  it('posts a note and clears the draft in the same update', async () => {
    const data = {} as AnnotationsRoot;
    const doc = fakeDoc(data);
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    await load(node, doc);
    tool(node, 'annotate').click();
    expect(tool(node, 'annotate').getAttribute('aria-pressed')).toBe('true');
    expect(root(node).querySelector<HTMLElement>('.pens')!.hidden).toBe(false);

    const layer = layerRoot();
    const compose = layer.querySelector<HTMLElement>('.compose')!;
    (
      node as unknown as { layer: { restore: (i: unknown) => void } }
    ).layer.restore({ name: '', text: '', x: 1, y: 2, w: 900, strokes: [] });
    layer.querySelector<HTMLInputElement>('#compose-name')!.value = 'Grace';
    layer.querySelector<HTMLTextAreaElement>('#compose-text')!.value = 'Hi';
    compose
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { cancelable: true }));

    const keys = Object.keys(data);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^n_/);
    const stored = data[keys[0] as `n_${string}`];
    expect(stored.text).toBe('Hi');
    expect(stored.name).toBe('Grace');
    expect(doc.updates.at(-1)).toEqual([{ name: 'Grace', draft: null }]);
    // The name is saved for the next note and for comments.
    expect(JSON.parse(localStorage.getItem(identityStorageKey)!).name).toBe(
      'Grace',
    );
    // Posting ends annotate mode.
    expect(tool(node, 'annotate').getAttribute('aria-pressed')).toBe('false');
  });

  it('puts back only notes the server never acknowledged', async () => {
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    const doc = fakeDoc({} as AnnotationsRoot);
    await load(node, doc);
    const internals = node as unknown as {
      core: {
        session: unknown;
        close: () => void;
        connect: () => Promise<void>;
      };
      pendingPosts: Array<{ input: unknown; seq: number }>;
      recover: (session: unknown, refused: boolean) => void;
    };
    const session = internals.core.session;
    internals.core.close = vi.fn();
    internals.core.connect = vi.fn(async () => undefined);
    const input = (text: string) => ({
      name: '',
      text,
      x: 1000,
      y: 1000,
      w: 900,
      strokes: [],
    });
    // The checkpoint has seq 0 acknowledged; seq 0 was stored, 1 and 2
    // were not.
    internals.pendingPosts = [
      { input: input('stored'), seq: 0 },
      { input: input('first lost'), seq: 1 },
      { input: input('last lost'), seq: 2 },
    ];
    internals.recover(session, true);
    expect(internals.core.connect).toHaveBeenCalled();
    expect(status(node)).toBe(
      'The server refused 2 of your notes, so they weren’t saved. The last is back as a draft.',
    );
    expect(
      layerRoot().querySelector<HTMLTextAreaElement>('#compose-text')!.value,
    ).toBe('last lost');
  });

  it('lets only the author delete a note', async () => {
    const data = {} as AnnotationsRoot;
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    localStorage.setItem(
      identityStorageKey,
      JSON.stringify({ id: 'me-1', name: 'Grace' }),
    );
    identities.forget();
    addNote(data, note({ id: 'mine', author: 'me-1', createdAt: 1 }));
    addNote(data, note({ id: 'theirs', createdAt: 2 }));
    await load(node, fakeDoc(data));
    const deletes = [
      ...layerRoot().querySelectorAll<HTMLButtonElement>('.marker'),
    ].map((marker) => {
      marker.click();
      return layerRoot().querySelector<HTMLElement>('.note .delete')!.hidden;
    });
    expect(deletes).toEqual([false, true]);
  });

  it('toggles every note off and on', async () => {
    const data = {} as AnnotationsRoot;
    addNote(data, note());
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    await load(node, fakeDoc(data));
    const hide = tool(node, 'hide');
    hide.click();
    expect(hide.getAttribute('aria-pressed')).toBe('true');
    expect(
      layerRoot().querySelector('.root')!.classList.contains('hide-notes'),
    ).toBe(true);
    // Annotating shows them again.
    tool(node, 'annotate').click();
    expect(hide.getAttribute('aria-pressed')).toBe('false');
  });

  it('reads other visitors’ drafts and skips its own', async () => {
    const draft = { x: 50000, y: 50000, strokes: [] };
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    await load(
      node,
      fakeDoc({} as AnnotationsRoot, [
        { clientID: 'self', presence: { name: 'Me', color: sky, draft } },
        { clientID: 'b', presence: { name: 'Blue Heron', color: sky, draft } },
        { clientID: 'c', presence: 'not an object' },
      ]),
    );
    const tags = [...layerRoot().querySelectorAll('.tag')];
    expect(tags.map((t) => t.textContent)).toEqual([
      'Blue Heron is annotating',
    ]);
  });

  it('hides Annotate on a touch screen', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(pointer: coarse)',
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    await load(node, fakeDoc({} as AnnotationsRoot));
    expect(tool(node, 'annotate').hidden).toBe(true);
    expect(tool(node, 'hide').disabled).toBe(false);
  });

  it('removes the layer when the element leaves the page', async () => {
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    await load(node, fakeDoc({} as AnnotationsRoot));
    expect(document.querySelector('yorkie-annotations-layer')).not.toBeNull();
    node.remove();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.querySelector('yorkie-annotations-layer')).toBeNull();
  });
});
