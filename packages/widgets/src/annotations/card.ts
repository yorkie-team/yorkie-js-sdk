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
import { el, fromTemplate } from '../dom';
import { timeFace } from '../format';
import { nameMax } from '../identity';
import { textOn } from '../presence/names';
import { textMax, type NoteView } from './model';

const closeIcon = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>`;
const playIcon = `<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="currentColor"><path d="M4.5 2.8v10.4L13 8z"/></svg>`;
const stopIcon = `<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="currentColor"><rect x="3.5" y="3.5" width="9" height="9" rx="1"/></svg>`;
const prevIcon = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10l4-4 4 4"/></svg>`;
const nextIcon = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>`;
// Drawn 22px wide so the line's text starts under the author's name.
const checkIcon = `<svg viewBox="0 0 22 16" width="22" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 8.5l3 3 6-7"/></svg>`;

// An armed Delete goes back to Delete after this long (ms), as in comments.
const disarmAfter = 12000;

/**
 * `isMac` decides whether a shortcut hint says ⌘ or Ctrl.
 */
function isMac(): boolean {
  const nav = navigator as Navigator & {
    userAgentData?: { platform: string };
  };
  return /mac/i.test(nav.userAgentData?.platform ?? nav.platform ?? '');
}

/**
 * `composing` reports whether a key event belongs to an IME composition,
 * whose Enter commits a syllable rather than submitting.
 */
export function composing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

/**
 * `keysHint` is the reply shortcut as the line under the field says it.
 */
function keysHint(): string {
  return isMac() ? '⌘ Enter to reply' : 'Ctrl+Enter to reply';
}

/**
 * `namePlaceholder` is a name field's placeholder: the name a post or reply
 * goes out under when the field is left empty.
 */
export function namePlaceholder(fallback: string): string {
  return `Your name (else ${fallback})`;
}

/**
 * `timeText` is a note or reply time as the card shows it: `14:02` today,
 * `DEC 09` earlier this year, with the full time in `label`.
 */
function timeText(ms: number): { text: string; label: string; iso: string } {
  const face = timeFace(ms);
  return { text: face.tiles.join(''), label: face.label, iso: face.iso };
}

/**
 * `fillTime` sets a `<time>` to `ms`.
 */
function fillTime(node: HTMLTimeElement, ms: number): void {
  const t = timeText(ms);
  node.textContent = t.text;
  node.title = t.label;
  node.dateTime = t.iso;
  node.hidden = !t.text;
}

export type NoteCardHooks = {
  close: () => void;
  // Starts or stops the replay.
  replay: (play: boolean) => void;
  resolve: (resolved: boolean) => void;
  remove: () => boolean;
  // Sends a reply. `name` is what the reply's name field holds, '' while
  // the field is hidden because this browser has a saved name.
  reply: (text: string, name: string) => boolean;
  // Opens the next (1) or previous (-1) open note.
  step: (direction: 1 | -1) => void;
  // The name saved in this browser ('' before the first post or reply) and
  // the visitor's random one.
  names: () => { saved: string; fallback: string };
  say: (text: string) => void;
};

/**
 * `NoteCardState` is what the card shows besides the note itself.
 */
export type NoteCardState = {
  playing: boolean;
  // Whether the replay is offered: a sketch, and motion allowed.
  canReplay: boolean;
  // The area's width now and when the note was drawn, when they differ
  // past the limit.
  drift?: { drawn: number; now: number };
  // This note's place among the open notes, from 1 (0 when the note is not
  // open), and how many there are. Previous and next show past one.
  position?: { index: number; total: number };
};

const noteShell = `
<section class="card note" role="dialog" aria-modal="false" aria-labelledby="note-who" aria-describedby="note-state note-text" tabindex="-1">
  <div class="head">
    <span class="num" aria-hidden="true"></span>
    <h2 class="who" id="note-who"></h2>
    <time class="when"></time>
    <div class="nav" role="group" aria-labelledby="note-pos" hidden>
      <span class="sr" id="note-pos"></span>
      <button class="icon prev" type="button" aria-label="Previous open note" title="Previous open note">${prevIcon}</button>
      <button class="icon next" type="button" aria-label="Next open note" title="Next open note">${nextIcon}</button>
    </div>
    <button class="icon close" type="button" aria-label="Close" title="Close (Esc)">${closeIcon}</button>
  </div>
  <p class="state" id="note-state" hidden>${checkIcon}<span class="by"></span></p>
  <p class="drift-note" hidden></p>
  <p class="text" id="note-text"></p>
  <div class="actions">
    <button class="btn replay" type="button"></button>
    <button class="btn resolve" type="button"></button>
    <button class="btn delete" type="button" hidden>Delete</button>
  </div>
  <p class="earlier" hidden></p>
  <ol class="replies" aria-label="Replies" hidden></ol>
  <form class="reply-form" novalidate>
    <div class="name-field" hidden>
      <label class="sr" for="reply-name">Your name</label>
      <input id="reply-name" maxlength="${nameMax}" autocomplete="nickname" spellcheck="false" aria-describedby="reply-name-note">
    </div>
    <label class="sr" for="reply-text">Reply</label>
    <textarea id="reply-text" rows="1" maxlength="${textMax}" placeholder="Add a reply" aria-describedby="reply-keys"></textarea>
    <p class="hint name-note" id="reply-name-note" hidden>Your name is shown with your reply and saved in this browser.</p>
    <p class="error" role="alert" hidden></p>
    <div class="row">
      <p class="hint keys" id="reply-keys"></p>
      <button class="btn primary" type="submit">Reply</button>
    </div>
  </form>
</section>`;

