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
import { counterStyles } from './counter-styles';
import { renderFlaps } from './flaps';
import { digits, viewFaces, viewsLabel } from './format';
import { deriveDocumentKey, viewsKeyPrefix } from './key';
import { countView, readViews, ViewsRoot } from './views';
import {
  defaultRpcAddr,
  Phase,
  Sdk,
  Session,
  WidgetCore,
  widgetAttributes,
} from './widget';

// The board is always full: the counts are all the counter shows, so there
// is no quiet form to fold to. While live, the amber dot says so and the
// status word moves to the accessible text only; every other phase shows it.
const shell = `
<div class="w" data-phase="idle" data-strip="full" role="group" aria-label="Page views">
  <i class="probe" hidden></i>
  <div class="board">
    <span class="unit">
      <span class="dot" aria-hidden="true"></span>
      <span class="readers-label" aria-hidden="true">Reading now</span>
      <span class="flaps" data-count="readers" aria-hidden="true"></span>
      <span class="sr" data-sr="readers"></span>
    </span>
    <span class="unit">
      <span class="views-label" aria-hidden="true">Views</span>
      <span class="flaps" data-count="views" aria-hidden="true"></span>
      <span class="sr" data-sr="views"></span>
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
 * `YorkieCounter` is the `<yorkie-counter>` element: a live page-view count
 * and a "reading now" count for the page it sits on, compact enough for a
 * post's meta line, a sidebar or a footer.
 *
 * Attributes: `api-key` (the project's public key), `rpc-addr` (defaults to
 * Yorkie's hosted API), `document-key` (defaults to one derived from the page
 * location with the `views-` prefix) and `theme` (`light`, `dark` or
 * `auto`). Attributes are read when the widget connects: once it is in the
 * document and the page is idle, wherever it sits, since a view counts the
 * page load rather than a scroll. Changing `api-key`, `rpc-addr` or
 * `document-key` later connects again. Each page load counts one view per
 * document key; reconnecting does not count again.
 */
export class YorkieCounter extends HTMLElement {
  /**
   * `observedAttributes` lists the attributes followed after connect.
   */
  static get observedAttributes(): Array<string> {
    return [...widgetAttributes];
  }

  private core: WidgetCore<ViewsRoot>;
  private notice: HTMLParagraphElement;
  private sdk?: Sdk;
  private readers = -1;
  // The views shown, `undefined` while unknown.
  private views?: number;
  private renderQueued = false;

  constructor() {
    super();
    this.core = new WidgetCore<ViewsRoot>(this, shell, counterStyles, {
      tag: 'yorkie-counter',
      keyNeeded: 'The counter needs an API key. ',
      eager: true,
      defaultDocumentKey: () =>
        deriveDocumentKey(window.location, viewsKeyPrefix),
      createDocument: (sdk, session, documentKey) =>
        this.createDocument(sdk, session, documentKey),
      onLoaded: (session) => this.onLoaded(session),
      setReaders: (count) => this.setReaders(count),
      reset: () => this.reset(),
      showSetup: (message) => this.showSetup(message),
      hideSetup: () => (this.notice.hidden = true),
      phaseChanged: (was, phase) => this.phaseChanged(was, phase),
    });
    this.notice = this.core.$('.notice');
    this.renderReaders();
    this.renderViews();
  }

  /**
   * `session` is the current connection, if any.
   */
  private get session(): Session<ViewsRoot> | undefined {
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
   * `disconnectedCallback` releases the connection once the element has
   * left the document (a move within the page keeps it).
   */
  disconnectedCallback(): void {
    this.core.disconnected();
  }

  /**
   * `attributeChangedCallback` follows `theme` changes. A change to
   * `api-key`, `rpc-addr` or `document-key` leaves the setup message, or
   * drops the current count and connects again.
   */
  attributeChangedCallback(name: string, old: unknown, value: unknown): void {
    this.core.attributeChanged(name, old, value);
  }

  /**
   * `createDocument` makes the count's document, without presence, and
   * follows its changes, refused writes and epoch mismatches.
   */
  private createDocument(
    sdk: Sdk,
    session: Session<ViewsRoot>,
    documentKey: string,
  ): Document<ViewsRoot> {
    this.sdk = sdk;
    const doc = new sdk.Document<ViewsRoot>(documentKey, {
      disablePresence: true,
    });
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
        // A push or pull went through, so the fresh attach worked.
        if (event.value === sdk.DocSyncStatus.Synced) session.recovered = false;
      }),
      doc.subscribe('write-rejected', () => {
        queueMicrotask(() => this.recover(session));
      }),
      doc.subscribe('epoch-mismatch', () => {
        queueMicrotask(() => this.recover(session));
      }),
    );
    return doc;
  }

  /**
   * `onLoaded` counts this page view, once per page load and document key,
   * then shows the count.
   */
  private onLoaded(session: Session<ViewsRoot>): void {
    if (session.doc && this.sdk) {
      // Scoped by server and project too: two counters on one page that
      // share a document-key but count for different projects each count.
      // Trailing slashes go, as the transport drops them too.
      const scope = [
        (this.getAttribute('rpc-addr')?.trim() || defaultRpcAddr).replace(
          /\/+$/,
          '',
        ),
        this.getAttribute('api-key')?.trim() ?? '',
        session.doc.getKey(),
      ].join(' ');
      try {
        countView(session.doc, this.sdk, scope);
      } catch (err) {
        // A document at its size limit refuses the new counter locally.
        // The count still shows and the reading-now channel still attaches.
        this.core.warn(err);
      }
    }
    this.render(true);
  }

  /**
   * `recover` attaches fresh once after a refused write or an epoch
   * mismatch: the SDK stops syncing the document after either. The view was
   * already counted, so the fresh attach only reads. A fresh session that
   * hits either again before syncing anything waits for "Try again"
   * instead of looping.
   */
  private recover(session: Session<ViewsRoot>): void {
    if (this.session !== session) return;
    this.core.close(false);
    if (session.recovered) {
      this.core.failure = 'The count changed on the server.';
      this.core.setPhase('error');
      return;
    }
    void this.core.connect(true);
  }

  /**
   * `reset` drops the closed session's counts back to unknown.
   */
  private reset(): void {
    this.setReaders(-1);
    this.views = undefined;
    this.renderViews();
  }

  /**
   * `showSetup` shows the setup message under the board.
   */
  private showSetup(message: Array<Node>): void {
    this.notice.replaceChildren(...message);
    this.notice.hidden = false;
  }

  /**
   * `phaseChanged` shows and announces a failure, announces losing and
   * regaining the connection, and keeps focus sensible after "Try again".
   * Count changes are never announced: the reading-now count churns.
   */
  private phaseChanged(was: Phase, phase: Phase): void {
    if (phase === 'error') {
      const text = `Couldn’t load the view count. ${this.core.failure}`;
      this.notice.replaceChildren(document.createTextNode(text));
      this.notice.hidden = false;
      if (was !== phase) this.core.say(text);
    } else if (was === 'error') {
      // A setup message, if any, replaces the notice right after this.
      this.notice.hidden = true;
    } else if (was === 'live' && phase === 'offline') {
      this.core.say('Connection lost.');
    } else if (was === 'offline' && phase === 'live') {
      this.core.say('Back online.');
    }
    if (this.core.refocus) this.restoreFocus(phase);
  }

  /**
   * `restoreFocus` follows "Try again": the button hides under focus as the
   * widget leaves the error phase, so the board holds focus while it
   * connects, and the button takes it back if the retry fails. Focus the
   * reader moved elsewhere meanwhile stays where it is.
   */
  private restoreFocus(phase: Phase): void {
    const { board, again, shadow } = this.core;
    const active = document.activeElement;
    if (phase === 'idle' || phase === 'connecting') {
      // The retry's own close passes through idle before connecting.
      if (
        shadow.activeElement === again ||
        (shadow.activeElement !== board &&
          (!active || active === document.body))
      ) {
        board.tabIndex = -1;
        board.focus();
      }
      if (shadow.activeElement === board) return;
    } else if (phase === 'error' && shadow.activeElement === board) {
      again.focus();
    }
    this.core.refocus = false;
  }

  private setReaders(count: number): void {
    if (this.readers === count) return;
    this.readers = count;
    this.renderReaders();
  }

  private renderReaders(): void {
    const value = this.readers;
    renderFlaps(
      this.core.$('[data-count="readers"]'),
      value < 0 ? ['–', '–'] : digits(value),
    );
    this.core.$('[data-sr="readers"]').textContent =
      value < 0 ? '' : `${value} reading now.`;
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
    const views = readViews(doc.getRoot());
    if (!initial && views === this.views) return;
    this.views = views;
    this.renderViews();
  }

  /**
   * `renderViews` shows the views on flap tiles; a compact face's `.` is a
   * narrow separator rather than a tile of its own.
   */
  private renderViews(): void {
    const flaps = this.core.$('[data-count="views"]');
    const faces = viewFaces(this.views ?? NaN);
    renderFlaps(flaps, faces);
    faces.forEach((face, i) =>
      flaps.children[i].classList.toggle('sep', face === '.'),
    );
    this.core.$('[data-sr="views"]').textContent = !this.core.loaded
      ? ''
      : viewsLabel(this.views ?? NaN);
  }
}
