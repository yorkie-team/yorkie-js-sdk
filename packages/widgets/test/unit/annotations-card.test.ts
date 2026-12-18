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
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ComposeCard,
  NoteCard,
  type NoteCardHooks,
} from '../../src/annotations/card';
import type { NoteView } from '../../src/annotations/model';

const note = (over: Partial<NoteView> = {}): NoteView => ({
  id: 'n1',
  number: 2,
  authorId: 'a1',
  name: 'Lucky Seal',
  color: '#e5484d',
  text: 'Tighten this heading',
  createdAt: Date.now(),
  x: 1,
  y: 1,
  w: 0,
  strokes: [],
  replies: [],
  earlier: 0,
  resolved: false,
  mine: false,
  ...over,
});

const state = { playing: false, canReplay: false };

// Each card's ids are fixed, and jsdom finds an id through the document:
// only one card may be on the page at a time.
afterEach(() => document.body.replaceChildren());

/**
 * `make` builds a note card with spied hooks; `saved` is the name this
 * browser has saved.
 */
function make(saved = '') {
  const names = { saved, fallback: 'Tidy Quail' };
  const hooks = {
    close: vi.fn(),
    replay: vi.fn(),
    resolve: vi.fn(),
    remove: vi.fn(() => true),
    reply: vi.fn(() => true),
    step: vi.fn(),
    names: vi.fn(() => ({ ...names })),
    say: vi.fn(),
  } satisfies NoteCardHooks;
  const card = new NoteCard(hooks);
  document.body.append(card.el);
  const $ = <T extends Element>(s: string) => card.el.querySelector(s) as T;
  return { card, hooks, names, $ };
}

describe('annotations note card', () => {
  it('says who resolved the note and when', () => {
    const { card, $ } = make();
    // A time later today would read as now.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 18, 15, 0));
    const at = new Date(2026, 11, 18, 12, 4);
    card.show(
      note({
        resolved: true,
        resolvedBy: { name: 'Ana' },
        resolvedAt: at.getTime(),
      }),
      state,
    );
    const line = $<HTMLElement>('.state');
    expect(line.hidden).toBe(false);
    expect(line.textContent).toBe('Resolved by Ana · 12:04');
    expect(line.querySelector('time')!.dateTime).toBe(at.toISOString());
    expect(card.el.getAttribute('aria-describedby')).toContain(line.id);

    card.show(note({ resolved: true }), state);
    expect(line.textContent).toBe('Resolved');
    card.show(note({ resolved: true, resolvedBy: { name: 'Ana' } }), state);
    expect(line.textContent).toBe('Resolved by Ana');

    card.show(note(), state);
    expect(line.hidden).toBe(true);
    expect(line.textContent).toBe('');
    vi.useRealTimers();
  });

  it('asks for a name with the reply only until one is saved', () => {
    const { card, hooks, names, $ } = make();
    card.show(note(), state);
    const field = $<HTMLElement>('.name-field');
    const name = $<HTMLInputElement>('#reply-name');
    expect(field.hidden).toBe(false);
    expect($<HTMLElement>('.name-note').hidden).toBe(false);
    expect(name.value).toBe('');
    expect(name.placeholder).toBe('Your name (else Tidy Quail)');

    name.value = 'Ana';
    $<HTMLTextAreaElement>('#reply-text').value = 'Agreed';
    names.saved = 'Ana';
    $<HTMLFormElement>('form').requestSubmit();
    expect(hooks.reply).toHaveBeenCalledWith('Agreed', 'Ana');
    // The name is saved now, so the field steps aside.
    expect(field.hidden).toBe(true);
    expect($<HTMLElement>('.name-note').hidden).toBe(true);

    $<HTMLTextAreaElement>('#reply-text').value = 'Again';
    $<HTMLFormElement>('form').requestSubmit();
    expect(hooks.reply).toHaveBeenLastCalledWith('Again', '');
  });

  it('hides the name field when a name is saved', () => {
    const { card, hooks, $ } = make('Ana');
    card.show(note(), state);
    expect($<HTMLElement>('.name-field').hidden).toBe(true);
    $<HTMLTextAreaElement>('#reply-text').value = 'Hi';
    $<HTMLFormElement>('form').requestSubmit();
    expect(hooks.reply).toHaveBeenCalledWith('Hi', '');
  });

  it('keeps the reply shortcut under the field, not in it', () => {
    const { card, $ } = make();
    card.show(note(), state);
    const text = $<HTMLTextAreaElement>('#reply-text');
    const keys = $<HTMLElement>('.keys');
    expect(text.placeholder).toBe('Add a reply');
    expect(keys.textContent).toMatch(/^(⌘ Enter|Ctrl\+Enter) to reply$/);
    expect(text.getAttribute('aria-describedby')).toBe(keys.id);
  });

  it('steps to the previous and next open note when there is one', () => {
    const { card, hooks, $ } = make();
    const nav = $<HTMLElement>('.nav');
    card.show(note(), state);
    expect(nav.hidden).toBe(true);
    card.show(note(), { ...state, position: { index: 1, total: 1 } });
    expect(nav.hidden).toBe(true);

    card.show(note(), { ...state, position: { index: 2, total: 5 } });
    expect(nav.hidden).toBe(false);
    expect($('#note-pos').textContent).toBe('Open note 2 of 5');
    expect(nav.getAttribute('aria-labelledby')).toBe('note-pos');
    $<HTMLButtonElement>('.prev').click();
    expect(hooks.step).toHaveBeenLastCalledWith(-1);
    $<HTMLButtonElement>('.next').click();
    expect(hooks.step).toHaveBeenLastCalledWith(1);
    expect($('.prev').getAttribute('aria-label')).toBe('Previous open note');
    expect($('.next').getAttribute('aria-label')).toBe('Next open note');

    // A resolved note is not among the open ones.
    card.show(note({ resolved: true }), {
      ...state,
      position: { index: 0, total: 3 },
    });
    expect($('#note-pos').textContent).toBe('3 open notes');
  });
});

describe('annotations compose card', () => {
  const make = () => {
    const hooks = { post: vi.fn(() => true), discard: vi.fn() };
    const card = new ComposeCard(hooks);
    document.body.append(card.el);
    const $ = <T extends Element>(s: string) => card.el.querySelector(s) as T;
    return { card, hooks, $ };
  };

  it('names the random name in the placeholder, not as a value', () => {
    const { card, $ } = make();
    card.open('', 'Amber Otter');
    const name = $<HTMLInputElement>('#compose-name');
    expect(name.value).toBe('');
    expect(name.placeholder).toBe('Your name (else Amber Otter)');
    expect($('.hint').textContent).toBe(
      'Your name is shown with the note and saved in this browser.',
    );
  });

  it('shows the armed Escape until disarmed or closed', () => {
    const { card, $ } = make();
    card.open('Ana', 'Amber Otter');
    const line = $<HTMLElement>('.armed');
    const hint = $<HTMLElement>('.hint');
    const discard = $<HTMLButtonElement>('.discard');
    expect(line.hidden).toBe(true);

    card.setArmed(true);
    expect(line.hidden).toBe(false);
    expect(line.textContent).toBe('Press Esc again to discard.');
    expect(hint.hidden).toBe(true);
    expect(discard.hasAttribute('data-armed')).toBe(true);

    card.setArmed(false);
    expect(line.hidden).toBe(true);
    expect(hint.hidden).toBe(false);
    expect(discard.hasAttribute('data-armed')).toBe(false);

    card.setArmed(true);
    card.close();
    expect(line.hidden).toBe(true);
    expect(discard.hasAttribute('data-armed')).toBe(false);
  });
});