/**
 * `NoteCard` is the dialog a marker opens: the note's text, its author
 * and time, the replay, its replies, Resolve or Reopen, and Delete for
 * the author. It is non-modal: the page stays usable around it.
 */
export class NoteCard {
  readonly el: HTMLElement;
  id?: string;

  private readonly hooks: NoteCardHooks;
  private num: HTMLElement;
  private who: HTMLElement;
  private when: HTMLTimeElement;
  private nav: HTMLElement;
  private pos: HTMLElement;
  private state: HTMLElement;
  private stateText: HTMLElement;
  private driftNote: HTMLElement;
  private text: HTMLElement;
  private replayButton: HTMLButtonElement;
  private resolveButton: HTMLButtonElement;
  private deleteButton: HTMLButtonElement;
  private earlier: HTMLElement;
  private replies: HTMLOListElement;
  private form: HTMLFormElement;
  private nameField: HTMLElement;
  private nameNote: HTMLElement;
  private nameInput: HTMLInputElement;
  private input: HTMLTextAreaElement;
  private error: HTMLElement;
  private playing = false;
  private resolved = false;
  private disarmTimer?: ReturnType<typeof setTimeout>;

  constructor(hooks: NoteCardHooks) {
    this.hooks = hooks;
    this.el = fromTemplate(noteShell).firstElementChild as HTMLElement;
    this.el.hidden = true;
    const $ = <T extends Element>(s: string) => this.el.querySelector(s) as T;
    this.num = $('.num');
    this.who = $('.who');
    this.when = $('.when');
    this.nav = $('.nav');
    this.pos = $('#note-pos');
    this.state = $('.state');
    this.stateText = $('.state .by');
    this.driftNote = $('.drift-note');
    this.text = $('.text');
    this.replayButton = $('.replay');
    this.resolveButton = $('.resolve');
    this.deleteButton = $('.delete');
    this.earlier = $('.earlier');
    this.replies = $('.replies');
    this.form = $('form');
    this.nameField = $('.name-field');
    this.nameNote = $('.name-note');
    this.nameInput = $('#reply-name');
    this.input = $('textarea');
    this.error = $('.error');
    $('.keys').textContent = keysHint();

    $<HTMLButtonElement>('.close').addEventListener('click', () =>
      hooks.close(),
    );
    $<HTMLButtonElement>('.prev').addEventListener('click', () =>
      hooks.step(-1),
    );
    $<HTMLButtonElement>('.next').addEventListener('click', () =>
      hooks.step(1),
    );
    this.replayButton.addEventListener('click', () =>
      hooks.replay(!this.playing),
    );
    this.resolveButton.addEventListener('click', () =>
      hooks.resolve(!this.resolved),
    );
    this.deleteButton.addEventListener('click', () => this.onDelete());
    this.deleteButton.addEventListener('blur', () => this.disarm());
    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.send();
    });
    this.input.addEventListener('keydown', (event) => {
      if (composing(event)) return;
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        this.send();
      }
    });
    this.nameInput.addEventListener('keydown', (event) => {
      if (composing(event)) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        this.input.focus();
      }
    });
  }

  /**
   * `show` fills the card with `note`. A different note clears the reply
   * being typed and any error.
   */
  show(note: NoteView, state: NoteCardState): void {
    if (this.id !== note.id) {
      this.input.value = '';
      this.setError('');
      this.disarm();
    }
    this.id = note.id;
    this.el.hidden = false;
    this.num.textContent = String(note.number);
    this.num.style.setProperty('--c', note.color);
    this.num.style.setProperty('--t', textOn(note.color));
    this.who.textContent = note.name;
    this.who.setAttribute('aria-label', `Note ${note.number} by ${note.name}`);
    fillTime(this.when, note.createdAt);
    this.renderPosition(state.position);
    this.resolved = note.resolved;
    this.renderState(note);
    this.text.textContent = note.text;
    this.text.hidden = !note.text;
    if (state.drift) {
      this.driftNote.textContent = `Drawn when this area was ${Math.round(
        state.drift.drawn,
      )}px wide; it is ${Math.round(
        state.drift.now,
      )}px now, so the sketch may not line up.`;
    }
    this.driftNote.hidden = !state.drift;
    this.replayButton.hidden = !state.canReplay;
    this.setPlaying(state.playing);
    this.resolveButton.textContent = note.resolved ? 'Reopen' : 'Resolve';
    this.deleteButton.hidden = !note.mine;
    this.renderReplies(note);
    this.syncName();
  }

  /**
   * `hide` closes the card.
   */
  hide(): void {
    this.el.hidden = true;
    this.id = undefined;
    this.disarm();
  }

  /**
   * `setPlaying` shows the replay button as playing or not.
   */
  setPlaying(playing: boolean): void {
    this.playing = playing;
    this.el.classList.toggle('playing', playing);
    this.replayButton.replaceChildren(
      fromTemplate(playing ? stopIcon : playIcon),
      document.createTextNode(playing ? 'Stop' : 'Replay'),
    );
    this.replayButton.setAttribute(
      'aria-label',
      playing ? 'Stop the replay' : 'Replay the sketch',
    );
  }

  /**
   * `setError` shows `text` under the reply field.
   */
  setError(text: string): void {
    this.error.textContent = text;
    this.error.hidden = !text;
  }

  /**
   * `renderPosition` shows Previous and Next when there is another open
   * note, with the note's place among them for screen readers.
   */
  private renderPosition(position: NoteCardState['position']): void {
    const shown = !!position && position.total > 1;
    this.nav.hidden = !shown;
    if (!shown) {
      this.pos.textContent = '';
      return;
    }
    const { index, total } = position;
    this.pos.textContent =
      index > 0 ? `Open note ${index} of ${total}` : `${total} open notes`;
  }

  /**
   * `renderState` shows who resolved the note and when, as far as known.
   */
  private renderState(note: NoteView): void {
    this.state.hidden = !note.resolved;
    if (!note.resolved) {
      this.stateText.replaceChildren();
      return;
    }
    const parts: Array<Node | string> = [];
    if (note.resolvedBy) {
      parts.push('Resolved by ', el('b', undefined, note.resolvedBy.name));
    } else {
      parts.push('Resolved');
    }
    if (note.resolvedAt !== undefined) {
      const when = document.createElement('time');
      fillTime(when, note.resolvedAt);
      if (!when.hidden) parts.push(' · ', when);
    }
    this.stateText.replaceChildren(...parts);
  }

  /**
   * `syncName` shows the reply's name field only while this browser has no
   * saved name, with the name a reply would go out under as placeholder.
   */
  private syncName(): void {
    const { saved, fallback } = this.hooks.names();
    const ask = !saved;
    this.nameField.hidden = !ask;
    this.nameNote.hidden = !ask;
    this.nameInput.placeholder = namePlaceholder(fallback);
  }

  private renderReplies(note: NoteView): void {
    const items = note.replies.map((reply) => {
      const li = el('li');
      const by = el('div', 'by');
      const t = timeText(reply.createdAt);
      const when = el('span', undefined, t.text);
      when.title = t.label;
      by.append(el('b', undefined, reply.name), when);
      li.append(by, el('p', undefined, reply.text));
      return li;
    });
    this.replies.replaceChildren(...items);
    this.replies.hidden = items.length === 0;
    this.earlier.hidden = note.earlier === 0;
    this.earlier.textContent =
      note.earlier === 1
        ? '1 earlier reply is not shown.'
        : `${note.earlier} earlier replies are not shown.`;
  }

  private send(): void {
    const text = this.input.value;
    if (!text.trim()) {
      this.setError('Write a reply first.');
      this.input.focus();
      return;
    }
    const name = this.nameField.hidden ? '' : this.nameInput.value;
    if (!this.hooks.reply(text, name)) {
      this.setError('Couldn’t send your reply. Try again.');
      return;
    }
    this.input.value = '';
    this.setError('');
    this.hooks.say('Reply sent.');
    // A name sent with the reply is saved now: the field steps aside.
    this.syncName();
  }

  private onDelete(): void {
    if (!this.deleteButton.hasAttribute('data-armed')) {
      this.deleteButton.setAttribute('data-armed', '');
      this.deleteButton.textContent = 'Confirm';
      this.deleteButton.setAttribute('aria-label', 'Confirm delete');
      this.hooks.say('Press again to delete the note.');
      this.disarmTimer = setTimeout(() => this.disarm(), disarmAfter);
      return;
    }
    this.disarm();
    if (!this.hooks.remove()) {
      this.setError('Couldn’t delete the note. Try again.');
    }
  }

  private disarm(): void {
    clearTimeout(this.disarmTimer);
    if (!this.deleteButton.hasAttribute('data-armed')) return;
    this.deleteButton.removeAttribute('data-armed');
    this.deleteButton.textContent = 'Delete';
    this.deleteButton.removeAttribute('aria-label');
  }
}

