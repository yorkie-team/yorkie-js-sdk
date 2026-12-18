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
import { Client, Document, type Indexable } from '@yorkie-js/sdk';
import '../../src/index';
import type { PostInput } from '../../src/annotations/layer';
import {
  encodeDraft,
  type NoteView,
  readVisitor,
  type SentDraft,
  type Stroke,
} from '../../src/annotations/model';
import { penColors } from '../../src/annotations/pens';
import { identities } from '../../src/identity';
import { resetIdentityForTest } from '../../src/presence';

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
  sendDraft: (draft: SentDraft) => void;
  post: (input: PostInput) => boolean;
  reply: (noteId: string, text: string, name?: string) => boolean;
  write: (edit: (root: Indexable) => boolean) => boolean;
  layer?: {
    host: HTMLElement;
    options: { resolve: (noteId: string, resolved: boolean) => boolean };
  };
  lib?: {
    setResolved: (root: Indexable, id: string, resolved: boolean) => boolean;
    removeNote: (root: Indexable, id: string, author: string) => boolean;
    readNotes: (root: Indexable) => Array<NoteView>;
  };
};

/**
 * `mount` adds an annotations strip for `documentKey` over `main`.
 */
function mount(documentKey: string): Element {
  resetIdentityForTest();
  const node = document.createElement(
    'yorkie-annotations',
  ) as unknown as Element;
  node.setAttribute('rpc-addr', rpcAddr);
  node.setAttribute('document-key', documentKey);
  node.setAttribute('area', 'main');
  document.body.append(node);
  return node;
}

/**
 * `freshKey` is a document key no other run has used.
 */
function freshKey(id: string): string {
  return `annotations-el-${id}-${Date.now()}`.replace(/[^\w.-]/g, '-');
}

/**
 * `setRect` gives `el` a fixed client rect; jsdom has no layout.
 */
function setRect(
  el: HTMLElement,
  { left = 0, top = 0, width = 0, height = 0 },
): void {
  el.getBoundingClientRect = () =>
    ({
      left,
      top,
      width,
      height,
      x: left,
      y: top,
      right: left + width,
      bottom: top + height,
    }) as DOMRect;
}

const root = (node: HTMLElement) => node.shadowRoot!;
const phase = (node: HTMLElement) =>
  root(node).querySelector('.w')!.getAttribute('data-phase');
const sr = (node: HTMLElement) =>
  root(node).querySelector('[data-sr="notes"]')!.textContent ?? '';
const layerOf = (node: Element) => node.layer?.host.shadowRoot;
const markers = (node: Element) =>
  [...(layerOf(node)?.querySelectorAll('.marker') ?? [])].map(
    (m) => m.getAttribute('aria-label') ?? '',
  );
const tags = (node: Element) =>
  [...(layerOf(node)?.querySelectorAll('.tag') ?? [])].map(
    (t) => t.textContent,
  );
const doc = (node: Element) => node.session!.doc!;
const json = (node: Element) => JSON.parse(doc(node).getRoot().toJSON!());
const ready = (node: Element) =>
  phase(node) === 'live' && !!node.layer && !!node.lib;

const coral = penColors[0].color;
const sketch: Array<Stroke> = [
  {
    color: coral,
    size: 4,
    points: [10000, 10000, 15000, 12000, 20000, 15000],
    dts: [0, 16, 16],
  },
];

