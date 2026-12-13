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
import { el } from './dom';
import { renderFlaps } from './flaps';
import { digits } from './format';
import { cleanName } from './identity';
import { deriveDocumentKey, presenceKeyPrefix } from './key';
import { presenceStyles } from './presence-styles';
import {
  PeerEntry,
  PresenceState,
  readPeer,
  StackSummary,
  summarize,
} from './presence/model';
import {
  createIdentity,
  isPaletteColor,
  PresenceIdentity,
  textOn,
} from './presence/names';
import type { PresenceOverlay } from './presence/overlay';
import { Phase, Sdk, Session, WidgetCore, widgetAttributes } from './widget';

/**
 * `PresenceRoot` is the widget's document root, which stays empty: only
 * presence is ever written.
 */
type PresenceRoot = Record<string, never>;

/**
 * `PresenceUpdate` is a part of the visitor's presence to send.
 */
export type PresenceUpdate = Partial<Pick<PresenceState, 'cursor' | 'ink'>>;

export const presenceIdentityKey = 'yorkie-widgets-presence-identity';
export const presenceQuietKey = 'yorkie-widgets-presence-quiet';

// The visitor's names list in the screen-reader text only while this few
// others are here; past it, the sentence would only grow.
const namedOthers = 3;

let identity: PresenceIdentity | undefined;

/**
 * `loadIdentity` returns this browser's presence identity, made up and kept
 * on first use. Every presence element on the page shares it. Storage that
 * throws (a sandboxed frame, blocked site data) still yields an identity,
 * one per page load.
 */
export function loadIdentity(): PresenceIdentity {
  if (identity) return identity;
  try {
    const raw = JSON.parse(localStorage.getItem(presenceIdentityKey) ?? '');
    const name = typeof raw?.name === 'string' ? cleanName(raw.name) : '';
    if (name && typeof raw.color === 'string' && isPaletteColor(raw.color)) {
      identity = { name, color: raw.color };
      return identity;
    }
  } catch {
    // Missing, unreadable or invalid: make a new one below.
  }
  identity = createIdentity();
  try {
    localStorage.setItem(presenceIdentityKey, JSON.stringify(identity));
  } catch {
    // Kept for this page load only.
  }
  return identity;
}

/**
 * `resetIdentityForTest` forgets the identity read from storage.
 */
export function resetIdentityForTest(): void {
  identity = undefined;
}

/**
 * `readQuiet` reads whether this browser turned Quiet on.
 */
function readQuiet(): boolean {
  try {
    return localStorage.getItem(presenceQuietKey) === '1';
  } catch {
    return false;
  }
}

/**
 * `writeQuiet` remembers Quiet in this browser.
 */
function writeQuiet(quiet: boolean): void {
  try {
    if (quiet) localStorage.setItem(presenceQuietKey, '1');
    else localStorage.removeItem(presenceQuietKey);
  } catch {
    // Remembered for this page load only.
  }
}

/**
 * `coarsePointer` reports whether the primary pointer is a finger. Touch has
 * no hover, so a shared cursor would only be the last tap.
 */
function coarsePointer(): boolean {
  return !!window.matchMedia?.('(pointer: coarse)').matches;
}

// 16px stroke icons on the board's figures, like the comments' add-reaction
// chip. Quiet is the pointer arrow with a slash; Draw is a pen. The slash
// runs across the arrow's axis, not along its long edge, and the mask cuts
// a gap around it: at 16px a slash parallel to that edge, or one drawn
// straight over the arrow, merged with it. The mask id stays inside the
// widget's shadow root.
const quietIcon = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"><mask id="quiet-gap" maskUnits="userSpaceOnUse" x="0" y="0" width="16" height="16"><rect width="16" height="16" fill="#fff"/><path d="M14 2L2 14" stroke="#000" stroke-width="3"/></mask><path d="M3.5 1.5v11.5l3.25-2.875 2.125 4.875 2.25-1-2.125-4.75h4.25z" mask="url(#quiet-gap)"/><path class="slash" d="M14 2L2 14"/></svg>`;
const drawIcon = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"><path d="M10.5 2.5l3 3-7.8 7.8-3.7.7.7-3.7z"/><path d="M9 4l3 3"/></svg>`;