export type ComposeHooks = {
  post: (name: string, text: string) => boolean;
  discard: () => void;
};

const composeShell = `
<section class="card compose" role="dialog" aria-modal="false" aria-label="New note">
  <form novalidate>
    <label class="sr" for="compose-name">Your name</label>
    <input id="compose-name" maxlength="${nameMax}" autocomplete="nickname" spellcheck="false">
    <label class="sr" for="compose-text">Note</label>
    <textarea id="compose-text" rows="2" maxlength="${textMax}" placeholder="Add a note"></textarea>
    <p class="hint" id="compose-hint">Your name is shown with the note and saved in this browser.</p>
    <p class="armed" hidden>Press Esc again to discard.</p>
    <p class="error" role="alert" hidden></p>
    <div class="row">
      <button class="btn discard" type="button">Discard</button>
      <button class="btn primary" type="submit">Post</button>
    </div>
  </form>
</section>`;

/**
 * `ComposeCard` is the dialog beside an unposted sketch or pin: a name,
 * the note's text, Post and Discard.
 */
export class ComposeCard {
  readonly el: HTMLElement;
  private readonly hooks: ComposeHooks;
  private nameInput: HTMLInputElement;
  private input: HTMLTextAreaElement;
  private hint: HTMLElement;
  private armedLine: HTMLElement;
  private discardButton: HTMLButtonElement;
  private error: HTMLElement;

