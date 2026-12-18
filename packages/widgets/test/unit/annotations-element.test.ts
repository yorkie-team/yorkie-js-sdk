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
  addReply,
  type AnnotationsRoot,
  type NoteInput,
  setResolved,
} from '../../src/annotations/model';
import { penColors } from '../../src/annotations/pens';
import { annotationsStyles } from '../../src/annotations-styles';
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
 * chunk arrived, with `override` replacing parts of the chunk.
 */
async function load(
  node: HTMLElement,
  doc: ReturnType<typeof fakeDoc>,
  override: Record<string, unknown> = {},
) {
  // Imported first: a chunk load the element started itself would make
  // the layer with the real chunk once the session reads as loaded.
  const lib = await import('../../src/annotations/layer');
  const internals = node as unknown as Internals;
  internals.core.loaded = true;
  internals.core.session = {
    client: { isActive: () => false },
    doc,
    unsubs: [],
  };
  internals.lib = { ...lib, ...override };
  internals.syncLayer();
}

/**
 * `layerOf` is the element's layer with the options it was made with.
 */
const layerOf = (node: HTMLElement) =>
  (
    node as unknown as {
      layer: {
        options: {
          resolve: (id: string, resolved: boolean) => boolean;
          reply: (id: string, text: string, name?: string) => boolean;
          stripBoxes: () => Array<unknown>;
          onMark: () => void;
        };
        openNext?: (direction: 1 | -1) => boolean;
      };
    }
  ).layer;

/**
 * `remote` marks the next render as one for a change from elsewhere.
 */
const remote = (node: HTMLElement) => {
  (node as unknown as { remoteChanged: boolean }).remoteChanged = true;
  (node as unknown as Internals).render();
};

const key = (target: Element, name: string, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: name,
      bubbles: true,
      composed: true,
      cancelable: true,
      ...init,
    }),
  );