// The status word moves to the accessible text while live, as on the
// counter: the amber dot says it.
const shell = `
<div class="w" data-phase="idle" data-strip="full" role="group" aria-label="Who is here">
  <i class="probe" hidden></i>
  <div class="board">
    <span class="unit">
      <span class="dot" aria-hidden="true"></span>
      <span class="here-label" aria-hidden="true">Here now</span>
      <span class="flaps" data-count="here" aria-hidden="true"></span>
    </span>
    <span class="stack" aria-hidden="true"></span>
    <span class="sr" data-sr="here"></span>
    <span class="tools">
      <button class="tool" data-tool="quiet" type="button" aria-pressed="false" aria-label="Quiet" title="Quiet: hide cursors and stop sharing yours" hidden>${quietIcon}</button>
      <button class="tool" data-tool="draw" type="button" aria-pressed="false" aria-label="Draw" title="Draw (Esc to stop)" hidden>${drawIcon}</button>
    </span>
    <span class="end">
      <span class="status"></span>
      <button class="again" type="button" hidden>Try again</button>
    </span>
  </div>
  <p class="notice" hidden></p>
  <div class="sr" data-status aria-live="polite" aria-atomic="true"></div>
</div>`;

/**
 * `YorkiePresence` is the `<yorkie-presence>` element: who is on this page
 * right now, as a compact board strip with the count and a stack of avatar
 * dots. With `cursors`, visitors see each other's cursors over `area`; with
 * `ink` too, they can draw short strokes that fade within seconds.
 *
 * Attributes: `api-key`, `rpc-addr`, `document-key` (defaults to one derived
 * from the page location with the `presence-` prefix) and `theme`, as for
 * the other widgets; `cursors` and `ink` (boolean) and `area` (a CSS
 * selector, `body` by default), followed at any time. Like the counter, it
 * connects once the page is idle, so a strip in a header counts readers who
 * never scroll. The cursor and ink code loads on its own the first time
 * `cursors` is on.
 */
export class YorkiePresence extends HTMLElement {
  /**
   * `observedAttributes` lists the attributes followed after connect.
   */
  static get observedAttributes(): Array<string> {
    return [...widgetAttributes, 'cursors', 'ink', 'area'];
  }

  private core: WidgetCore<PresenceRoot>;
  private notice: HTMLParagraphElement;
  private quietButton: HTMLButtonElement;
  private drawButton: HTMLButtonElement;
  private identity = loadIdentity();
  private quiet = readQuiet();
  private drawing = false;
  private overlay?: PresenceOverlay;
  // Bumped whenever the overlay is dropped, so a chunk that loads after
  // that does not bring it back.
  private overlayRun = 0;
  // The `area` selector last warned about, so a missing area warns once.
  private areaWarned?: string;
  private stackKey = '';
  // The count last announced through `presencechange`; -1 before the first.
  private announced = -1;
  private renderQueued = false;
  private sendFailed = false;

  constructor() {
    super();
    this.core = new WidgetCore<PresenceRoot>(this, shell, presenceStyles, {
      tag: 'yorkie-presence',
      keyNeeded: 'The presence strip needs an API key. ',
      eager: true,
      readers: false,
      defaultDocumentKey: () =>
        deriveDocumentKey(window.location, presenceKeyPrefix),
      initialPresence: () => this.initialPresence(),
      createDocument: (sdk, session, documentKey) =>
        this.createDocument(sdk, session, documentKey),
      onLoaded: () => {
        this.render();
        this.syncFeatures();
      },
      reset: () => this.reset(),
      showSetup: (message) => {
        this.notice.replaceChildren(...message);
        this.notice.hidden = false;
      },
      hideSetup: () => (this.notice.hidden = true),
      phaseChanged: (was, phase) => this.phaseChanged(was, phase),
      onConnected: () => this.syncFeatures(),
      onDisconnected: () => this.dropOverlay(),
    });
    this.notice = this.core.$('.notice');
    this.quietButton = this.core.$('[data-tool="quiet"]');
    this.drawButton = this.core.$('[data-tool="draw"]');
    this.quietButton.addEventListener('click', () =>
      this.setQuiet(!this.quiet),
    );
    this.drawButton.addEventListener('click', () =>
      this.setDrawing(!this.drawing),
    );
    this.renderStack(summarize([], ''));
    this.renderTools();
  }

