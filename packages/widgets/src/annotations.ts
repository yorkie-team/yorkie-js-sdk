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
import type { Document, Indexable } from '@yorkie-js/sdk';
import { annotationsStyles } from './annotations-styles';
import type { AnnotationsLayer, PostInput } from './annotations/layer';
import type {
  AnnotationsRoot,
  SentDraft,
  NoteView,
  StrokeCache,
  Visitor,
} from './annotations/model';
import { defaultPen, type Pen, penColors, penSizes } from './annotations/pens';
import { renderFlaps } from './flaps';
import { digits } from './format';
import { identities, identityStorageKey, newId } from './identity';
import { annotationsKeyPrefix, deriveDocumentKey } from './key';
import { loadIdentity } from './presence';
import { Phase, Sdk, Session, WidgetCore, widgetAttributes } from './widget';

/**
 * `Lib` is the lazy part of the widget: the layer over the page, the cards
 * and the notes model.
 */
type Lib = typeof import('./annotations/layer');
let libLoad: Promise<Lib> | undefined;

/**
 * `loadLib` fetches the layer chunk once per page; a failed load is
 * forgotten so the next session, or "Try again", fetches it again.
 */
function loadLib(): Promise<Lib> {
  if (!libLoad) {
    libLoad = import('./annotations/layer').catch((err) => {
      libLoad = undefined;
      throw err;
    });
  }
  return libLoad;
}

/**
 * `coarsePointer` reports whether the primary pointer is a finger. A finger
 * pins a note with a tap and scrolls the page with a drag; it draws only
 * after the visitor picks a color or size from the pen chip.
 */
function coarsePointer(): boolean {
  return !!window.matchMedia?.('(pointer: coarse)').matches;
}

/**
 * `toAuthor` says what others did to one of the visitor's own notes since
 * it was `seen`: replies from other identities, and a resolve or reopen
 * that came from elsewhere. The visitor's own replies and toggles are
 * never told back to them.
 */
function toAuthor(
  note: NoteView,
  seen: { replies: Set<string>; resolved: boolean },
  viewer: string | undefined,
  remote: boolean,
): Array<string> {
  const said: Array<string> = [];
  const replies = note.replies.filter(
    (r) => !seen.replies.has(r.id) && r.authorId !== viewer,
  );
  const names = [...new Set(replies.map((r) => r.name))];
  if (replies.length === 1 || names.length === 1) {
    said.push(`${names[0]} replied to your note ${note.number}.`);
  } else if (replies.length > 1) {
    said.push(`${replies.length} new replies to your note ${note.number}.`);
  }
  if (remote && note.resolved !== seen.resolved) {
    // A resolver with this browser's identity is another tab of the
    // visitor's.
    const by = note.resolvedBy;
    if (!note.resolved) {
      said.push(`Your note ${note.number} was reopened.`);
    } else if (by?.name && by.id !== viewer) {
      said.push(`${by.name} resolved your note ${note.number}.`);
    } else if (!by?.name) {
      said.push(`Your note ${note.number} was resolved.`);
    }
  }
  return said;
}

// The board tokens the layer's cards and markers take from the strip.
const themeVars = [
  '--board-bg',
  '--board-fg',
  '--tile',
  '--muted',
  '--focus',
  '--danger',
  '--danger-ink',
  '--radius',
  '--ui',
];