describe('<yorkie-annotations> against a server', () => {
  beforeEach(() => {
    localStorage.clear();
    identities.forget();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => null,
    );
  });
  afterEach(() => {
    document.body.replaceChildren();
    resetIdentityForTest();
    vi.restoreAllMocks();
  });

  it('shows a sketch growing, then the posted note, its reply and resolve', async ({
    task,
  }) => {
    const key = freshKey(task.id);
    document.body.append(document.createElement('main'));
    const a = mount(key);
    const b = mount(key);
    await waitFor(() => ready(a) && ready(b));
    await waitFor(() => sr(b) === '0 open notes.');

    // The draft travels in presence while it is drawn.
    a.sendDraft(encodeDraft({ x: 20000, y: 10000, strokes: sketch }));
    await waitFor(() => tags(b).length === 1);
    expect(tags(b)[0]).toMatch(/ is annotating$/);

    // Posting moves it into the document and clears the draft at once.
    expect(
      a.post({
        name: 'Ada',
        text: 'Move this button left',
        x: 20000,
        y: 10000,
        w: 960,
        strokes: sketch,
      }),
    ).toBe(true);
    await waitFor(() => sr(b) === '1 open note.');
    await waitFor(() => tags(b).length === 0);
    expect(markers(b)).toEqual(['Note 1 by Ada: Move this button left']);
    const [id] = Object.keys(json(b));
    const stored = json(b)[id];
    expect(id).toMatch(/^n_/);
    expect(stored.name).toBe('Ada');
    expect(stored.w).toBe(960);
    expect(stored.strokes).toHaveLength(1);
    expect(stored.resolved).toBe(false);
    const self = doc(a).getChangeID().getActorID();
    const presence = doc(b)
      .getPresences()
      .find((p) => p.clientID === self)!.presence;
    expect(readVisitor(presence)?.draft).toBeUndefined();

    // A reply under the name typed with it, and Resolve with who and when,
    // reach the other visitor.
    const noteId = id.slice(2);
    expect(b.reply(noteId, 'Agreed', 'Bo')).toBe(true);
    await waitFor(() => Object.keys(json(a)[id].replies).length === 1);
    expect(Object.values(json(a)[id].replies)).toMatchObject([
      { name: 'Bo', text: 'Agreed' },
    ]);
    await waitFor(() => markers(a)[0]?.includes('1 reply'));
    const before = Date.now();
    expect(b.layer!.options.resolve(noteId, true)).toBe(true);
    await waitFor(() => sr(a) === '0 open notes, 1 resolved.');
    expect(markers(a)[0]).toBe(
      'Note 1 by Ada, resolved, 1 reply: Move this button left',
    );
    const me = identities.load()!.id;
    let [seen] = a.lib!.readNotes(doc(a).getRoot());
    expect(seen.resolvedBy).toEqual({ id: me, name: 'Bo' });
    expect(seen.resolvedAt).toBeGreaterThanOrEqual(before);
    expect(seen.resolvedAt).toBeLessThanOrEqual(Date.now());
    expect(seen.replies.map((r) => r.name)).toEqual(['Bo']);

    // Reopening drops both, everywhere.
    expect(a.layer!.options.resolve(noteId, false)).toBe(true);
    await waitFor(() => sr(b) === '1 open note.');
    expect(json(b)[id].resolvedBy).toBeUndefined();
    expect(json(b)[id].resolvedAt).toBeUndefined();
    [seen] = b.lib!.readNotes(doc(b).getRoot());
    expect('resolvedBy' in seen).toBe(false);
    expect(b.layer!.options.resolve(noteId, true)).toBe(true);
    await waitFor(() => sr(a) === '0 open notes, 1 resolved.');

    // Only the author deletes: a stranger's id is refused.
    expect(b.write((r) => b.lib!.removeNote(r, noteId, 'stranger'))).toBe(
      false,
    );
    expect(a.write((r) => a.lib!.removeNote(r, noteId, me))).toBe(true);
    await waitFor(() => sr(b) === '0 open notes.');
    expect(markers(b)).toEqual([]);
  });

  it('syncs an anchored note, and each visitor sees it on their own element', async ({
    task,
  }) => {
    const key = freshKey(task.id);
    const main = document.createElement('main');
    const para = document.createElement('p');
    para.id = 'para';
    main.append(para);
    document.body.append(main);
    setRect(main, { width: 1000, height: 1000 });
    setRect(para, { left: 200, top: 350, width: 400, height: 100 });
    const a = mount(key);
    const b = mount(key);
    await waitFor(() => ready(a) && ready(b));
    const marker = (node: Element) =>
      layerOf(node)?.querySelector<HTMLElement>('.markers li')?.style.transform;

    // A quarter across the paragraph, halfway down; the area fractions are
    // the fallback and stay in the note.
    const anchor = { sel: '#para', fx: 25000, fy: 50000, h: 1000 };
    expect(
      a.post({
        name: 'Ada',
        text: 'Move this left',
        x: 30000,
        y: 40000,
        w: 1000,
        anchor,
        strokes: [],
      }),
    ).toBe(true);
    await waitFor(() => sr(b) === '1 open note.');
    const [id] = Object.keys(json(b));
    expect(json(b)[id]).toMatchObject({ x: 30000, y: 40000, w: 1000, anchor });
    await waitFor(() => marker(b) === 'translate(300px, 400px)');
    await waitFor(() => marker(a) === 'translate(300px, 400px)');

    // The page reflowed: the note follows its paragraph, and is not marked
    // as drawn at another width.
    setRect(para, { left: 20, top: 700, width: 100, height: 240 });
    window.dispatchEvent(new Event('resize'));
    await waitFor(() => marker(b) === 'translate(45px, 820px)');
    expect(layerOf(b)!.querySelector('.marker.drift')).toBeNull();

    // Anchors are written by anyone with the key; hostile ones are read as
    // none, and their notes still render at their fractions of the area.
    expect(
      a.write((root) => {
        const hostile = (text: string, over: Record<string, unknown>) => ({
          author: 'x',
          name: 'Mallory',
          color: coral,
          text,
          createdAt: Date.now(),
          x: 50000,
          y: 25000,
          w: 1000,
          strokes: [],
          replies: {},
          resolved: false,
          ...over,
        });
        root.n_has = hostile('has', {
          anchor: { sel: 'p:has(> b)', fx: 1, fy: 1 },
        });
        root.n_long = hostile('long', {
          anchor: { sel: 'p '.repeat(4000), fx: 1, fy: 1 },
        });
        root.n_nan = hostile('nan', {
          anchor: { sel: '#para', fx: 'NaN', fy: 1 },
        });
        root.n_list = hostile('list', { anchor: ['#para'] });
        return true;
      }),
    ).toBe(true);
    await waitFor(() => sr(b) === '5 open notes.');
    expect(markers(b)).toHaveLength(5);
    const placed = [
      ...layerOf(b)!.querySelectorAll<HTMLElement>('.markers li'),
    ].map((li) => li.style.transform);
    expect(placed.filter((t) => t === 'translate(500px, 250px)')).toHaveLength(
      4,
    );
  });

  it('drops a draft when its author leaves without posting', async ({
    task,
  }) => {
    const key = freshKey(task.id);
    document.body.append(document.createElement('main'));
    const a = mount(key);
    const b = mount(key);
    await waitFor(() => ready(a) && ready(b));
    a.sendDraft(encodeDraft({ x: 20000, y: 10000, strokes: sketch }));
    await waitFor(() => tags(b).length === 1);
    a.remove();
    await waitFor(() => tags(b).length === 0, 30000);
    expect(json(b)).toEqual({});
  });

  it('renders hostile notes and drafts within limits', async ({ task }) => {
    const key = freshKey(task.id);
    document.body.append(document.createElement('main'));
    const b = mount(key);
    await waitFor(() => ready(b));

    const client = new Client({ rpcAddr });
    await client.activate();
    const raw = new Document<Indexable, Indexable>(key);
    try {
      await client.attach(raw, {
        initialPresence: {
          name: '‮' + 'x'.repeat(5000),
          color: 'expression(alert(1))',
          draft: {
            x: 'NaN',
            y: 50000,
            strokes: [{ color: 'red', size: 99, points: '1,2,3' }],
          },
        },
      });
      const replies: Record<string, Indexable> = {};
      for (let i = 0; i < 105; i++) {
        replies[`r${i}`] = {
          author: 'x',
          name: 'R',
          text: `reply ${i}`,
          createdAt: i,
        };
      }
      raw.update((r) => {
        r.n_long = {
          author: 'x',
          name: 'Mallory',
          color: 'url(javascript:alert(1))',
          text: 'y'.repeat(9000),
          createdAt: 1,
          // Past both edges; a Long would not encode under jsdom.
          x: -5,
          y: 1_000_000_000,
          w: 'wide',
          strokes: [
            { color: coral, size: 4, points: '1,2,'.repeat(9000), dts: '' },
            'not a stroke',
          ],
          replies,
          resolved: 'yes',
        };
        // A bare primitive under the root does not encode under jsdom; the
        // unit tests cover one.
        r.n_junk = { text: 42 };
        r.n_list = [1, 2];
        r.n_empty = { author: 'x', name: 'E', text: '', createdAt: 2 };
        r['n_bad id!'] = { author: 'x', name: 'Z', text: 'id', createdAt: 3 };
        r.other = { text: 'not a note' };
      });
      await client.sync();
      await waitFor(() => sr(b) === '1 open note.');
      expect(markers(b)).toHaveLength(1);
      const card = layerOf(b)!;
      card.querySelector<HTMLButtonElement>('.marker')!.click();
      expect(
        card.querySelector('.note .text')!.textContent!.length,
      ).toBeLessThanOrEqual(2000);
      expect(card.querySelectorAll('.replies li')).toHaveLength(100);
      expect(card.querySelector('.earlier')!.textContent).toBe(
        '5 earlier replies are not shown.',
      );
      // A draft with no valid spot shows no tag.
      expect(tags(b)).toEqual([]);

      // Garbage presence keeps the layer rendering.
      raw.update((_, p) => p.set({ name: 42, draft: [1, 2] }));
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(sr(b)).toBe('1 open note.');
    } finally {
      await client.deactivate();
    }
  });
});