  /**
   * `session` is the current connection, if any.
   */
  private get session(): Session<PresenceRoot> | undefined {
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
   * `disconnectedCallback` removes the cursor overlay and releases the
   * connection once the element has left the document.
   */
  disconnectedCallback(): void {
    this.core.disconnected();
  }

  /**
   * `attributeChangedCallback` turns cursors and ink on or off and moves the
   * overlay to a new `area`; the shared attributes go to the core.
   */
  attributeChangedCallback(name: string, old: unknown, value: unknown): void {
    if (name === 'cursors' || name === 'ink' || name === 'area') {
      if (old !== value) this.syncFeatures();
      return;
    }
    this.core.attributeChanged(name, old, value);
  }

  private get cursorsOn(): boolean {
    return this.hasAttribute('cursors');
  }

  private get inkOn(): boolean {
    return this.inkShown && !coarsePointer();
  }

  // Whether peers' ink is drawn: the page opted in, even where this
  // visitor's coarse pointer cannot draw.
  private get inkShown(): boolean {
    return this.cursorsOn && this.hasAttribute('ink');
  }

  private initialPresence(): Indexable {
    return { ...this.identity, cursor: null, ink: null };
  }

  /**
   * `createDocument` makes the document, with presence and an empty root,
   * and renders the stack whenever someone arrives, leaves or moves.
   */
  private createDocument(
    sdk: Sdk,
    session: Session<PresenceRoot>,
    documentKey: string,
  ): Document<PresenceRoot> {
    const doc = new sdk.Document<PresenceRoot>(documentKey);
    session.unsubs.push(doc.subscribe('presence', () => this.scheduleRender()));
    return doc;
  }

  private scheduleRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    queueMicrotask(() => {
      this.renderQueued = false;
      this.render();
    });
  }

  /**
   * `peers` reads every presence in the document. The visitor's own entry
   * is the local identity rather than what came back from the server, and
   * every other entry goes through `readPeer`, since anyone with the API key
   * can write any presence.
   */
  private peers(doc: Document<PresenceRoot>): {
    selfId: string;
    entries: Array<PeerEntry>;
  } {
    const selfId = doc.getChangeID().getActorID();
    const entries: Array<PeerEntry> = [];
    const seen = new Set<string>();
    for (const { clientID, presence } of doc.getPresences()) {
      if (seen.has(clientID)) continue;
      seen.add(clientID);
      if (clientID === selfId) {
        entries.push({
          clientID,
          presence: { ...this.identity, cursor: null, ink: null },
        });
        continue;
      }
      const peer = readPeer(presence);
      if (peer) entries.push({ clientID, presence: peer });
    }
    return { selfId, entries };
  }

  private render(): void {
    const doc = this.session?.doc;
    if (!doc || !this.core.loaded) return;
    const { selfId, entries } = this.peers(doc);
    this.renderStack(summarize(entries, selfId));
    this.overlay?.setPeers(entries.filter((e) => e.clientID !== selfId));
  }

  /**
   * `renderStack` shows the count on flap tiles and the avatar dots, the
   * visitor's own first. Cursor moves arrive every 80 ms per visitor, so
   * the stack is rebuilt only when who is shown changes.
   */
  private renderStack(summary: StackSummary): void {
    const known = this.core.loaded;
    const key = known
      ? [
          summary.count,
          summary.rest,
          ...summary.shown.map((d) => `${d.clientID}:${d.name}:${d.color}`),
        ].join('|')
      : '';
    if (key === this.stackKey && this.stackKey !== '') return;
    this.stackKey = key;
    renderFlaps(
      this.core.$('[data-count="here"]'),
      known ? digits(summary.count) : ['–', '–'],
    );
    // Lets the host page react to who is here, such as a hero that plays a
    // scripted demo only while the visitor is alone. 0 means unknown.
    const count = known ? summary.count : 0;
    if (count !== this.announced) {
      this.announced = count;
      this.dispatchEvent(
        new CustomEvent('presencechange', { detail: { count } }),
      );
    }
    const stack = this.core.$('.stack');
    const dots: Array<HTMLElement> = [];
    if (known) {
      for (const dot of summary.shown) {
        const node = el('span', dot.self ? 'avatar self' : 'avatar');
        node.textContent = dot.initial;
        node.title = dot.self ? `${dot.name} (you)` : dot.name;
        node.style.setProperty('--c', dot.color);
        node.style.setProperty('--t', textOn(dot.color));
        dots.push(node);
      }
      if (summary.rest > 0) dots.push(el('span', 'rest', `+${summary.rest}`));
    }
    stack.replaceChildren(...dots);
    let label = known ? summary.label : '';
    const others = summary.shown.filter((d) => !d.self);
    if (known && others.length > 0 && summary.count - 1 <= namedOthers) {
      label += ` ${others.map((d) => d.name).join(', ')}.`;
    }
    this.core.$('[data-sr="here"]').textContent = label;
  }

  private renderTools(): void {
    this.quietButton.hidden = !this.cursorsOn;
    this.quietButton.setAttribute('aria-pressed', String(this.quiet));
    this.drawButton.hidden = !this.inkOn;
    this.drawButton.setAttribute('aria-pressed', String(this.drawing));
  }

  /**
   * `setQuiet` stops sending the cursor and hides everyone else's, and
   * remembers the choice in this browser. Quiet leaves draw mode: drawing
   * is taking part.
   */
  private setQuiet(quiet: boolean): void {
    this.quiet = quiet;
    writeQuiet(quiet);
    if (quiet) {
      this.drawing = false;
      this.sendPresence({ cursor: null, ink: null });
    }
    this.renderTools();
    this.overlay?.setDrawing(this.drawing);
    this.overlay?.setQuiet(quiet);
  }