  constructor(hooks: ComposeHooks) {
    this.hooks = hooks;
    this.el = fromTemplate(composeShell).firstElementChild as HTMLElement;
    this.el.hidden = true;
    const $ = <T extends Element>(s: string) => this.el.querySelector(s) as T;
    this.nameInput = $('input');
    this.input = $('textarea');
    this.hint = $('.hint');
    this.armedLine = $('.armed');
    this.discardButton = $('.discard');
    this.error = $('.error');
    this.input.setAttribute('aria-describedby', 'compose-hint');
    $<HTMLFormElement>('form').addEventListener('submit', (event) => {
      event.preventDefault();
      this.post();
    });
    this.discardButton.addEventListener('click', () => hooks.discard());
    this.input.addEventListener('keydown', (event) => {
      if (composing(event)) return;
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        this.post();
      }
    });
    this.nameInput.addEventListener('keydown', (event) => {
      if (composing(event)) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        this.input.focus();
      }
    });
  }

  /**
   * `open` shows the card. The name field starts with the saved name, or
   * empty with a placeholder naming the random name it would post under.
   */
  open(saved: string, fallback: string): void {
    if (!this.el.hidden) return;
    this.el.hidden = false;
    if (!this.nameInput.value) this.nameInput.value = saved;
    this.nameInput.placeholder = namePlaceholder(fallback);
  }

  /**
   * `close` hides the card and, unless `keep`, clears the text.
   */
  close(keep = false): void {
    this.el.hidden = true;
    if (!keep) this.input.value = '';
    this.setError('');
    this.setArmed(false);
  }

  /**
   * `setArmed` shows that the next Escape discards the note: a line in
   * place of the hint, and Discard in Danger. The layer announces it.
   */
  setArmed(armed: boolean): void {
    this.armedLine.hidden = !armed;
    this.hint.hidden = armed;
    this.discardButton.toggleAttribute('data-armed', armed);
  }

  /**
   * `isOpen` reports whether the card is shown.
   */
  get isOpen(): boolean {
    return !this.el.hidden;
  }

  /**
   * `text` is the note being typed.
   */
  get text(): string {
    return this.input.value;
  }

  /**
   * `text` puts back a note's text, after the server refused it.
   */
  set text(value: string) {
    this.input.value = value;
  }

  /**
   * `focus` moves focus to the text field.
   */
  focus(): void {
    this.input.focus({ preventScroll: true });
  }

  /**
   * `setError` shows `text` above the buttons.
   */
  setError(text: string): void {
    this.error.textContent = text;
    this.error.hidden = !text;
  }

  private post(): void {
    if (!this.hooks.post(this.nameInput.value, this.input.value)) return;
    this.input.value = '';
    this.setError('');
  }
}