const touchScreen = () =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)',
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));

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
    expect(faces(node)).toEqual(['', '2']);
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
    expect(tool(node, 'pen').hasAttribute('inert')).toBe(false);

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
    // Annotate mode stays on for the next note.
    expect(tool(node, 'annotate').getAttribute('aria-pressed')).toBe('true');
    // The name is saved for the next note and for comments.
    expect(JSON.parse(localStorage.getItem(identityStorageKey)!).name).toBe(
      'Grace',
    );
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

  it('offers Pin on a touch screen, and the pen chip while pinning', async () => {
    touchScreen();
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    await load(node, fakeDoc({} as AnnotationsRoot));
    const pin = tool(node, 'annotate');
    const chip = tool(node, 'pen');
    const caption = root(node).querySelector<HTMLElement>('.caption')!;
    expect(pin.hidden).toBe(false);
    expect(pin.textContent).toBe('Pin');
    expect(pin.hasAttribute('aria-pressed')).toBe(false);
    // The chip keeps its slot at rest, as with a mouse.
    expect(chip.hidden).toBe(false);
    expect(chip.hasAttribute('inert')).toBe(true);
    pin.click();
    expect(pin.textContent).toBe('Done');
    expect(caption.hidden).toBe(false);
    expect(caption.textContent).toBe(
      'Tap the page to pin a note · Done to stop',
    );
    expect(status(node)).toBe(
      'Annotating. Tap the page to pin a note. Done stops.',
    );
    expect(chip.hasAttribute('inert')).toBe(false);
    expect(chip.getAttribute('aria-label')).toBe('Pen: Pin only');
    pin.click();
    expect(pin.textContent).toBe('Pin');
    expect(caption.hidden).toBe(true);
    expect(chip.hasAttribute('inert')).toBe(true);
  });

  describe('drawing on a touch screen', () => {
    const pickIn = (node: HTMLElement, selector: string) => {
      tool(node, 'pen').click();
      root(node).querySelector<HTMLElement>(selector)!.click();
    };
    const pinsOnly = () =>
      layerRoot().querySelector('.root')!.classList.contains('pins');

    it('starts pin-only; a color or size turns drawing on, Pin only off', async () => {
      touchScreen();
      const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
      await load(node, fakeDoc({} as AnnotationsRoot));
      const caption = root(node).querySelector<HTMLElement>('.caption')!;
      const items = [
        ...root(node).querySelectorAll<HTMLElement>('.pens button'),
      ];
      // "Pin only" comes before the colors, and only touch has it.
      expect(items[0].dataset.tool).toBe('pin');
      expect(items[0].hidden).toBe(false);
      tool(node, 'annotate').click();
      tool(node, 'pen').click();
      expect(items[0].getAttribute('aria-pressed')).toBe('true');
      expect(
        items.slice(1).every((b) => b.getAttribute('aria-pressed') === 'false'),
      ).toBe(true);
      expect(pinsOnly()).toBe(true);
      root(node).querySelector<HTMLElement>('[data-color="#228ec3"]')!.click();
      expect(pinsOnly()).toBe(false);
      expect(items[0].getAttribute('aria-pressed')).toBe('false');
      expect(tool(node, 'pen').getAttribute('aria-label')).toBe(
        'Pen: Sky, medium',
      );
      expect(caption.hidden).toBe(false);
      expect(caption.textContent).toBe(
        'Drag to draw · tap to pin · Done to scroll',
      );
      expect(status(node)).toContain('Drag to draw');
      // Back to tapping pins and dragging to scroll.
      pickIn(node, '[data-tool="pin"]');
      expect(pinsOnly()).toBe(true);
      expect(caption.textContent).toBe(
        'Tap the page to pin a note · Done to stop',
      );
      // A size alone turns drawing on too.
      pickIn(node, '[data-size="8"]');
      expect(pinsOnly()).toBe(false);
    });

    it('goes back to pin-only when annotating stops', async () => {
      touchScreen();
      const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
      await load(node, fakeDoc({} as AnnotationsRoot));
      tool(node, 'annotate').click();
      pickIn(node, '[data-color="#e05a51"]');
      expect(pinsOnly()).toBe(false);
      tool(node, 'annotate').click();
      tool(node, 'annotate').click();
      expect(pinsOnly()).toBe(true);
      expect(tool(node, 'pen').getAttribute('aria-label')).toBe(
        'Pen: Pin only',
      );
    });

    it('has no Pin only with a mouse, which always draws', async () => {
      const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
      await load(node, fakeDoc({} as AnnotationsRoot));
      const pen = root(node).querySelector<HTMLElement>('[data-tool="pin"]')!;
      expect(pen.hidden).toBe(true);
      tool(node, 'annotate').click();
      expect(pinsOnly()).toBe(false);
      expect(tool(node, 'pen').getAttribute('aria-label')).toBe(
        'Pen: Coral, medium',
      );
    });
  });

  it('outlines Annotate and says what to do while annotating', async () => {
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    await load(node, fakeDoc({} as AnnotationsRoot));
    const annotate = tool(node, 'annotate');
    const caption = root(node).querySelector<HTMLElement>('.caption')!;
    expect(annotate.textContent).toBe('Annotate');
    expect(caption.hidden).toBe(true);
    // A pointer click (`detail` 1), not the keyboard's.
    annotate.dispatchEvent(
      new MouseEvent('click', { bubbles: true, detail: 1 }),
    );
    expect(caption.hidden).toBe(false);
    expect(caption.textContent).toBe(
      'Draw on the page or click to pin a note · Esc to stop',
    );
    expect(status(node)).toBe(
      'Annotating. Draw on the page, or click to pin a note. Escape stops.',
    );
    // The caption is cut out of the layer with the strip.
    expect(layerOf(node).options.stripBoxes()).toHaveLength(2);
    // The first stroke or pin ends it for this time in annotate mode.
    layerOf(node).options.onMark();
    expect(caption.hidden).toBe(true);
    expect(layerOf(node).options.stripBoxes()).toHaveLength(1);
    annotate.click();
    expect(caption.hidden).toBe(true);
    expect(tool(node, 'pen').hasAttribute('inert')).toBe(true);
    // The next time starts with it again.
    annotate.click();
    expect(caption.hidden).toBe(false);
  });

  it('moves nothing on the page when annotate mode toggles', async () => {
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    await load(node, fakeDoc({} as AnnotationsRoot));
    const w = root(node).querySelector<HTMLElement>('.w')!;
    const shown = () =>
      [...w.children].filter((el) => !(el as HTMLElement).hidden);
    const before = shown();
    tool(node, 'annotate').click();
    tool(node, 'pen').click();
    const added = shown().filter((el) => !before.includes(el));
    expect(added.map((el) => el.className).sort()).toEqual(['pens']);
    tool(node, 'pen').click();
    expect(
      shown()
        .filter((el) => !before.includes(el))
        .map((el) => el.className),
    ).toEqual(['caption']);

    // jsdom has no layout, so the widget's height is the sum of its
    // children in flow: whatever annotate mode shows must hang out of it.
    // Shadow styles do not compute in jsdom, so copies are styled in the
    // light DOM.
    const style = document.createElement('style');
    style.textContent = annotationsStyles;
    const probe = document.createElement('div');
    probe.className = 'w';
    probe.append(
      ...['caption', 'pens'].map((name) => {
        const copy = document.createElement('div');
        copy.className = name;
        return copy;
      }),
    );
    document.head.append(style);
    document.body.append(probe);
    try {
      for (const copy of probe.children) {
        expect([copy.className, getComputedStyle(copy).position]).toEqual([
          copy.className,
          'absolute',
        ]);
      }
    } finally {
      style.remove();
      probe.remove();
    }
  });

  it('keeps the pen chip in the strip with a mouse, inert at rest', async () => {
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    await load(node, fakeDoc({} as AnnotationsRoot));
    const chip = tool(node, 'pen');
    // Shadow styles do not compute in jsdom, so a copy is styled in the
    // light DOM.
    const style = document.createElement('style');
    style.textContent = annotationsStyles;
    const copy = document.createElement('button');
    copy.className = 'tool chip';
    document.head.append(style);
    document.body.append(copy);
    const looks = () => {
      copy.hidden = chip.hidden;
      copy.toggleAttribute('inert', chip.hasAttribute('inert'));
      const computed = getComputedStyle(copy);
      return [chip.hidden, computed.display !== 'none', computed.visibility];
    };
    try {
      // At rest it keeps its slot, so the strip wraps the same in both
      // modes, but it is invisible and inert: not focusable, not announced,
      // not clickable.
      expect(chip.hasAttribute('inert')).toBe(true);
      expect(looks()).toEqual([false, true, 'hidden']);
      tool(node, 'annotate').click();
      expect(chip.hasAttribute('inert')).toBe(false);
      expect(looks()).toEqual([false, true, 'visible']);
      // The popover opens only from the shown chip.
      chip.click();
      expect(chip.getAttribute('aria-expanded')).toBe('true');
      tool(node, 'annotate').click();
      expect(chip.getAttribute('aria-expanded')).toBe('false');
      expect(looks()).toEqual([false, true, 'hidden']);
    } finally {
      style.remove();
      copy.remove();
    }
    // The chip sits after Hide, at the strip's end, so its empty slot at
    // rest trails the toggles; DOM order is the visual order.
    expect(chip.previousElementSibling).toBe(tool(node, 'hide'));
  });

  it('picks the pen from a popover under its chip', async () => {
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    await load(node, fakeDoc({} as AnnotationsRoot));
    tool(node, 'annotate').click();
    const chip = tool(node, 'pen');
    const pens = root(node).querySelector<HTMLElement>('.pens')!;
    const focused = () => root(node).activeElement as HTMLElement;
    expect(chip.getAttribute('aria-label')).toBe('Pen: Coral, medium');
    const caption = root(node).querySelector<HTMLElement>('.caption')!;
    expect(pens.hidden).toBe(true);
    expect(caption.hidden).toBe(false);

    chip.click();
    expect(chip.getAttribute('aria-expanded')).toBe('true');
    expect(pens.hidden).toBe(false);
    // The caption gives way to the popover, which is cut out of the layer
    // with the strip in its place.
    expect(caption.hidden).toBe(true);
    expect(layerOf(node).options.stripBoxes()).toHaveLength(2);
    // Focus starts on the picked swatch; the arrows move through the row.
    expect(focused().dataset.color).toBe(penColors[0].color);
    key(focused(), 'ArrowRight');
    expect(focused().dataset.color).toBe(sky);
    key(focused(), 'ArrowLeft');
    key(focused(), 'ArrowLeft');
    expect(focused().dataset.tool).toBe('eraser');
    // Escape closes the popover only, with focus back on the chip.
    key(focused(), 'Escape');
    expect(pens.hidden).toBe(true);
    expect(caption.hidden).toBe(false);
    expect(focused()).toBe(chip);
    expect(tool(node, 'annotate').getAttribute('aria-pressed')).toBe('true');

    // A pick closes it and shows on the chip; sizes ring like swatches.
    chip.click();
    pens.querySelector<HTMLElement>(`[data-color="${sky}"]`)!.click();
    expect(pens.hidden).toBe(true);
    expect(focused()).toBe(chip);
    expect(chip.getAttribute('aria-label')).toBe('Pen: Sky, medium');
    chip.click();
    pens.querySelector<HTMLElement>('[data-size="8"]')!.click();
    expect(chip.getAttribute('aria-label')).toBe('Pen: Sky, thick');
    const pressed = [...pens.querySelectorAll('[aria-pressed="true"]')];
    expect(pressed.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Sky',
      'Thick',
    ]);

    // A press outside closes it.
    chip.click();
    document.body.dispatchEvent(
      new Event('pointerdown', { bubbles: true, composed: true }),
    );
    expect(pens.hidden).toBe(true);
    expect(chip.getAttribute('aria-expanded')).toBe('false');
  });

  it('moves focus to Annotate when the chip goes inert under it', async () => {
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    await load(node, fakeDoc({} as AnnotationsRoot));
    const annotate = tool(node, 'annotate');
    const chip = tool(node, 'pen');
    const end = () =>
      (
        layerOf(node) as unknown as { options: { onAnnotateEnd: () => void } }
      ).options.onAnnotateEnd();

    // Escape on the page ends annotate mode with focus on the chip.
    annotate.click();
    chip.focus();
    expect(root(node).activeElement).toBe(chip);
    end();
    expect(chip.hasAttribute('inert')).toBe(true);
    expect(root(node).activeElement).toBe(annotate);

    // The same from inside the pen popover, which closes.
    annotate.click();
    chip.click();
    expect(root(node).activeElement).not.toBe(chip);
    end();
    expect(root(node).querySelector<HTMLElement>('.pens')!.hidden).toBe(true);
    expect(root(node).activeElement).toBe(annotate);
  });

  it('goes to the next open note from the count', async () => {
    const data = {} as AnnotationsRoot;
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    await load(node, fakeDoc(data));
    const count = root(node).querySelector<HTMLButtonElement>('.count')!;
    expect(count.disabled).toBe(true);
    addNote(data, note({ id: 'a', createdAt: 1 }));
    addNote(data, note({ id: 'b', createdAt: 2 }));
    (node as unknown as Internals).render();
    expect(count.disabled).toBe(false);
    expect(count.getAttribute('aria-label')).toBe('Go to next open note');
    const openNext = vi.fn(() => true);
    layerOf(node).openNext = openNext;
    tool(node, 'hide').click();
    count.click();
    expect(openNext).toHaveBeenLastCalledWith(1);
    // Going to a note shows the notes again.
    expect(tool(node, 'hide').getAttribute('aria-pressed')).toBe('false');
    count.dispatchEvent(
      new MouseEvent('click', { bubbles: true, shiftKey: true }),
    );
    expect(openNext).toHaveBeenLastCalledWith(-1);
    key(count, 'Enter', { shiftKey: true });
    expect(openNext).toHaveBeenCalledTimes(3);
    expect(openNext).toHaveBeenLastCalledWith(-1);
  });

  it('writes who resolves and the name a reply is posted under', async () => {
    const data = {} as AnnotationsRoot;
    addNote(data, note({ id: 'a' }));
    const doc = fakeDoc(data);
    const setResolved = vi.fn(() => true);
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    await load(node, doc, { setResolved });
    const { options } = layerOf(node);

    expect(options.resolve('a', true)).toBe(true);
    const me = identities.load()!;
    const [, , , by] = setResolved.mock.calls[0] as unknown as [
      unknown,
      string,
      boolean,
      { id: string; name: string },
    ];
    expect(by.id).toBe(me.id);
    // No saved name yet: the visitor's random one.
    expect(by.name).not.toBe('');

    expect(options.reply('a', 'Done, thanks', 'Grace')).toBe(true);
    const [reply] = Object.values(data.n_a.replies ?? {}) as Array<{
      name: string;
      author: string;
    }>;
    expect(reply).toMatchObject({ name: 'Grace', author: me.id });
    expect(identities.load()!.name).toBe('Grace');
    expect(doc.updates.at(-1)).toEqual([{ name: 'Grace' }]);
    options.resolve('a', false);
    expect(setResolved).toHaveBeenLastCalledWith(data, 'a', false, {
      id: me.id,
      name: 'Grace',
    });
  });

  it('tells the author what others did to their notes', async () => {
    localStorage.setItem(
      identityStorageKey,
      JSON.stringify({ id: 'me-1', name: 'Grace' }),
    );
    identities.forget();
    const data = {} as AnnotationsRoot;
    addNote(data, note({ id: 'mine', author: 'me-1', name: 'Grace' }));
    const reply = (id: string, author: string, name: string) =>
      addReply(data, 'mine', { id, author, name, text: 'Hi', createdAt: 2 });
    reply('r0', 'ana', 'Ana');
    const node = mount({ 'rpc-addr': 'http://127.0.0.1:1' });
    await load(node, fakeDoc(data));
    const said = vi.spyOn(
      (node as unknown as { core: { say: (text: string) => void } }).core,
      'say',
    );
    // Nothing on the first render.
    expect(status(node)).toBe('');

    // The visitor's own reply is never told back.
    reply('r1', 'me-1', 'Grace');
    remote(node);
    expect(said).not.toHaveBeenCalled();

    reply('r2', 'ana', 'Ana');
    remote(node);
    expect(said).toHaveBeenLastCalledWith('Ana replied to your note 1.');

    // The visitor's own resolve neither.
    setResolved(data, 'mine', true, { id: 'me-1', name: 'Grace' });
    (node as unknown as Internals).render();
    expect(said).toHaveBeenCalledTimes(1);

    setResolved(data, 'mine', false);
    remote(node);
    expect(said).toHaveBeenLastCalledWith('Your note 1 was reopened.');
    // A resolve from another tab of the same visitor is theirs too.
    setResolved(data, 'mine', true, { id: 'me-1', name: 'Grace' });
    remote(node);
    expect(said).toHaveBeenCalledTimes(2);
    setResolved(data, 'mine', false);
    remote(node);
    setResolved(data, 'mine', true, { id: 'ana', name: 'Ana' });
    remote(node);
    expect(said).toHaveBeenLastCalledWith('Ana resolved your note 1.');
    expect(said).toHaveBeenCalledTimes(4);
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