  /**
   * `setDrawing` enters or leaves draw mode. Drawing turns Quiet off, since
   * a stroke nobody sees, over cursors the visitor hid, helps no one.
   */
  private setDrawing(drawing: boolean): void {
    this.drawing = drawing && this.inkOn;
    if (this.drawing && this.quiet) {
      this.quiet = false;
      writeQuiet(false);
      this.overlay?.setQuiet(false);
    }
    this.renderTools();
    this.overlay?.setDrawing(this.drawing);
  }

  /**
   * `sendPresence` writes `update` into the visitor's presence. Quiet keeps
   * the cursor and ink to itself, whatever asks.
   */
  private sendPresence(update: PresenceUpdate): void {
    const doc = this.session?.doc;
    if (!doc || !this.core.loaded) return;
    const next: PresenceUpdate = { ...update };
    if (this.quiet) {
      if (next.cursor) delete next.cursor;
      if (next.ink) delete next.ink;
    }
    if (!('cursor' in next) && !('ink' in next)) return;
    try {
      doc.update((_, presence) => presence.set(next as Indexable));
    } catch (err) {
      // A removed or read-only document refuses updates; say so once.
      if (!this.sendFailed) this.core.warn(err);
      this.sendFailed = true;
    }
  }

  /**
   * `syncFeatures` follows `cursors`, `ink` and `area`: it shows the
   * toggles that apply and loads, moves or removes the overlay.
   */
  private syncFeatures(): void {
    if (!this.inkOn) this.drawing = false;
    this.renderTools();
    const want = this.cursorsOn && this.isConnected && this.core.loaded;
    if (!want) {
      if (this.overlay && this.core.loaded) {
        this.sendPresence({ cursor: null, ink: null });
      }
      this.dropOverlay();
      return;
    }
    this.checkArea();
    if (this.overlay) {
      this.overlay.refreshArea();
      this.overlay.setInk(this.inkShown);
      this.overlay.setDrawing(this.drawing);
      return;
    }
    const run = this.overlayRun;
    import('./presence/overlay')
      .then(({ PresenceOverlay }) => {
        if (run !== this.overlayRun || this.overlay) return;
        if (!this.cursorsOn || !this.isConnected || !this.core.loaded) return;
        this.overlay = new PresenceOverlay({
          area: () => this.findArea(),
          strip: this,
          ink: this.inkShown,
          color: this.identity.color,
          quiet: this.quiet,
          send: (update) => this.sendPresence(update),
          onDrawEnd: () => this.setDrawing(false),
        });
        this.overlay.setDrawing(this.drawing);
        this.render();
      })
      .catch((err) => this.core.warn(err));
  }

  private dropOverlay(): void {
    this.overlayRun++;
    this.overlay?.destroy();
    this.overlay = undefined;
  }

  private get areaSelector(): string {
    return this.getAttribute('area')?.trim() || 'body';
  }

  /**
   * `findArea` resolves the `area` selector, or undefined when it is invalid or
   * matches nothing yet. There is no fallback to the body: visitors whose
   * cursors were relative to different elements would misplace each other.
   * The overlay looks it up again until it matches, so an area that a
   * single-page app renders late, or replaces, is picked up.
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
      `area "${selector}" matches no element yet; cursors wait for it.`,
    );
  }

  /**
   * `reset` drops a closed session's stack and overlay.
   */
  private reset(): void {
    this.dropOverlay();
    this.drawing = false;
    this.sendFailed = false;
    this.stackKey = '';
    this.renderStack(summarize([], ''));
    this.renderTools();
  }

  /**
   * `phaseChanged` shows and announces a failure and announces losing and
   * regaining the connection. Arrivals and departures are never announced:
   * on a busy page they churn.
   */
  private phaseChanged(was: Phase, phase: Phase): void {
    if (phase === 'error') {
      const text = `Couldn’t load who is here. ${this.core.failure}`;
      this.notice.replaceChildren(document.createTextNode(text));
      this.notice.hidden = false;
      if (was !== phase) this.core.say(text);
    } else if (was === 'error') {
      this.notice.hidden = true;
    } else if (was === 'live' && phase === 'offline') {
      this.core.say('Connection lost.');
    } else if (was === 'offline' && phase === 'live') {
      this.core.say('Back online.');
    }
    if (this.core.refocus && phase !== 'idle' && phase !== 'connecting') {
      this.core.refocus = false;
      if (phase === 'error') this.core.again.focus();
    }
  }
}
