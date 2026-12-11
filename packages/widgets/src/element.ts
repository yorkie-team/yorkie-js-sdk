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
import type { Document } from '@yorkie-js/sdk';
import { styles } from './styles';
import { IdentityStore, identityStorageKey, nameMax, newId } from './identity';
import { el, fromTemplate } from './dom';
import { renderFlaps, unfoldBoard } from './flaps';
import { Phase, Sdk, Session, WidgetCore, widgetAttributes } from './widget';
import {
  addComment,
  bodyMax,
  cleanBody,
  CommentsRoot,
  CommentView,
  reactionEmojis,
  ReactionEmoji,
  readComments,
  removeComment,
  toggleReaction,
} from './thread';
import {
  announcement,
  digits,
  displayName,
  reactionLabel,
  timeFace,
} from './format';

export { defaultRpcAddr } from './widget';
export {
  contrast,
  groundOf,
  isDarkHost,
  isLightBoard,
  parsePaint,
} from './theme';
export type { Paint } from './theme';

const announceEvery = 4000;
const arrivalLasts = 3600;

// Arrivals closer together than this are one burst, marked once.
const burstWindow = 1000;
const disarmAfter = 12000;
const stallAfter = 10000;
const pageSize = 50;
// Live arrivals widen the window at most this far, so one bulk write of
// thousands of comments cannot render them all in an open tab.
const arrivalCeiling = 4 * pageSize;

// One identity per browser, shared by every widget on the page.
const identities = new IdentityStore();

type Chip = { button: HTMLButtonElement; count: HTMLSpanElement };

type Row = {
  id: string;
  li: HTMLLIElement;
  who: HTMLSpanElement;
  body: HTMLParagraphElement;
  sending: HTMLParagraphElement;
  rx: HTMLDivElement;
  chips: Map<ReactionEmoji, Chip>;
  add: HTMLButtonElement;
  side: HTMLDivElement;
  line: HTMLSpanElement;
  time: HTMLTimeElement;
  face: string;
  reactions: CommentView['reactions'];
  del?: HTMLButtonElement;
};

const shell = `
<section class="w" data-phase="idle" data-strip="quiet" aria-labelledby="heading">
  <h2 class="sr" id="heading">Comments</h2>
  <i class="probe" hidden></i>
  <div class="board">
    <span class="unit">
      <span class="dot" aria-hidden="true"></span>
      <span class="readers-label" aria-hidden="true">Reading now</span>
      <span class="flaps" data-count="readers" aria-hidden="true"></span>
      <span class="sr" data-sr="readers"></span>
    </span>
    <span class="pair">
      <span class="unit">
        <span class="comments-label" aria-hidden="true">Comments</span>
        <span class="flaps" data-count="comments" aria-hidden="true"></span>
        <span class="sr" data-sr="comments"></span>
      </span>
      <span class="end">
        <span class="status"></span>
        <button class="again" type="button" hidden>Try again</button>
      </span>
    </span>
  </div>
  <form class="compose" novalidate>
    <label class="sr" for="name">Your name</label>
    <input id="name" name="name" maxlength="${nameMax}" autocomplete="nickname"
      placeholder="Your name" spellcheck="false">
    <label class="sr" for="body">Comment</label>
    <textarea id="body" name="body" maxlength="${bodyMax}" rows="1"
      placeholder="Add a comment" aria-describedby="hint"></textarea>
    <button class="post" type="submit">Post</button>
    <p class="hint" id="hint"><span class="keys"></span><span class="left"></span></p>
    <p class="note" id="note">Your name is shown with your comment and saved in this browser.</p>
    <p class="error" role="alert" hidden></p>
  </form>
  <p class="notice" role="status" tabindex="-1" hidden></p>
  <ol class="rows" aria-label="Comments, newest first"></ol>
  <button class="older" type="button" hidden></button>
  <p class="foot"><a href="https://yorkie.dev" target="_blank" rel="noopener">Powered by Yorkie</a></p>
  <div class="sr" data-status aria-live="polite" aria-atomic="true"></div>
  <div class="sr" data-live aria-live="polite" aria-atomic="true"></div>
</section>`;

const addIcon = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor"
  stroke-width="1.4" stroke-linecap="round" aria-hidden="true" focusable="false">
  <path d="M13.5 8.5A5.5 5.5 0 1 1 7.5 2.5"/>
  <path d="M5.4 9.6c.6.9 1.5 1.4 2.6 1.4s2-.5 2.6-1.4"/>
  <path d="M5.8 6.3h.01M10.2 6.3h.01" stroke-width="1.9"/>
  <path d="M12.5 1v4.5M10.25 3.25h4.5"/>