const svg = (body: string) =>
  `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;
const annotateIcon = svg(
  '<path d="M10.5 2.5l3 3-7.8 7.8-3.7.7.7-3.7z"/><path d="M9 4l3 3"/>',
);
// An eye struck through, with a gap masked out around the slash like the
// presence strip's Quiet icon. The mask id stays inside the shadow root.
const hideIcon = svg(
  '<mask id="hide-gap" maskUnits="userSpaceOnUse" x="0" y="0" width="16" height="16"><rect width="16" height="16" fill="#fff"/><path d="M13.5 2.5l-11 11" stroke="#000" stroke-width="3"/></mask><g mask="url(#hide-gap)"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></g><path d="M13.5 2.5l-11 11"/>',
);
const eraserIcon = svg(
  '<path d="M6 13.5h7.5"/><path d="M2.6 9.4l6-6a1.5 1.5 0 0 1 2.1 0l2.4 2.4a1.5 1.5 0 0 1 0 2.1L8.3 12.7H5.9z"/><path d="M5.5 6.5l4.5 4.5"/>',
);

// A map pin: the touch toggle, and the pen chip's "Pin only".
const pinIcon = svg(
  '<path d="M8 14.5s4.5-4.1 4.5-7.6a4.5 4.5 0 0 0-9 0c0 3.5 4.5 7.6 4.5 7.6z"/><circle cx="8" cy="6.9" r="1.6"/>',
);
const caretIcon =
  '<svg viewBox="0 0 8 8" width="8" height="8" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"><path d="M1.5 3l2.5 2.5L6.5 3"/></svg>';

// The pen popover: one row of 24px toggles, each picked one ringed. Touch
// screens start it with "Pin only", where taps pin and drags scroll.
const pens = [
  `<button class="tool pin-only" data-tool="pin" type="button" tabindex="-1" aria-pressed="false" title="Pin only: tap the page to pin a note, drag to scroll" hidden>${pinIcon}<span>Pin only</span></button>`,
  '<span class="sep" aria-hidden="true" hidden></span>',
  ...penColors.map(
    ({ color, name }) =>
      `<button class="tool swatch" data-color="${color}" type="button" tabindex="-1" aria-pressed="false" aria-label="${name}" title="${name}" style="--c: ${color}"></button>`,
  ),
  '<span class="sep after-colors" aria-hidden="true"></span>',
  ...penSizes.map(
    ({ size, name }) =>
      `<button class="tool size" data-size="${size}" type="button" tabindex="-1" aria-pressed="false" aria-label="${name}" title="${name}" style="--s: ${size}"></button>`,
  ),
  '<span class="sep" aria-hidden="true"></span>',
  `<button class="tool" data-tool="eraser" type="button" tabindex="-1" aria-pressed="false" aria-label="Eraser" title="Eraser: erase strokes of the note you are drawing">${eraserIcon}</button>`,
].join('');

// What the caption under the strip says while annotating.
const captions = {
  draw: 'Draw on the page or click to pin a note · Esc to stop',
  pin: 'Tap the page to pin a note · Done to stop',
  touchDraw: 'Drag to draw · tap to pin · Done to scroll',
};

// The status word moves to the accessible text while live, as on the
// counter and the presence strip: the amber dot says it. The count is a
// button that opens the next open note.
const shell = `
<div class="w" data-phase="idle" data-strip="full" role="group" aria-label="Notes on this page">
  <i class="probe" hidden></i>
  <div class="board">
    <span class="unit">
      <span class="dot" aria-hidden="true"></span>
      <button class="count" type="button" aria-label="Go to next open note" aria-describedby="notes-sr" title="Go to next open note (Shift for the previous)" disabled>
        <span class="notes-label" aria-hidden="true">Notes</span>
        <span class="flaps" data-count="open" aria-hidden="true"></span>
        <span class="open-label" aria-hidden="true">Open</span>
      </button>
    </span>
    <span class="sr" data-sr="notes" id="notes-sr"></span>
    <span class="tools">
      <button class="tool annotate" data-tool="annotate" type="button" aria-pressed="false" title="Draw on the page or click to pin a note (Esc to stop)" disabled><span class="icon">${annotateIcon}</span><span class="word">Annotate</span></button>
      <button class="tool" data-tool="hide" type="button" aria-pressed="false" aria-label="Hide notes" title="Hide notes" disabled>${hideIcon}</button>
      <button class="tool chip" data-tool="pen" type="button" aria-expanded="false" aria-controls="pens" inert><span class="chip-swatch" aria-hidden="true"></span><span class="chip-size" aria-hidden="true"></span><span class="chip-eraser" aria-hidden="true" hidden>${eraserIcon}</span><span class="chip-pin" aria-hidden="true" hidden>${pinIcon}</span>${caretIcon}</button>
    </span>
    <span class="end">
      <span class="status"></span>
      <button class="again" type="button" hidden>Try again</button>
    </span>
  </div>
  <p class="caption" hidden></p>
  <div class="pens" id="pens" role="toolbar" aria-label="Pen" hidden>${pens}</div>
  <p class="notice" hidden></p>
  <div class="sr" data-status aria-live="polite" aria-atomic="true"></div>