</svg>`;

/**
 * `isMac` decides whether the shortcut hint says ⌘ or Ctrl. iPhone and iPad
 * are not Macs here: an on-screen keyboard has no ⌘ Enter, and the hint is
 * hidden on coarse pointers anyway.
 */
export function isMac(nav: Navigator = navigator): boolean {
  const data = (nav as Navigator & { userAgentData?: { platform: string } })
    .userAgentData;
  return /mac/i.test(data?.platform ?? nav.platform ?? '');
}

/**
 * `YorkieComments` is the `<yorkie-comments>` element: a live comment thread
 * with reactions and a "reading now" count for the page it sits on.
 *
 * Attributes: `api-key` (the project's public key), `rpc-addr` (defaults to
 * Yorkie's hosted API), `document-key` (defaults to one derived from the page
 * location) and `theme` (`light`, `dark` or `auto`). Attributes are read when
 * the widget connects, the first time it scrolls within 200px of the viewport.
 * Changing `api-key`, `rpc-addr` or `document-key` later connects again.
 */
export class YorkieComments extends HTMLElement {
  /**
   * `observedAttributes` lists the attributes followed after connect.
   */
  static get observedAttributes(): Array<string> {
    return [...widgetAttributes];
  }

  private core: WidgetCore<CommentsRoot>;
  private form: HTMLFormElement;
  private nameInput: HTMLInputElement;
  private bodyInput: HTMLTextAreaElement;
  private note: HTMLParagraphElement;
  private left: HTMLSpanElement;
  private error: HTMLParagraphElement;
  private notice: HTMLParagraphElement;
  private list: HTMLOListElement;
  private older: HTMLButtonElement;
  private live: HTMLDivElement;
  private arrival?: {
    li: HTMLLIElement;
    at: number;
    timer: ReturnType<typeof setTimeout>;
  };
  // Whether this thread has filled the board; it then stays open.
  private boardOpen = false;

  private rows = new Map<string, Row>();
  // Posted but not yet pushed: id to the body as posted.
  private pending = new Map<string, string>();
  private localIds = new Set<string>();
  private expanded = new Set<string>();
  private known = new Set<string>();
  private limit = pageSize;
  private counts: Record<'readers' | 'comments', number> = {
    readers: -1,
    comments: -1,
  };
  private renderQueued = false;
  private announceQueue: Array<string> = [];
  private announceTimer?: ReturnType<typeof setTimeout>;
  private disarmTimers = new Map<
    HTMLButtonElement,
    ReturnType<typeof setTimeout>
  >();
  private stalled = new Set<string>();
  private stallAnnounced = false;
  private leftBand = Infinity;
  private rxSeq = 0;
  private errorUntilLoad = false;

  constructor() {
    super();
    this.core = new WidgetCore<CommentsRoot>(this, shell, styles, {
      tag: 'yorkie-comments',
      keyNeeded: 'Comments need an API key. ',
      createDocument: (sdk, session, documentKey) =>
        this.createDocument(sdk, session, documentKey),
      onLoaded: () => this.onLoaded(),
      setReaders: (count) => this.setCount('readers', count),
      reset: () => this.reset(),
      showSetup: (message) => this.showSetup(message),
      hideSetup: () => this.hideSetup(),
      phaseChanged: (was, phase) => this.phaseChanged(was, phase),
      documentChanged: () => this.documentChanged(),
      onConnected: () => this.onConnected(),
      onDisconnected: () => this.onDisconnected(),
    });
    const $ = <T extends Element>(selector: string) => this.core.$<T>(selector);
    this.form = $('form');
    this.nameInput = $('#name');
    this.bodyInput = $('#body');
    this.note = $('.note');
    this.left = $('.left');
    this.error = $('.error');
    this.notice = $('.notice');
    this.list = $('.rows');
    this.older = $('.older');
    this.live = $('[data-live]');
    $<HTMLSpanElement>('.keys').textContent = isMac()
      ? '⌘ Enter to post'
      : 'Ctrl+Enter to post';

    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.post();
    });
    // Enter during IME composition (Korean, Japanese, Chinese) commits the
    // syllable; acting on it duplicates or strands the last one.
    const composing = (event: KeyboardEvent) =>
      event.isComposing || event.keyCode === 229;
    this.bodyInput.addEventListener('keydown', (event) => {
      if (composing(event)) return;
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        this.post();
      }
    });
    this.bodyInput.addEventListener('input', () => this.updateLeft());
    this.older.addEventListener('click', () => this.showOlder());
    this.nameInput.addEventListener('keydown', (event) => {
      if (composing(event)) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        this.bodyInput.focus();
      }
    });
    this.renderCount('readers');
    this.renderCount('comments');
  }

  /**
   * `session` is the current connection, if any.
   */
  private get session(): Session<CommentsRoot> | undefined {
    return this.core.session;
  }

  /**
   * `connectedCallback` renders the shell and waits for the widget to near
   * the viewport before connecting.
   */
  connectedCallback(): void {
    this.core.connected();
  }

  /**
   * `disconnectedCallback` releases the connection once the element has
   * left the document (a move within the page keeps it).
   */
  disconnectedCallback(): void {
    this.core.disconnected();
  }

  /**
   * `attributeChangedCallback` follows `theme` changes. A change to
   * `api-key`, `rpc-addr` or `document-key` leaves the setup message, or
   * drops the current thread and connects again: a framework that reuses
   * the element on another route must not post to the old page's thread.
   */
  attributeChangedCallback(name: string, old: unknown, value: unknown): void {
    this.core.attributeChanged(name, old, value);
  }

  /**
   * `createDocument` makes the thread's document and follows its changes,
   * syncs, refused writes and epoch mismatches.
   */
  private createDocument(
    sdk: Sdk,
    session: Session<CommentsRoot>,
    documentKey: string,
  ): Document<CommentsRoot> {
    const doc = new sdk.Document<CommentsRoot>(documentKey);
    session.unsubs.push(
      doc.subscribe((event) => {
        if (
          event.type === sdk.DocEventType.RemoteChange ||
          event.type === sdk.DocEventType.LocalChange ||
          event.type === sdk.DocEventType.Snapshot
        ) {
          this.scheduleRender();
        }
      }),
      doc.subscribe('sync', (event) => {
        if (event.value !== sdk.DocSyncStatus.Synced) return;
        // A push or pull went through, so the fresh attach worked.
        session.recovered = false;
        this.settlePending();
      }),
      doc.subscribe('write-rejected', () => {
        queueMicrotask(() => this.onRejected(session));
      }),
      doc.subscribe('epoch-mismatch', () => {
        queueMicrotask(() => this.onEpochMismatch(session));
      }),
    );
    return doc;
  }

  /**
   * `onLoaded` clears an error kept until the thread loads, then renders
   * the thread for the first time.
   */
  private onLoaded(): void {
    if (this.errorUntilLoad) this.showError('');
    this.render(true);
  }

  /**
   * `reset` drops the closed thread: pending posts, queued arrivals, rows,
   * counts and the composer's error.
   */
  private reset(): void {
    this.pending.clear();
    this.stalled.clear();
    this.stallAnnounced = false;
    // Arrivals queued from this thread are stale once it closes.
    this.announceQueue = [];
    clearTimeout(this.announceTimer);
    this.announceTimer = undefined;
    // A reconnect renders from scratch; never show the last session's rows.
    this.list.replaceChildren();
    this.rows.clear();
    this.expanded.clear();
    this.known.clear();
    this.limit = pageSize;
    this.older.hidden = true;
    this.setCount('readers', -1);
    this.setCount('comments', -1);
    this.showError('');
  }

  /**
   * `showSetup` shows the setup message in place of the composer and list.
   */
  private showSetup(message: Array<Node>): void {
    this.form.hidden = true;
    this.list.hidden = true;
    this.notice.replaceChildren(...message);
    this.notice.hidden = false;
  }

  /**
   * `hideSetup` brings the composer and list back.
   */
  private hideSetup(): void {
    this.form.hidden = false;
    this.list.hidden = false;
  }

  /**
   * `documentChanged` folds the board again: another thread earns its full
   * form on its own.
   */
  private documentChanged(): void {
    this.boardOpen = false;
    this.updateBoard();
  }

  /**
   * `phaseChanged` announces losing and regaining the connection, and
   * updates the notice and the rows' sending state.
   */
  private phaseChanged(was: Phase, phase: Phase): void {
    if (was === 'live' && phase === 'offline') {
      this.core.say(
        'Connection lost. Comments you post will send when you are back online.',
      );
    } else if (was === 'offline' && phase === 'live') {
      this.core.say('Back online.');
    }
    this.renderNotice();
    if (was !== phase && this.core.loaded) this.scheduleRender();
  }

  /**
   * `onConnected` follows the identity across tabs and fills in the saved
   * name. A move within the page keeps a name typed but not yet posted.
   */
  private onConnected(): void {
    window.addEventListener('storage', this.onStorage);
    if (!this.nameInput.value) {
      this.nameInput.value = identities.load()?.name ?? '';
    }
    this.updateNote();
  }

  /**
   * `onDisconnected` stops following the identity.
   */
  private onDisconnected(): void {
    window.removeEventListener('storage', this.onStorage);
  }

  // Another tab created or renamed the identity: converge on it.
  private onStorage = (event: StorageEvent) => {
    if (event.key !== identityStorageKey && event.key !== null) return;
    identities.forget();
    if (this.core.shadow.activeElement !== this.nameInput) {
      this.nameInput.value = identities.load()?.name ?? '';
    }
    this.updateNote();
    if (this.core.loaded) this.scheduleRender();
  };

  /**
   * `updateNote` shows the note on what happens to the name until a name is
   * saved in this browser, which only a post does.
   */
  private updateNote(): void {
    const saved = !!identities.load()?.name;
    this.note.hidden = saved;
    if (saved) this.nameInput.removeAttribute('aria-describedby');
    else this.nameInput.setAttribute('aria-describedby', 'note');
  }

  /**
   * `closeKeepingUnsaved` closes the session for a fresh attach, which drops
   * changes the server never stored. Unsaved comments go back into the
   * composer, ahead of any draft, before the close clears their rows. It
   * returns how many came back.
   */
  private closeKeepingUnsaved(): number {
    const unsaved = [...this.pending.values()];
    const draft = this.bodyInput.value.trim();
    const active = this.core.shadow.activeElement;
    const focused = this.list.contains(active) || active === this.older;
    this.core.close(false);
    if (unsaved.length > 0) {
      this.bodyInput.value = [...unsaved, draft].filter(Boolean).join('\n\n');
      this.updateLeft();
    }
    // The list just emptied under a focused chip, Delete or "Show older".
    if (focused) this.bodyInput.focus();
    return unsaved.length;
  }

  /**
   * `onRejected` handles a write the server refused. The SDK parks the
   * document after that: nothing syncs until it is attached again, and a
   * fresh attach drops the refused change.
   */
  private onRejected(session: Session<CommentsRoot>): void {
    if (this.session !== session) return;
    const unsaved = this.closeKeepingUnsaved();
    this.showError(
      unsaved === 0
        ? 'The server refused the last change, so it wasn’t saved. The thread may be full.'
        : this.bodyInput.value.length > bodyMax
          ? 'The server refused your comments, so they weren’t saved. They’re back in the box but over the length limit; shorten them before posting. The thread may be full.'
          : 'The server refused your comment, so it wasn’t saved. Your text is back in the box; the thread may be full.',
    );
    void this.core.connect();
  }

  /**
   * `onEpochMismatch` handles a thread the server compacted under this
   * session. The SDK stops syncing after that, so comments still sending
   * would wait for good: they go back into the composer, and the widget
   * attaches fresh once on its own. A fresh session that hits it again
   * before syncing anything waits for "Try again" instead of looping.
   */
  private onEpochMismatch(session: Session<CommentsRoot>): void {
    if (this.session !== session) return;
    const unsaved = this.closeKeepingUnsaved();
    if (unsaved > 0) {
      this.showError(
        unsaved === 1
          ? 'The thread reloaded before your comment was sent. Your text is back in the box; post it again.'
          : 'The thread reloaded before your comments were sent. Your text is back in the box; post it again.',
      );
    }
    if (session.recovered) {
      this.core.failure = 'The thread changed on the server.';
      this.core.setPhase('error');
      return;
    }
    this.core.say('The thread changed on the server. Reconnecting.');
    void this.core.connect(true);
  }

  private renderNotice(): void {
    if (this.core.phase === 'config') return;
    let text = '';
    // The action itself is the board's "Try again", beside the status word.
    if (this.core.phase === 'error') {
      text = `Couldn’t load comments. ${this.core.failure}`;
    } else if (!this.core.loaded) {
      text = this.core.phase === 'connecting' ? 'Loading comments…' : '';
    } else if (this.core.phase === 'offline') {
      text = 'You’re offline. Comments you post will send when you reconnect.';
    } else if (this.rows.size === 0) {
      text =
        'No comments yet. Say something, and everyone reading now will see it.';
    }
    if (!text) {
      this.notice.hidden = true;
      this.restoreFocus();
      return;
    }
    if (this.notice.textContent !== text) {
      this.notice.replaceChildren(document.createTextNode(text));
    }
    this.notice.hidden = false;
    this.restoreFocus();
  }

  /**
   * `restoreFocus` keeps focus somewhere sensible after "Try again": on the
   * notice while loading, back on the board's "Try again" if it fails again,
   * and on the comment field once the thread loads.
   */
  private restoreFocus(): void {
    if (!this.core.refocus) return;
    if (!this.core.again.hidden) {
      this.core.again.focus();
      this.core.refocus = false;
    } else if (!this.notice.hidden) {
      this.notice.focus();
    } else if (this.core.loaded) {
      this.bodyInput.focus();
      this.core.refocus = false;
    }
  }

  private scheduleRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    queueMicrotask(() => {
      this.renderQueued = false;
      this.render(false);
    });
  }

  private render(initial: boolean): void {
    const doc = this.session?.doc;
    if (!doc || !this.core.loaded) return;
    const viewer = identities.load()?.id;
    const views = readComments(doc.getRoot(), viewer);

    // Comments that landed since the last render. They join the top without
    // pushing a row the reader already sees into "older".
    const fresh = new Set<string>();
    if (initial) {
      this.limit = pageSize;
    } else {
      for (const view of views) {
        if (!this.known.has(view.id)) fresh.add(view.id);
      }
      this.limit = Math.max(
        this.limit,
        Math.min(this.limit + fresh.size, arrivalCeiling),
      );
    }
    this.known = new Set(views.map((view) => view.id));
    const shown = views.slice(0, this.limit);

    const arrived: Array<string> = [];
    for (const view of views) {
      if (fresh.has(view.id) && !this.localIds.has(view.id)) {
        arrived.push(displayName(view.authorName));
      }
    }
    // Drop rows that left before reordering. A stale row still in the list
    // shifts every later index, so each row below it was moved, and moving
    // a row takes keyboard focus out of it.
    const seen = new Set(shown.map((view) => view.id));
    for (const [id, row] of this.rows) {
      if (seen.has(id)) continue;
      // Someone else deleted the row under keyboard focus: keep focus in
      // the list, as a local delete does.
      if (row.li.contains(this.core.shadow.activeElement)) {
        const next = row.li.nextElementSibling ?? row.li.previousElementSibling;
        const target = next?.querySelector<HTMLElement>('button:not([hidden])');
        (target ?? this.bodyInput).focus();
      }
      row.li.remove();
      this.rows.delete(id);
      this.expanded.delete(id);
    }
    // A burst (a seed, a bulk write, a catch-up after a reconnect) marks
    // only its newest row; a stack of washes and flipping tiles read as
    // noise rather than as an arrival.
    let newest: CommentView | undefined;
    for (const view of shown) {
      if (!fresh.has(view.id) || this.localIds.has(view.id)) continue;
      if (!newest || view.createdAt > newest.createdAt) newest = view;
    }
    shown.forEach((view, index) => {
      let row = this.rows.get(view.id);
      if (!row) {
        row = this.createRow(view);
        this.rows.set(view.id, row);
        if (view === newest) this.arrive(row.li, true);
      }
      this.updateRow(row, view, viewer);
      const at = this.list.children[index];
      if (at !== row.li) this.list.insertBefore(row.li, at ?? null);
    });
    for (const id of this.pending.keys()) {
      if (!this.known.has(id)) this.pending.delete(id);
    }
    for (const id of this.localIds) {
      if (!this.known.has(id)) this.localIds.delete(id);
    }
    const hidden = views.length - shown.length;
    const next = Math.min(pageSize, hidden);
    this.older.hidden = hidden === 0;
    this.older.textContent =
      next === 1 ? 'Show 1 older comment' : `Show ${next} older comments`;
    this.setCount('comments', views.length);
    this.renderNotice();
    if (arrived.length) this.announce(arrived);
  }

  /**
   * `showOlder` reveals the next page of older comments and moves focus to
   * the first of them, so a keyboard user continues where the list grew.
   */
  private showOlder(): void {
    const first = this.list.children.length;
    this.limit += pageSize;
    this.render(false);
    const row = this.list.children[first] as HTMLElement | undefined;
    row?.focus();
  }

  private createRow(view: CommentView): Row {
    const li = el('li', 'row');
    li.tabIndex = -1;
    const who = el('span', 'who');
    const msg = el('div', 'msg');
    const body = el('p', 'body', view.body);
    const sending = el('p', 'sending');
    sending.hidden = true;
    const rx = el('div', 'rx');
    rx.id = `rx-${++this.rxSeq}`;
    rx.setAttribute('role', 'group');
    rx.setAttribute('aria-label', 'Reactions');
    rx.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !this.expanded.has(view.id)) return;
      event.preventDefault();
      event.stopPropagation();
      this.expanded.delete(view.id);
      this.render(false);
      this.rows.get(view.id)?.add.focus();
    });

    const chips = new Map<ReactionEmoji, Chip>();
    for (const emoji of reactionEmojis) {
      const button = el('button', 'chip');
      button.type = 'button';
      const glyph = el('span', 'e', emoji);
      glyph.setAttribute('aria-hidden', 'true');
      const count = el('span');
      count.setAttribute('aria-hidden', 'true');
      button.append(glyph, count);
      button.addEventListener('click', () => this.react(view.id, emoji));
      rx.append(button);
      chips.set(emoji, { button, count });
    }
    const add = el('button', 'add');
    add.type = 'button';
    add.setAttribute('aria-label', 'Add reaction');
    add.setAttribute('aria-controls', rx.id);
    add.append(fromTemplate(addIcon));
    add.addEventListener('click', () => {
      const open = !this.expanded.has(view.id);
      if (open) this.expanded.add(view.id);
      else this.expanded.delete(view.id);
      this.render(false);
      // Opening moves focus to the first choice; Escape brings it back.
      if (open)
        this.rows.get(view.id)?.chips.get(reactionEmojis[0])?.button.focus();
    });
    rx.append(add);
    msg.append(body, sending, rx);

    const side = el('div', 'side');
    const line = el('span', 'line');
    const time = el('time', 't');
    line.append(time);
    side.append(line);
    li.append(who, msg, side);
    return {
      id: view.id,
      li,
      who,
      body,
      sending,
      rx,
      chips,
      add,
      side,
      line,
      time,
      face: '',
      reactions: view.reactions,
    };
  }

  private updateRow(row: Row, view: CommentView, viewer?: string): void {
    const name = displayName(view.authorName);
    if (row.who.textContent !== name) row.who.textContent = name;
    if (row.body.textContent !== view.body) row.body.textContent = view.body;

    const pending = this.pending.has(view.id);
    // The visitor's own row lands like anyone else's once the server has it.
    if (!pending && row.li.classList.contains('pending')) this.arrive(row.li);
    row.li.classList.toggle('pending', pending);
    row.sending.hidden = !pending;
    row.sending.textContent =
      this.core.phase === 'offline'
        ? 'Waiting for connection…'
        : this.stalled.has(view.id)
          ? 'Still sending. Check your connection.'
          : 'Sending…';

    const face = timeFace(view.createdAt);
    const faceKey = face.tiles.join('');
    if (faceKey !== row.face) {
      row.face = faceKey;
      row.time.dateTime = face.iso;
      row.time.title = face.label;
      const tiles = el('span');
      tiles.setAttribute('aria-hidden', 'true');
      tiles.style.display = 'contents';
      face.tiles.forEach((ch, i) => {
        if (ch === ':' || ch === '’') tiles.append(el('i', undefined, ch));
        // A flex container drops a plain space; a no-break one keeps it.
        else if (ch === ' ') tiles.append(el('i', undefined, '\u00a0'));
        else {
          const tile = el('b', undefined, ch);
          tile.style.setProperty('--i', String(i));
          tiles.append(tile);
        }
      });
      row.time.replaceChildren(tiles, el('span', 'sr', face.label));
    }

    const expanded = this.expanded.has(view.id);
    row.reactions = view.reactions;
    for (const { emoji, count, mine } of view.reactions) {
      const chip = row.chips.get(emoji)!;
      chip.button.hidden = count === 0 && !expanded;
      chip.button.setAttribute('aria-pressed', String(mine));
      chip.button.setAttribute('aria-label', reactionLabel(emoji, count, mine));
      chip.count.textContent = count > 0 ? String(count) : '';
    }
    row.add.setAttribute('aria-expanded', String(expanded));
    // With no reaction showing, add joins the time line instead of taking a
    // line of its own. It leads the time, so times stay right-aligned and
    // the tab order still follows the visual order.
    const bare = !expanded && view.reactions.every((r) => r.count === 0);
    const slot = bare ? row.line : row.rx;
    if (row.add.parentElement !== slot) {
      const focused = this.core.shadow.activeElement === row.add;
      if (bare) row.line.prepend(row.add);
      else row.rx.append(row.add);
      if (focused) row.add.focus();
    }
    row.rx.hidden = bare;

    // Nothing to delete until the server has the comment.
    const mine = !!viewer && view.authorId === viewer && !pending;
    if (mine && !row.del) {
      const del = el('button', 'del', 'Delete');
      del.type = 'button';
      del.addEventListener('click', () => this.deleteComment(view.id, del));
      del.addEventListener('blur', () => this.disarm(del));
      row.side.append(del);
      row.del = del;
    } else if (!mine && row.del) {
      row.del.remove();
      row.del = undefined;
    }
  }

  /**
   * `arrive` gives a row its arrival moment: time tiles flip in on the
   * board's ink and a wash (a rail on dark hosts) marks it, then both fade.
   */
  private arrive(li: HTMLLIElement, remote = false): void {
    li.classList.add('arrived');
    const timer = setTimeout(
      () => li.classList.remove('arrived'),
      arrivalLasts,
    );
    // The visitor's own row is not part of anyone's burst.
    if (!remote) return;
    const now = Date.now();
    const last = this.arrival;
    // Within a second of the last remote arrival it is the same burst,
    // landing over several renders: the mark moves to the newer row.
    if (last && last.li !== li && now - last.at < burstWindow) {
      clearTimeout(last.timer);
      last.li.classList.remove('arrived');
    }
    this.arrival = { li, at: now, timer };
  }

  private renderCount(kind: 'readers' | 'comments'): void {
    const value = this.counts[kind];
    renderFlaps(
      this.core.$(`[data-count="${kind}"]`),
      value < 0 ? ['–', '–'] : digits(value),
    );
    const sr = this.core.$(`[data-sr="${kind}"]`);
    if (value < 0) sr.textContent = '';
    else if (kind === 'readers') sr.textContent = `${value} reading now.`;
    else sr.textContent = value === 1 ? '1 comment.' : `${value} comments.`;
  }

  private setCount(kind: 'readers' | 'comments', value: number): void {
    if (this.counts[kind] === value) return;
    this.counts[kind] = value;
    this.renderCount(kind);
    this.updateBoard();
  }

  /**
   * `updateBoard` folds the strip to its quiet form while the visitor is
   * alone with no comments (or the counts are unknown), and opens the full
   * board once a second reader arrives or a comment lands. It stays open
   * for the thread, so a reader leaving never moves the composer.
   */
  private updateBoard(): void {
    const { readers, comments } = this.counts;
    if (readers > 1 || comments > 0) this.boardOpen = true;
    const strip = this.boardOpen ? 'full' : 'quiet';
    if (this.core.w.dataset.strip === strip) return;
    const from = this.core.board.offsetHeight;
    this.core.w.dataset.strip = strip;
    if (strip === 'full') unfoldBoard(this.core.board, from);
  }

  private settlePending(): void {
    const doc = this.session?.doc;
    if (!doc || this.pending.size === 0 || doc.hasLocalChanges()) return;
    this.pending.clear();
    this.stalled.clear();
    this.stallAnnounced = false;
    this.scheduleRender();
  }

  private post(): void {
    // Restored text after a refused write can run past the field's limit;
    // posting would cut it without a word.
    if (this.bodyInput.value.length > bodyMax) {
      this.showError(`Shorten your comment to ${bodyMax} characters first.`);
      this.bodyInput.focus();
      return;
    }
    const body = cleanBody(this.bodyInput.value);
    if (!body) {
      this.showError('Write a comment first.');
      this.bodyInput.focus();
      return;
    }
    const doc = this.session?.doc;
    if (!doc || !this.core.loaded) {
      if (this.core.phase === 'error') {
        // Reconnect without retry's focus move: the visitor is typing.
        this.core.close(false);
        void this.core.connect();
        this.showError(
          'Comments weren’t connected. Reconnecting now; post again once they load.',
          true,
        );
        return;
      }
      this.showError('Comments aren’t connected yet. Try again in a moment.');
      return;
    }
    const me = identities.ensure(this.nameInput.value);
    this.nameInput.value = me.name;
    this.updateNote();
    const id = newId();
    this.pending.set(id, body);
    this.localIds.add(id);
    try {
      doc.update(
        (root) =>
          addComment(root, {
            id,
            author: { id: me.id, name: me.name },
            body,
            createdAt: Date.now(),
          }),
        'post a comment',
      );
    } catch (err) {
      this.pending.delete(id);
      this.core.warn(err);
      this.showError(
        'Couldn’t post your comment. Your text is still here; try again.',
      );
      return;
    }
    this.bodyInput.value = '';
    this.updateLeft();
    this.showError('');
    const session = this.session;
    setTimeout(() => this.checkStall(session, id), stallAfter);
  }

  /**
   * `checkStall` flags a post that is still pending after `stallAfter` ms, so
   * "Sending…" does not sit there forever with no hint.
   */
  private checkStall(
    session: Session<CommentsRoot> | undefined,
    id: string,
  ): void {
    if (this.session !== session || !this.pending.has(id)) return;
    this.stalled.add(id);
    if (!this.stallAnnounced && this.core.phase !== 'offline') {
      this.stallAnnounced = true;
      this.core.say('Still sending. Check your connection.');
    }
    this.scheduleRender();
  }

  private react(commentId: string, emoji: ReactionEmoji): void {
    const doc = this.session?.doc;
    if (!doc || !this.core.loaded) return;
    const me = identities.ensure();
    const row = this.rows.get(commentId);
    const chip = row?.chips.get(emoji)?.button;
    const state = row?.reactions.find((r) => r.emoji === emoji);
    // Un-reacting the last reaction hides the chip; move focus to the row's
    // add button first so it never falls to the page.
    if (row && state?.mine && state.count <= 1) {
      if (this.core.shadow.activeElement === chip) row.add.focus();
    }
    try {
      doc.update(
        (root) => toggleReaction(root, commentId, emoji, me.id),
        'toggle a reaction',
      );
    } catch (err) {
      this.core.warn(err);
      this.showError('Couldn’t save your reaction. Try again.');
      return;
    }
    this.expanded.delete(commentId);
  }

  private deleteComment(commentId: string, button: HTMLButtonElement): void {
    if (!button.hasAttribute('data-armed')) {
      button.setAttribute('data-armed', '');
      button.textContent = 'Confirm';
      button.setAttribute('aria-label', 'Confirm delete');
      this.core.say('Press again to delete.');
      this.disarmTimers.set(
        button,
        setTimeout(() => this.disarm(button), disarmAfter),
      );
      return;
    }
    this.disarm(button);
    const doc = this.session?.doc;
    const me = identities.load();
    if (!doc || !me) return;
    const row = this.rows.get(commentId);
    const next = row?.li.nextElementSibling ?? row?.li.previousElementSibling;
    try {
      doc.update(
        (root) => removeComment(root, commentId, me.id),
        'delete a comment',
      );
    } catch (err) {
      this.core.warn(err);
      this.showError('Couldn’t delete the comment. Try again.');
      return;
    }
    this.core.say('Comment deleted.');
    queueMicrotask(() => {
      const target = next?.querySelector<HTMLElement>('button:not([hidden])');
      (target ?? this.bodyInput).focus();
    });
  }

  private disarm(button: HTMLButtonElement): void {
    clearTimeout(this.disarmTimers.get(button));
    this.disarmTimers.delete(button);
    if (!button.hasAttribute('data-armed')) return;
    button.removeAttribute('data-armed');
    button.textContent = 'Delete';
    button.removeAttribute('aria-label');
  }

  private updateLeft(): void {
    // UTF-16 units, as the field's maxlength counts them, so the count
    // reaches 0 when the field stops taking input.
    const left = Math.max(0, bodyMax - this.bodyInput.value.length);
    this.left.textContent = left <= 200 ? `${left} characters left` : '';
    this.left.classList.toggle('low', left <= 50);
    // The count is linked to the field by aria-describedby; announce only
    // when it crosses 50, 10 and 0, not on every keystroke.
    const band = left === 0 ? 0 : left <= 10 ? 10 : left <= 50 ? 50 : Infinity;
    if (band < this.leftBand) {
      this.core.say(
        left === 0 ? 'Character limit reached.' : `${left} characters left.`,
      );
    }
    this.leftBand = band;
  }

  /**
   * `showError` shows `text` under the composer. With `untilLoad`, the
   * message clears once the thread loads.
   */
  private showError(text: string, untilLoad = false): void {
    this.error.textContent = text;
    this.error.hidden = !text;
    this.errorUntilLoad = untilLoad;
  }

  /**
   * `announce` queues arrivals for their own live region, apart from the
   * status messages `say` gives, so the two never overwrite each other.
   */
  private announce(names: Array<string>): void {
    this.announceQueue.push(...names);
    if (!this.announceTimer) this.flushAnnouncements();
  }

  private flushAnnouncements(): void {
    const text = announcement(this.announceQueue);
    this.announceQueue = [];
    if (!text) {
      this.announceTimer = undefined;
      return;
    }
    this.live.textContent = text;
    this.announceTimer = setTimeout(() => {
      this.announceTimer = undefined;
      if (this.announceQueue.length) this.flushAnnouncements();
    }, announceEvery);
  }
}