</div>`;

/**
 * `YorkieAnnotations` is the `<yorkie-annotations>` element: notes pinned
 * to spots of the page, each with an optional sketch that others watch
 * grow while it is drawn and can replay stroke by stroke, with replies and
 * Resolve. For reviewing a deployed page with other people.
 *
 * Attributes: `api-key`, `rpc-addr`, `document-key` (defaults to one
 * derived from the page location with the `annotations-` prefix) and
 * `theme`, as for the other widgets, and `area`, the CSS selector of the
 * element notes are pinned over (`body` by default), followed at any time.
 * Like the counter, it connects once the page is idle, since its markers
 * sit over the page rather than near the strip. The layer, the cards and
 * the notes model load on their own once it connects.
 */
export class YorkieAnnotations extends HTMLElement {
  /**
   * `observedAttributes` lists the attributes followed after connect.
   */
  static get observedAttributes(): Array<string> {
    return [...widgetAttributes, 'area'];
  }

  private core: WidgetCore<AnnotationsRoot>;
  private notice: HTMLParagraphElement;
  private annotateButton: HTMLButtonElement;
  private hideButton: HTMLButtonElement;
  private countButton: HTMLButtonElement;
  private penChip: HTMLButtonElement;
  private pensGroup: HTMLElement;
  // "Pin only" and the separator after it: touch screens only.
  private pinOnlyItems: Array<HTMLElement>;
  private caption: HTMLElement;
  private identity = loadIdentity();
  private lib?: Lib;
  private cache?: StrokeCache;
  private layer?: AnnotationsLayer;
  private annotating = false;
  // Whether this time in annotate mode has a stroke or a pin yet: the
  // caption has said its piece then.
  private marked = false;
  private pensOpen = false;
  private shown = true;
  private pen: Pen = defaultPen;
  // On touch, whether the visitor picked a color or size: drags draw. Each
  // time in annotate mode starts without it, as "Pin only".
  private touchDraw = false;
  private open = -1;
  private resolved = -1;
  // Note ids seen so far, to announce arrivals; undefined before the first
  // render of a session.
  private known?: Set<string>;
  // The visitor's own notes as last rendered (reply ids and whether
  // resolved), to tell the author what others did to them.
  private mineSeen = new Map<
    string,
    { replies: Set<string>; resolved: boolean }
  >();
  // Whether a change from elsewhere arrived since the last render.
  private remoteChanged = false;
  // Notes posted in this session that the server has not acknowledged
  // yet, each with its change's client sequence, to put back or report if
  // the server refuses them.
  private pendingPosts: Array<{ input: PostInput; seq: number }> = [];
  private renderQueued = false;
  private visitorsQueued = false;
  private sendFailed = false;
  private areaWarned?: string;
  private theme?: MutationObserver;

  constructor() {
    super();
    this.core = new WidgetCore<AnnotationsRoot>(
      this,
      shell,
      annotationsStyles,
      {
        tag: 'yorkie-annotations',
        keyNeeded: 'Annotations need an API key. ',
        eager: true,
        readers: false,
        defaultDocumentKey: () =>
          deriveDocumentKey(window.location, annotationsKeyPrefix),
        initialPresence: () => this.initialPresence(),
        createDocument: (sdk, session, documentKey) =>
          this.createDocument(sdk, session, documentKey),
        onLoaded: () => this.onLoaded(),
        reset: () => this.reset(),
        showSetup: (message) => {
          this.notice.replaceChildren(...message);
          this.notice.hidden = false;
        },
        hideSetup: () => (this.notice.hidden = true),
        phaseChanged: (was, phase) => this.phaseChanged(was, phase),
        documentChanged: () => this.dropLayer(),
        onConnected: () => this.onConnected(),
        onDisconnected: () => this.onDisconnected(),
      },
    );
    this.notice = this.core.$('.notice');
    this.annotateButton = this.core.$('[data-tool="annotate"]');
    this.hideButton = this.core.$('[data-tool="hide"]');
    this.countButton = this.core.$('.count');
    this.penChip = this.core.$('[data-tool="pen"]');
    this.pensGroup = this.core.$('.pens');
    this.pinOnlyItems = [
      this.core.$('[data-tool="pin"]'),
      this.core.$('.pens .sep'),
    ];
    this.caption = this.core.$('.caption');
    this.annotateButton.addEventListener('click', (event) =>
      this.setAnnotating(!this.annotating, event.detail === 0),
    );
    this.hideButton.addEventListener('click', () => this.setShown(!this.shown));
    this.countButton.addEventListener('click', (event) =>
      this.openNext(event.shiftKey ? -1 : 1),
    );
    // Shift+Enter goes back; a plain Enter clicks.
    this.countButton.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || !event.shiftKey) return;
      event.preventDefault();
      this.openNext(-1);
    });
    this.penChip.addEventListener('click', () =>
      this.setPensOpen(!this.pensOpen),
    );
    this.penChip.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' && !this.pensOpen) {
        event.preventDefault();
        this.setPensOpen(true);
      } else if (event.key === 'Escape' && this.pensOpen) {
        // Closes the popover only; the layer would stop annotating.
        event.preventDefault();
        event.stopPropagation();
        this.setPensOpen(false);
      }
    });
    this.pensGroup.addEventListener('click', (event) => {
      const button = (event.target as Element).closest<HTMLElement>('button');
      if (!button) return;
      if (button.dataset.tool === 'pin') {
        this.setTouchDraw(false);
      } else if (button.dataset.color) {
        this.setPen({ ...this.pen, tool: 'pen', color: button.dataset.color });
        this.setTouchDraw(true);
      } else if (button.dataset.size) {
        this.setPen({ ...this.pen, tool: 'pen', size: +button.dataset.size });
        this.setTouchDraw(true);
      } else if (button.dataset.tool === 'eraser') {
        this.setPen({ ...this.pen, tool: 'eraser' });
        this.setTouchDraw(true);
      }
      this.setPensOpen(false, true);
    });
    this.pensGroup.addEventListener('keydown', (event) =>
      this.onPensKey(event),
    );
    this.pensGroup.addEventListener('focusout', (event) => {
      const next = event.relatedTarget as Node | undefined;
      if (next && !this.pensGroup.contains(next) && next !== this.penChip) {
        this.setPensOpen(false);
      }
    });
    this.renderCount();
    this.renderTools();
  }

  /**
   * `session` is the current connection, if any.
   */
  private get session(): Session<AnnotationsRoot> | undefined {
    return this.core.session;
  }

  /**
   * `connectedCallback` renders the shell and connects once the page is
   * idle.
   */
  connectedCallback(): void {
    this.core.connected();
  }

  /**
   * `disconnectedCallback` removes the layer and releases the connection
   * once the element has left the document.
   */
  disconnectedCallback(): void {
    this.core.disconnected();
  }

  /**
   * `attributeChangedCallback` moves the layer to a new `area`; the shared
   * attributes go to the core.
   */
  attributeChangedCallback(name: string, old: unknown, value: unknown): void {
    if (name === 'area') {
      if (old !== value) this.syncLayer();
      return;
    }
    this.core.attributeChanged(name, old, value);
  }

  /**
   * `displayName` is the name the visitor posts under: the one saved in
   * this browser, shared with comments, or their random presence name.
   */
  private displayName(): string {
    return identities.load()?.name || this.identity.name;
  }

  private initialPresence(): Indexable {
    return {
      name: this.displayName(),
      color: this.identity.color,
      draft: this.layer?.encodedDraft() ?? null,
    };
  }

  /**
   * `createDocument` makes the notes document, with presence for drafts,
   * and renders whenever a note or a draft changes.
   */
  private createDocument(
    sdk: Sdk,
    session: Session<AnnotationsRoot>,
    documentKey: string,
  ): Document<AnnotationsRoot> {
    const doc = new sdk.Document<AnnotationsRoot>(documentKey);
    session.unsubs.push(
      doc.subscribe((event) => {
        if (
          event.type === sdk.DocEventType.RemoteChange ||
          event.type === sdk.DocEventType.Snapshot
        ) {
          this.remoteChanged = true;
          this.scheduleRender();
        } else if (event.type === sdk.DocEventType.LocalChange) {
          this.scheduleRender();
        }
      }),
      doc.subscribe('presence', () => this.scheduleVisitors()),
      doc.subscribe('sync', (event) => {
        if (event.value !== sdk.DocSyncStatus.Synced) return;
        // A push or pull went through, so the fresh attach worked.
        session.recovered = false;
        const acked = doc.getCheckpoint().getClientSeq();
        this.pendingPosts = this.pendingPosts.filter((p) => p.seq > acked);
      }),
      doc.subscribe('write-rejected', () => {
        queueMicrotask(() => this.recover(session, true));
      }),
      doc.subscribe('epoch-mismatch', () => {
        queueMicrotask(() => this.recover(session, false));
      }),
    );
    return doc;
  }

  /**
   * `recover` attaches fresh once after a refused write or an epoch
   * mismatch: the SDK stops syncing the document after either. Notes the
   * server never acknowledged are lost with the old document; the last one
   * goes back to the draft unless the visitor is drawing another, and the
   * announcement says how many. A fresh session that hits either again
   * before syncing anything waits for "Try again".
   */
  private recover(session: Session<AnnotationsRoot>, refused: boolean): void {
    if (this.session !== session) return;
    const acked = session.doc?.getCheckpoint().getClientSeq() ?? 0;
    const lost = this.pendingPosts.filter((p) => p.seq > acked);
    this.core.close(false);
    const last = lost.at(-1);
    const restored = !!last && !!this.layer?.restore(last.input);
    if (lost.length) {
      const what =
        lost.length === 1
          ? 'your note, so it wasn’t saved.'
          : `${lost.length} of your notes, so they weren’t saved.`;
      const back =
        lost.length === 1
          ? 'It is back as a draft.'
          : 'The last is back as a draft.';
      this.core.say(
        `The server ${refused ? 'refused' : 'lost'} ${what}${restored ? ` ${back}` : ''}`,
      );
    } else if (refused) {
      this.core.say('The server refused the last change, so it wasn’t saved.');
    }
    if (session.recovered) {
      this.core.failure = 'The notes changed on the server.';
      this.core.setPhase('error');
      return;
    }
    void this.core.connect(true);
  }

  private onConnected(): void {
    window.addEventListener('storage', this.onStorage);
    this.theme ??= new MutationObserver(() => this.syncTheme());
    this.theme.observe(this.core.w, {
      attributes: true,
      attributeFilter: ['class', 'data-board'],
    });
    // Fetched while the page is idle, with the SDK chunk.
    this.ensureLib();
  }

  /**
   * `onLoaded` draws the notes and the layer once the document is here,
   * and sends the draft as it is now: one drawn or discarded while the
   * document attached was dropped by `sendDraft`.
   */
  private onLoaded(): void {
    this.ensureLib();
    this.render();
    this.renderVisitors();
    this.syncLayer();
    if (this.layer) this.sendDraft(this.layer.encodedDraft());
  }

  /**
   * `ensureLib` loads the layer chunk if it is not here yet. A failure
   * while the notes are loaded closes the session for the error phase, as
   * `recover` does, so a stream or online event cannot bring back a live
   * strip without its layer; "Try again" connects afresh and loads it
   * again. Before the notes are loaded, `onLoaded` retries.
   */
  private ensureLib(): void {
    if (this.lib) return;
    loadLib()
      .then((lib) => {
        if (this.lib) return;
        this.lib = lib;
        this.render();
        this.renderVisitors();
        this.syncLayer();
      })
      .catch((err) => {
        this.core.warn(err);
        if (!this.core.loaded || this.lib) return;
        this.core.close(false);
        this.core.failure =
          'The widget’s code didn’t load. Check your connection.';
        this.core.setPhase('error');
      });
  }

  private onDisconnected(): void {
    window.removeEventListener('storage', this.onStorage);
    this.theme?.disconnect();
    // A move within the page reconnects the element first; the layer and
    // the draft on it stay. Otherwise the session closes, and with it the
    // draft in presence.
    queueMicrotask(() => {
      if (!this.isConnected) this.dropLayer();
    });
  }

  // Another tab created or renamed the identity: "mine" follows it.
  private onStorage = (event: StorageEvent) => {
    if (event.key !== identityStorageKey && event.key !== null) return;
    identities.forget();
    this.scheduleRender();
  };

  private scheduleRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    queueMicrotask(() => {
      this.renderQueued = false;
      this.render();
    });
  }

  private scheduleVisitors(): void {
    if (this.visitorsQueued) return;
    this.visitorsQueued = true;
    queueMicrotask(() => {
      this.visitorsQueued = false;
      this.renderVisitors();
    });
  }

  /**
   * `render` reads the notes, counts them on the board, hands them to the
   * layer and announces notes that others just posted, and what others
   * did to the visitor's own notes.
   */
  private render(): void {
    const doc = this.session?.doc;
    const lib = this.lib;
    if (!doc || !lib || !this.core.loaded) return;
    this.cache ??= new lib.StrokeCache();
    const viewer = identities.load()?.id;
    const remote = this.remoteChanged;
    this.remoteChanged = false;
    let notes: Array<NoteView>;
    try {
      notes = lib.readNotes(doc.getRoot(), viewer, this.cache);
    } catch (err) {
      this.core.warn(err);
      return;
    }
    const resolved = notes.filter((n) => n.resolved).length;
    this.setCounts(notes.length - resolved, resolved);
    this.layer?.setNotes(notes);
    const known = this.known;
    const mineSeen = this.mineSeen;
    this.known = new Set(notes.map((n) => n.id));
    this.mineSeen = new Map(
      notes
        .filter((n) => n.mine)
        .map((n) => [
          n.id,
          {
            replies: new Set(n.replies.map((r) => r.id)),
            resolved: n.resolved,
          },
        ]),
    );
    if (!known) return;
    const said: Array<string> = [];
    const arrived = notes.filter((n) => !known.has(n.id) && !n.mine);
    if (arrived.length === 1) {
      const [note] = arrived;
      said.push(`New note ${note.number} from ${note.name}.`);
    } else if (arrived.length > 1) {
      said.push(`${arrived.length} new notes.`);
    }
    for (const note of notes) {
      const seen = mineSeen.get(note.id);
      if (seen) said.push(...toAuthor(note, seen, viewer, remote));
    }
    if (said.length) this.core.say(said.join(' '));
  }

  /**
   * `renderVisitors` reads every other visitor's presence through
   * `readVisitor`, since anyone with the API key can write any presence,
   * and hands their drafts to the layer.
   */
  private renderVisitors(): void {
    const doc = this.session?.doc;
    const lib = this.lib;
    if (!doc || !lib || !this.core.loaded || !this.layer) return;
    const self = doc.getChangeID().getActorID();
    const visitors: Array<{ clientID: string; visitor: Visitor }> = [];
    for (const { clientID, presence } of doc.getPresences()) {
      if (clientID === self) continue;
      const visitor = lib.readVisitor(presence);
      if (visitor) visitors.push({ clientID, visitor });
    }
    this.layer.setVisitors(visitors);
  }

  private setCounts(open: number, resolved: number): void {
    if (open === this.open && resolved === this.resolved) return;
    this.open = open;
    this.resolved = resolved;
    this.renderCount();
  }

  private renderCount(): void {
    const known = this.open >= 0;
    renderFlaps(
      this.core.$('[data-count="open"]'),
      known ? digits(this.open) : ['–', '–'],
    );
    let label = '';
    if (known) {
      label = `${this.open} open ${this.open === 1 ? 'note' : 'notes'}`;
      if (this.resolved > 0) label += `, ${this.resolved} resolved`;
      label += '.';
    }
    this.core.$('[data-sr="notes"]').textContent = label;
    this.countButton.disabled = !this.layer || this.open <= 0;
  }

  private renderTools(): void {
    const ready = !!this.layer;
    const touch = coarsePointer();
    const button = this.annotateButton;
    button.disabled = !ready;
    // Touch pins notes first; its toggle reads Pin, then Done to stop. The
    // word changes, so it is a plain button there rather than a toggle.
    const mode = touch ? 'pin' : 'draw';
    if (button.dataset.mode !== mode) {
      button.dataset.mode = mode;
      button.querySelector('.icon')!.innerHTML = touch ? pinIcon : annotateIcon;
      button.title = touch
        ? 'Tap the page to pin a note'
        : 'Draw on the page or click to pin a note (Esc to stop)';
    }
    button.querySelector('.word')!.textContent = !touch
      ? 'Annotate'
      : this.annotating
        ? 'Done'
        : 'Pin';
    if (touch) button.removeAttribute('aria-pressed');
    else button.setAttribute('aria-pressed', String(this.annotating));
    button.classList.toggle('on', this.annotating);
    this.hideButton.disabled = !ready;
    this.hideButton.setAttribute('aria-pressed', String(!this.shown));
    // The chip keeps its place at the strip's end and only shows while
    // annotating, so the strip wraps the same in both modes and annotate
    // mode never moves the page under the pen or the finger. Touch starts
    // it with "Pin only", ahead of the colors.
    this.pinOnlyItems.forEach((item) => (item.hidden = !touch));
    this.penChip.toggleAttribute('inert', !this.annotating);
    if (!this.penShown()) this.setPensOpen(false);
    this.renderPen();
    this.renderCaption();
    this.countButton.disabled = !ready || this.open <= 0;
  }

  /**
   * `renderCaption` shows the caption while annotating, until the first
   * stroke or pin, and never under the open pen popover. It hangs below the
   * strip over the page, out of its flow, so annotate mode moves nothing on
   * the page and notes drawn meanwhile land where they were drawn. The layer
   * cuts it out of its capture surface like the strip.
   */
  private renderCaption(): void {
    const caption = this.caption;
    const hidden = !this.annotating || this.marked || this.pensOpen;
    caption.textContent = !coarsePointer()
      ? captions.draw
      : this.drawing
        ? captions.touchDraw
        : captions.pin;
    if (hidden === caption.hidden) return;
    caption.hidden = hidden;
    if (!hidden) this.hang(caption, this.core.w.getBoundingClientRect().left);
    this.layer?.refreshArea();
  }

  /**
   * `renderPen` shows the pen on its chip and rings the picked swatch, size
   * or eraser in the popover.
   */
  private renderPen(): void {
    const { tool, color, size } = this.pen;
    const pinOnly = !this.drawing;
    const eraser = !pinOnly && tool === 'eraser';
    const colorName = penColors.find((c) => c.color === color)?.name;
    const sizeName = penSizes.find((s) => s.size === size)?.name;
    const chip = this.penChip;
    chip.style.setProperty('--c', color);
    chip.style.setProperty('--s', String(size));
    chip.querySelector<HTMLElement>('.chip-swatch')!.hidden = eraser || pinOnly;
    chip.querySelector<HTMLElement>('.chip-size')!.hidden = eraser || pinOnly;
    chip.querySelector<HTMLElement>('.chip-eraser')!.hidden = !eraser;
    chip.querySelector<HTMLElement>('.chip-pin')!.hidden = !pinOnly;
    const label = pinOnly
      ? 'Pin only'
      : eraser
        ? 'Eraser'
        : `${colorName}, ${sizeName?.toLowerCase()}`;
    chip.setAttribute('aria-label', `Pen: ${label}`);
    chip.title = `Pen: ${label}`;
    for (const button of this.pensGroup.querySelectorAll<HTMLElement>(
      'button',
    )) {
      const data = button.dataset;
      const pressed =
        data.tool === 'pin'
          ? pinOnly
          : pinOnly
            ? false
            : data.tool === 'eraser'
              ? eraser
              : !eraser &&
                (data.color
                  ? data.color === color
                  : Number(data.size) === size);
      button.setAttribute('aria-pressed', String(pressed));
    }
  }

  /**
   * `setPensOpen` opens or closes the pen popover under the chip. Opening
   * focuses the picked swatch; `refocus` puts focus back on the chip, after
   * a pick or Escape. The layer cuts the popover out of its capture
   * surface, so it re-places its cuts.
   */
  private setPensOpen(open: boolean, refocus = false): void {
    open = open && this.penShown();
    const was = this.pensOpen;
    this.pensOpen = open;
    this.penChip.setAttribute('aria-expanded', String(open));
    this.pensGroup.hidden = !open;
    if (open && !was) {
      this.placePens();
      window.addEventListener('pointerdown', this.onOutside, true);
      const picked =
        this.pensGroup.querySelector<HTMLElement>('[aria-pressed="true"]') ??
        this.pensItems()[0];
      this.rove(picked);
    } else if (!open && was) {
      window.removeEventListener('pointerdown', this.onOutside, true);
    }
    if (refocus) this.penChip.focus();
    if (open !== was) {
      this.renderCaption();
      this.layer?.refreshArea();
    }
  }

  /**
   * `penShown` tells whether the pen chip shows: while annotating with a
   * mouse. At rest it keeps its slot in the strip, invisible and inert.
   */
  private penShown(): boolean {
    return !this.penChip.hasAttribute('inert');
  }

  /**
   * `placePens` hangs the popover below the widget's box, under the chip.
   */
  private placePens(): void {
    this.hang(this.pensGroup, this.penChip.getBoundingClientRect().left - 6);
  }

  /**
   * `hang` places `el`, which hangs below the widget's box, at the viewport
   * x `left`, kept 8px inside the viewport.
   */
  private hang(el: HTMLElement, left: number): void {
    const boxLeft = this.core.w.getBoundingClientRect().left;
    const width = el.getBoundingClientRect().width;
    const max = window.innerWidth - 8 - width;
    el.style.left = `${Math.max(8, Math.min(left, max)) - boxLeft}px`;
  }

  private pensItems(): Array<HTMLElement> {
    return [...this.pensGroup.querySelectorAll<HTMLElement>('button')].filter(
      (item) => !item.hidden,
    );
  }

  /**
   * `rove` makes `item` the popover's one tab stop and focuses it.
   */
  private rove(item: HTMLElement): void {
    for (const other of this.pensItems()) {
      other.tabIndex = other === item ? 0 : -1;
    }
    item.focus();
  }

  /**
   * `onPensKey` moves through the popover with the arrow keys, Home and
   * End, and closes it on Escape with focus back on the chip, before the
   * layer would take that Escape to stop annotating.
   */
  private onPensKey(event: KeyboardEvent): void {
    const items = this.pensItems();
    const at = items.indexOf(event.target as HTMLElement);
    let next = -1;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        next = (at + 1) % items.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        next = (at - 1 + items.length) % items.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = items.length - 1;
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        this.setPensOpen(false, true);
        return;
      default:
        return;
    }
    event.preventDefault();
    this.rove(items[next]);
  }

  // A press outside the chip and the popover closes it, leaving focus
  // where the press puts it.
  private onOutside = (event: PointerEvent) => {
    const path = event.composedPath();
    if (path.includes(this.pensGroup) || path.includes(this.penChip)) return;
    this.setPensOpen(false);
  };

  /**
   * `openNext` opens the next open note, or the previous one, showing the
   * notes if they were hidden.
   */
  private openNext(direction: 1 | -1): void {
    const layer = this.layer;
    if (!layer || this.open <= 0) return;
    if (!this.shown) this.setShown(true);
    if (!layer.openNext(direction)) this.core.say('No open notes.');
  }

  /**
   * `setAnnotating` enters or leaves annotate mode. Entering shows the
   * notes and the caption under the strip; from the keyboard, it moves
   * focus to the page for the keyboard pin. Touch starts with pins only.
   */
  private setAnnotating(annotating: boolean, keyboard = false): void {
    const layer = this.layer;
    const next = annotating && !!layer;
    const focusInLayer = !!layer && document.activeElement === layer.host;
    const held = this.shadowRoot?.activeElement ?? undefined;
    const was = this.annotating;
    this.annotating = next;
    // Each time in annotate mode starts with the caption, and on touch
    // with "Pin only".
    if (next && !was) this.marked = false;
    if (!next) this.touchDraw = false;
    layer?.setDrawing(this.drawing);
    if (next) this.setShown(true);
    layer?.setAnnotating(next, keyboard);
    this.renderTools();
    if (next && !was) {
      this.core.say(
        coarsePointer()
          ? 'Annotating. Tap the page to pin a note. Done stops.'
          : keyboard
            ? 'Annotating. Move the pin with the arrow keys and press Enter, or draw with a pointer. Escape stops.'
            : 'Annotating. Draw on the page, or click to pin a note. Escape stops.',
      );
    } else if (!next && (focusInLayer || this.goneInert(held))) {
      this.focusStrip();
    }
  }

  /**
   * `goneInert` tells whether `el`, which held focus in the strip, sits in
   * a control that leaving annotate mode made inert or hid, like the pen
   * chip and its popover, so focus would otherwise fall to the page.
   */
  private goneInert(el: Element | undefined): boolean {
    return !!el?.closest('[inert], [hidden]');
  }

  private setShown(shown: boolean): void {
    this.shown = shown;
    this.layer?.setShown(shown);
    this.renderTools();
  }

  private setPen(pen: Pen): void {
    this.pen = pen;
    this.layer?.setPen(pen);
    this.renderTools();
  }

  /**
   * `drawing` tells whether drags draw: always with a fine pointer, on touch
   * once the visitor picked a color or size.
   */
  private get drawing(): boolean {
    return !coarsePointer() || this.touchDraw;
  }

  /**
   * `setTouchDraw` turns drawing on for a finger, when the visitor picks a
   * color, size or the eraser, or back to "Pin only", where a tap pins and
   * a drag scrolls the page.
   */
  private setTouchDraw(draw: boolean): void {
    if (!coarsePointer() || draw === this.touchDraw) return;
    this.touchDraw = draw;
    this.layer?.setDrawing(this.drawing);
    this.renderTools();
    this.core.say(
      draw
        ? 'Drawing. Drag to draw, or tap to pin a note. Done lets the page scroll.'
        : 'Pin only. Tap the page to pin a note; drags scroll the page.',
    );
  }

  /**
   * `focusStrip` puts focus back on the strip after what held it in the
   * layer went away.
   */
  private focusStrip(): void {
    const target = this.annotateButton.hidden
      ? this.hideButton
      : this.annotateButton;
    target.focus();
  }

  /**
   * `syncTheme` hands the board's resolved tokens to the layer, whose
   * cards are the board, opened.
   */
  private syncTheme(): void {
    if (!this.layer) return;
    const style = getComputedStyle(this.core.w);
    const vars: Record<string, string> = {};
    for (const name of themeVars) {
      vars[name] = style.getPropertyValue(name).trim();
    }
    this.layer.setTheme(vars);
  }

  /**
   * `syncLayer` makes the layer once the notes have loaded and the chunk
   * is here, or moves it to a new `area`.
   */
  private syncLayer(): void {
    if (!this.isConnected || !this.core.loaded || !this.lib) return;
    this.checkArea();
    if (this.layer) {
      this.layer.refreshArea();
      return;
    }
    const lib = this.lib;
    this.layer = new lib.AnnotationsLayer({
      area: () => this.findArea(),
      strip: this,
      // The element's box holds the strip and the pen chip's slot (the
      // chip shows there while annotating, when the cut applies); the
      // caption and the pen popover hang below it while shown.
      stripBoxes: () =>
        [this, this.caption, this.pensGroup]
          .filter((el) => !el.hidden)
          .map((el) => el.getBoundingClientRect()),
      canDraw: this.drawing,
      sendDraft: (draft) => this.sendDraft(draft),
      post: (input) => this.post(input),
      reply: (noteId, text, name?: string) => this.reply(noteId, text, name),
      resolve: (noteId, resolved) =>
        this.write((root) =>
          lib.setResolved(root, noteId, resolved, this.attribution()),
        ),
      remove: (noteId) => {
        const me = identities.load();
        return (
          !!me && this.write((root) => lib.removeNote(root, noteId, me.id))
        );
      },
      names: () => ({
        saved: identities.load()?.name ?? '',
        fallback: this.identity.name,
      }),
      onAnnotateEnd: () => this.setAnnotating(false),
      onMark: () => {
        if (this.marked) return;
        this.marked = true;
        this.renderCaption();
      },
      focusStrip: () => this.focusStrip(),
      say: (text) => this.core.say(text),
    });
    this.layer.setPen(this.pen);
    this.layer.setShown(this.shown);
    this.syncTheme();
    this.renderTools();
    this.render();
    this.renderVisitors();
  }

  private dropLayer(): void {
    this.layer?.destroy();
    this.layer = undefined;
    this.annotating = false;
    this.touchDraw = false;
    this.renderTools();
  }

  private get areaSelector(): string {
    return this.getAttribute('area')?.trim() || 'body';
  }

  /**
   * `findArea` resolves the `area` selector, or undefined when it is
   * invalid or matches nothing yet. There is no fallback to the body:
   * notes pinned relative to different elements would land in the wrong
   * place.
   */
  private findArea(): Element | undefined {
    try {
      return document.querySelector(this.areaSelector) ?? undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * `checkArea` warns once per selector that matches nothing yet.
   */
  private checkArea(): void {
    const selector = this.areaSelector;
    if (this.findArea() || this.areaWarned === selector) return;
    this.areaWarned = selector;
    this.core.warn(
      `area "${selector}" matches no element yet; notes wait for it.`,
    );
  }

  /**
   * `sendDraft` writes the visitor's unposted sketch into presence.
   */
  private sendDraft(draft: SentDraft): void {
    const doc = this.session?.doc;
    if (!doc || !this.core.loaded) return;
    try {
      doc.update((_, presence) => presence.set({ draft } as Indexable));
    } catch (err) {
      // A removed or read-only document refuses updates; say so once.
      if (!this.sendFailed) this.core.warn(err);
      this.sendFailed = true;
    }
  }

  /**
   * `write` runs `edit` on the root and reports whether it changed
   * anything.
   */
  private write(edit: (root: AnnotationsRoot) => boolean): boolean {
    const doc = this.session?.doc;
    if (!doc || !this.core.loaded) return false;
    let done = false;
    try {
      doc.update((root) => {
        done = edit(root);
      });
    } catch (err) {
      this.core.warn(err);
      return false;
    }
    return done;
  }

  /**
   * `post` stores the visitor's note and clears their draft from presence
   * in the same update. A name typed in the compose card is saved in this
   * browser, as a comment's is.
   */
  private post(input: PostInput): boolean {
    const doc = this.session?.doc;
    const lib = this.lib;
    if (!doc || !lib || !this.core.loaded) return false;
    const me = identities.ensure(input.name);
    const name = me.name || this.identity.name;
    let posted = false;
    try {
      doc.update((root, presence) => {
        posted = lib.addNote(root, {
          id: newId(),
          author: me.id,
          name,
          color: this.identity.color,
          text: input.text,
          createdAt: Date.now(),
          x: input.x,
          y: input.y,
          w: input.w,
          anchor: input.anchor,
          strokes: input.strokes,
        });
        if (posted) presence.set({ name, draft: null } as Indexable);
      }, 'post a note');
    } catch (err) {
      this.core.warn(err);
      return false;
    }
    if (posted) {
      this.pendingPosts.push({ input, seq: doc.getChangeID().getClientSeq() });
      this.core.say('Note posted.');
    }
    return posted;
  }

  /**
   * `reply` stores a reply under the name typed with it, saved in this
   * browser as a note's is, else the saved or random name. A newly saved
   * name goes to presence in the same update.
   */
  private reply(noteId: string, text: string, name = ''): boolean {
    const doc = this.session?.doc;
    const lib = this.lib;
    if (!doc || !lib || !this.core.loaded) return false;
    const before = identities.load()?.name ?? '';
    const me = identities.ensure(name);
    const shown = me.name || this.identity.name;
    let replied = false;
    try {
      doc.update((root, presence) => {
        replied = lib.addReply(root, noteId, {
          id: newId(),
          author: me.id,
          name: shown,
          text,
          createdAt: Date.now(),
        });
        if (replied && me.name !== before) {
          presence.set({ name: shown } as Indexable);
        }
      }, 'reply to a note');
    } catch (err) {
      this.core.warn(err);
      return false;
    }
    return replied;
  }

  /**
   * `attribution` is who resolves a note: this browser's identity, under
   * its saved name or else the random one.
   */
  private attribution(): { id: string; name: string } {
    const me = identities.ensure();
    return { id: me.id, name: me.name || this.identity.name };
  }

  /**
   * `reset` drops a closed session's notes, drafts and counts. The layer
   * and the visitor's own draft stay for the next session.
   */
  private reset(): void {
    this.layer?.setNotes([]);
    this.layer?.setVisitors([]);
    this.known = undefined;
    this.mineSeen = new Map();
    this.remoteChanged = false;
    this.pendingPosts = [];
    this.sendFailed = false;
    this.setCounts(-1, -1);
  }

  /**
   * `phaseChanged` shows and announces a failure and announces losing and
   * regaining the connection.
   */
  private phaseChanged(was: Phase, phase: Phase): void {
    if (phase === 'error') {
      const text = `Couldn’t load the notes. ${this.core.failure}`;
      this.notice.replaceChildren(document.createTextNode(text));
      this.notice.hidden = false;
      if (was !== phase) this.core.say(text);
    } else if (was === 'error') {
      this.notice.hidden = true;
    } else if (was === 'live' && phase === 'offline') {
      this.core.say(
        'Connection lost. Notes you post will send when you are back online.',
      );
    } else if (was === 'offline' && phase === 'live') {
      this.core.say('Back online.');
    }
    if (this.core.refocus && phase !== 'idle' && phase !== 'connecting') {
      this.core.refocus = false;
      if (phase === 'error') this.core.again.focus();
    }
  }
}
