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
import type { Channel, Client, Document, Indexable } from '@yorkie-js/sdk';
import { fromTemplate, el } from './dom';
import { channelKeyFor, deriveDocumentKey, isValidDocumentKey } from './key';
import {
  canvasLuminance,
  groundOf,
  hostThemeAttributes,
  isDarkHost,
  isLightBoard,
  parsePaint,
} from './theme';

export const defaultRpcAddr = 'https://api.yorkie.dev';
const dashboardUrl = 'https://yorkie.dev/dashboard';

/**
 * `Sdk` is the on-demand part of `@yorkie-js/sdk` (see `./sdk`).
 */
export type Sdk = typeof import('./sdk');
let sdkLoad: Promise<Sdk> | undefined;

/**
 * `loadSdk` fetches the SDK chunk once per page. The entry file renders the
 * shell without it; a failed load is forgotten so "Try again" refetches.
 */
function loadSdk(): Promise<Sdk> {
  if (!sdkLoad) {
    sdkLoad = import('./sdk').catch((err) => {
      sdkLoad = undefined;
      throw err;
    });
  }
  return sdkLoad;
}

/**
 * `whenIdle` runs `task` once the browser is idle, or soon where it cannot
 * tell.
 */
function whenIdle(task: () => void): void {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(task, { timeout: 3000 });
  } else {
    setTimeout(task, 200);
  }
}

export type Phase =
  | 'idle'
  | 'connecting'
  | 'live'
  | 'offline'
  | 'error'
  | 'config';

const statusText: Record<Phase, string> = {
  idle: '',
  connecting: 'Connecting',
  live: 'Live',
  offline: 'Offline',
  error: 'Not connected',
  config: 'Setup needed',
};

/**
 * `Session` is one connection: a client, the widget's document and, unless
 * the widget opts out, the "reading now" channel, torn down together.
 */
export type Session<R> = {
  client: Client;
  doc?: Document<R>;
  channel?: Channel;
  unsubs: Array<() => void>;
  connecting: boolean;
  closed: boolean;
  keepalive: boolean;
  released: boolean;
  // The watch stream's last reported state, kept from before the load.
  streamDown: boolean;
  // Attached on its own after an epoch mismatch, and not synced since.
  recovered: boolean;
};

/**
 * `ConfigPart` is a piece of a setup message: a tag (`strong`, `code`, `a`
 * for the dashboard link, or '' for plain text) and its text.
 */
export type ConfigPart = [string, string];

/**
 * `failureReason` turns a connect error into a recovery hint.
 */
function failureReason(err: unknown): string {
  const text = String((err as { message?: string })?.message ?? err);
  if (/unauthenticated|permission|api.?key|forbidden|401|403/i.test(text)) {
    return 'The API key was refused. Check api-key and the project’s allowed origins.';
  }
  return 'Check your connection.';
}

/**
 * `settle` waits for `task` and ignores its failure, including a throw
 * before it returns a promise: `detach` throws at once for a document whose
 * attach never finished.
 */
async function settle(task: () => Promise<unknown>): Promise<void> {
  try {
    await task();
  } catch {
    // The caller goes on to the next step of the teardown.
  }
}

/**
 * `release` detaches and deactivates a session's client once. A failed
 * detach never skips the deactivate, and a refused deactivate falls back to
 * a keepalive one, which stops the client's loops and streams locally.
 */
async function release<R>(session: Session<R>): Promise<void> {
  if (session.released) return;
  session.released = true;
  const { client, doc, channel, keepalive } = session;
  if (!client.isActive()) return;
  if (!keepalive) {
    if (doc) await settle(() => client.detach(doc));
    if (channel) await settle(() => client.detach(channel));
  }
  try {
    await client.deactivate({ keepalive });
  } catch {
    await settle(() => client.deactivate({ keepalive: true }));
  }
}

/**
 * `widgetAttributes` are the attributes every widget follows after connect,
 * for its `observedAttributes`.
 */
export const widgetAttributes: ReadonlyArray<string> = [
  'theme',
  'api-key',
  'rpc-addr',
  'document-key',
];

/**
 * `WidgetHooks` is what a widget element tells its `WidgetCore`.
 */
export type WidgetHooks<R> = {
  // The element's name in setup messages and console warnings.
  tag: string;
  // The lead of the setup message shown with neither api-key nor rpc-addr.
  keyNeeded: string;
  // The document key without a document-key attribute; defaults to the
  // comments key derived from the page location.
  defaultDocumentKey?: () => string;
  // Makes the session's document with the widget's own options and
  // subscribes to it, pushing each unsubscribe onto `session.unsubs`. The
  // core follows the stream connection itself.
  createDocument: (
    sdk: Sdk,
    session: Session<R>,
    documentKey: string,
  ) => Document<R>;
  // The presence the document is attached with. The SDK otherwise attaches
  // with an empty one, which other clients would see until a first update.
  initialPresence?: () => Indexable;
  // Runs once the document is attached and the phase is live or offline,
  // before the "reading now" channel attaches.
  onLoaded: (session: Session<R>) => void;
  // `false` skips the "reading now" channel: a widget whose document has
  // presence counts its readers from it, and a second attachment would only
  // add a heartbeat per visitor. Defaults to true.
  readers?: boolean;
  // Shows the "reading now" count; -1 means unknown. Called only while the
  // channel is on.
  setReaders?: (count: number) => void;
  // Drops a closed session's state (rows, counts, timers, messages); the
  // core sets the phase to idle right after. The widget resets its readers
  // count here too.
  reset: () => void;
  // Puts a setup message in place of the content; the phase is already
  // `config`.
  showSetup: (message: Array<Node>) => void;
  // Brings the content back when an attribute change leaves the setup
  // message; the phase goes idle right after.
  hideSetup: () => void;
  // Runs after every `setPhase`, even to the same phase.
  phaseChanged?: (was: Phase, phase: Phase) => void;
  // Runs when api-key, rpc-addr or document-key changes, before the core
  // closes the session or leaves the setup message.
  documentChanged?: () => void;
  // Connects once the element is in the document and the page is idle,
  // instead of when it nears the viewport. A view counter must count page
  // loads, not scrolls: one in a footer would otherwise miss every reader
  // who leaves without scrolling.
  eager?: boolean;
  // Run in connected() before the core watches for the viewport, and in
  // disconnected() before the release is queued.
  onConnected?: () => void;
  onDisconnected?: () => void;
};

/**
 * `WidgetCore` is the part every Yorkie widget element shares, held by
 * composition: the Shadow DOM, the board's theming against the host page,
 * the lazy connect within 200px of the viewport (or, with `eager`, once the
 * page is idle), and one session of a
 * client, a document and (unless `readers` is false) a "reading now"
 * channel, with its status, "Try again" and setup messages. The element forwards its lifecycle callbacks
 * to `connected`, `disconnected` and `attributeChanged`.
 *
 * Composition rather than a base class keeps the SDK's types out of the
 * published declarations: an element's private fields are emitted without
 * their types, while a base class's protected members would carry them.
 *
 * The shell markup must hold `.w` (the themed root), `.probe`, `.board`,
 * `.status`, `.again` and `[data-status]` (a polite live region for status
 * messages).
 */
export class WidgetCore<R> {
  readonly shadow: ShadowRoot;
  readonly w: HTMLElement;
  readonly board: HTMLElement;
  readonly again: HTMLButtonElement;
  session?: Session<R>;
  phase: Phase = 'idle';
  loaded = false;
  failure = '';
  // Set by "Try again"; the element moves focus and clears it.
  refocus = false;

  private status: HTMLElement;
  private statusLive: HTMLElement;
  // Resolves the board's fill to a computed color.
  private probe: HTMLElement;
  private internals?: ElementInternals;
  private observer?: IntersectionObserver;
  private media?: MediaQueryList;
  private connectRun = 0;
  private connectQueued = false;
  private resume = false;
  private hostTheme?: MutationObserver;
  private schemeQueued = false;

  constructor(
    private host: HTMLElement,
    shell: string,
    styles: string,
    private hooks: WidgetHooks<R>,
  ) {
    this.shadow = host.attachShadow({ mode: 'open' });
    this.internals = host.attachInternals?.();
    const style = document.createElement('style');
    style.textContent = styles;
    this.shadow.append(style, fromTemplate(shell));
    this.w = this.$('.w');
    this.board = this.$('.board');
    this.again = this.$('.again');
    this.status = this.$('.status');
    this.statusLive = this.$('[data-status]');
    this.probe = this.$('.probe');
    this.again.addEventListener('click', this.retry);
  }

  /**
   * `connected` renders the shell and waits for the widget to near
   * the viewport before connecting.
   */
  connected(): void {
    this.applyScheme();
    this.markHeading();
    this.media = window.matchMedia?.('(prefers-color-scheme: dark)');
    this.media?.addEventListener?.('change', this.onScheme);
    this.hostTheme ??= new MutationObserver(this.onHostTheme);
    // The element itself too: a host may set --yorkie-board-bg on it later.
    for (const node of [document.documentElement, document.body, this.host]) {
      if (!node) continue;
      this.hostTheme.observe(node, {
        attributes: true,
        attributeFilter: hostThemeAttributes,
      });
    }
    document.addEventListener('transitionend', this.onHostTransition, true);
    document.addEventListener('load', this.onHostLoad, true);
    window.addEventListener('pagehide', this.onPageHide);
    window.addEventListener('pageshow', this.onPageShow);
    window.addEventListener('offline', this.onOffline);
    window.addEventListener('online', this.onOnline);
    this.hooks.onConnected?.();
    if (!this.session && this.phase !== 'config') this.observe();
    // Fetch the SDK chunk while the page is idle, so connecting on scroll
    // does not wait for a second round trip. Nothing connects yet.
    whenIdle(() => {
      if (this.host.isConnected && this.phase !== 'config') {
        loadSdk().catch(() => undefined);
      }
    });
  }

  /**
   * `disconnected` releases the connection once the element has
   * left the document (a move within the page keeps it).
   */
  disconnected(): void {
    this.observer?.disconnect();
    this.observer = undefined;
    this.media?.removeEventListener?.('change', this.onScheme);
    this.hostTheme?.disconnect();
    document.removeEventListener('transitionend', this.onHostTransition, true);
    document.removeEventListener('load', this.onHostLoad, true);
    window.removeEventListener('pagehide', this.onPageHide);
    window.removeEventListener('pageshow', this.onPageShow);
    window.removeEventListener('offline', this.onOffline);
    window.removeEventListener('online', this.onOnline);
    this.hooks.onDisconnected?.();
    // A move within the page reconnects the element before this runs, and
    // connected() has already observed again.
    queueMicrotask(() => {
      if (!this.host.isConnected) this.close(false);
    });
  }

  /**
   * `attributeChanged` follows `theme` changes. A change to
   * `api-key`, `rpc-addr` or `document-key` leaves the setup message, or
   * drops the current document and connects again: a framework that reuses
   * the element on another route must not write to the old page's document.
   */
  attributeChanged(name: string, old: unknown, value: unknown): void {
    if (name === 'theme') {
      this.applyScheme();
      return;
    }
    if (old === value) return;
    this.hooks.documentChanged?.();
    if (this.phase === 'config') {
      this.hooks.hideSetup();
      this.setPhase('idle');
    } else if (
      this.session ||
      this.phase === 'connecting' ||
      this.phase === 'error'
    ) {
      this.close(false);
      // With no session, close() leaves an error notice standing.
      if (this.phase === 'error') this.setPhase('idle');
    } else {
      return;
    }
    if (this.host.isConnected) this.observe();
  }

  private onScheme = () => this.applyScheme();

  /**
   * `markHeading` drops the widget's top margin under an author's own
   * heading, which already sets the widget apart from the article.
   */
  private markHeading(): void {
    const prev = this.host.previousElementSibling;
    const states = (this.internals as { states?: Set<string> } | undefined)
      ?.states;
    try {
      if (prev && /^H[1-6]$/.test(prev.tagName)) states?.add('after-heading');
      else states?.delete('after-heading');
    } catch {
      // Engines before `:state()` refuse the name; the margin stays.
    }
  }

  // A host theme toggle flips a class or attribute on <html> or <body>;
  // read the inherited color again on the next frame.
  private onHostTheme = () => {
    if (this.schemeQueued) return;
    this.schemeQueued = true;
    requestAnimationFrame(() => {
      this.schemeQueued = false;
      this.applyScheme();
    });
  };

  // A host that transitions `color` or its ground reads as the old color
  // mid-way; read it again when the transition ends.
  private onHostTransition = (event: TransitionEvent) => {
    if (
      (event.propertyName === 'color' ||
        event.propertyName === 'background-color') &&
      event.target instanceof Node &&
      event.target.contains(this.host)
    ) {
      this.applyScheme();
    }
  };

  // A skin switcher that swaps a stylesheet's href (minima's does) changes
  // no class or attribute; read the scheme again once the sheet loads.
  private onHostLoad = (event: Event) => {
    if (event.target instanceof HTMLLinkElement) this.onHostTheme();
  };

  private onPageHide = () => {
    this.resume = !!this.session || this.phase === 'connecting';
    this.close(true);
  };

  // A back/forward restore reconnects only a widget that was connected; one
  // that never neared the viewport keeps waiting for it.
  private onPageShow = (event: PageTransitionEvent) => {
    if (!event.persisted || !this.host.isConnected || this.session) return;
    if (this.resume) void this.connect();
    else if (this.phase !== 'config') this.observe();
  };

  private onOffline = () => {
    if (this.loaded) this.setPhase('offline');
  };

  // The window's `online` event only means a network is back. Confirm with a
  // round trip; the stream's own connection event flips to live otherwise.
  private onOnline = () => {
    const session = this.session;
    if (!session?.doc || !this.loaded || this.phase !== 'offline') return;
    session.client
      .sync(session.doc)
      .then(() => {
        if (this.session === session && this.phase === 'offline') {
          this.setPhase('live');
        }
      })
      .catch(() => undefined);
  };

  private observe(): void {
    if (this.observer || this.connectQueued) return;
    if (this.hooks.eager) {
      // After the shell renders and the host page's own loading settles, so
      // the counter does not compete with it; the idle timeout still bounds
      // the wait. A removal or a failure meanwhile cancels it.
      this.connectQueued = true;
      whenIdle(() => {
        this.connectQueued = false;
        if (this.host.isConnected && !this.session && this.phase === 'idle') {
          void this.connect();
        }
      });
      return;
    }
    if (typeof IntersectionObserver === 'undefined') {
      void this.connect();
      return;
    }
    this.observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        this.observer?.disconnect();
        this.observer = undefined;
        void this.connect();
      },
      { rootMargin: '200px' },
    );
    this.observer.observe(this.host);
  }

  /**
   * `$` finds an element in the shadow root.
   */
  $<T extends Element>(selector: string): T {
    return this.shadow.querySelector(selector) as T;
  }

  private attr(name: string): string | undefined {
    return this.host.getAttribute(name)?.trim() || undefined;
  }

  /**
   * `warn` logs `err` under the element's name.
   */
  warn(err: unknown): void {
    console.warn(`[${this.hooks.tag}]`, err);
  }

  /**
   * `connect` opens a session: it checks the attributes, loads the SDK,
   * activates a client, attaches the document and then, unless `readers` is
   * false, the "reading now" channel. `recovered` marks the attach that follows an epoch mismatch.
   */
  async connect(recovered = false): Promise<void> {
    if (this.session || this.phase === 'connecting') return;
    const apiKey = this.attr('api-key');
    const rpcAddr = this.attr('rpc-addr');
    if (!apiKey && !rpcAddr) {
      this.showConfig([
        ['strong', this.hooks.keyNeeded],
        ['', 'Set '],
        ['code', 'api-key'],
        ['', ' on '],
        ['code', `<${this.hooks.tag}>`],
        ['', ' to your project’s public key from the '],
        ['a', 'Yorkie Dashboard'],
        ['', '.'],
      ]);
      return;
    }
    const documentKey =
      this.attr('document-key') ??
      this.hooks.defaultDocumentKey?.() ??
      deriveDocumentKey(window.location);
    if (!isValidDocumentKey(documentKey)) {
      this.showConfig([
        ['strong', 'This document-key is not valid. '],
        ['', 'Use 4 to 120 characters from a–z, A–Z, 0–9 and '],
        ['code', '- . _ ~'],
        ['', '.'],
      ]);
      return;
    }

    const run = ++this.connectRun;
    this.failure = '';
    this.setPhase('connecting');
    let sdk: Sdk;
    try {
      sdk = await loadSdk();
    } catch (err) {
      if (run !== this.connectRun) return;
      this.warn(err);
      this.failure = 'The widget’s code didn’t load. Check your connection.';
      this.setPhase('error');
      return;
    }
    // Closed or retried while the chunk loaded.
    if (run !== this.connectRun || this.session) return;

    let client: Client;
    try {
      client = new sdk.Client({
        rpcAddr: rpcAddr ?? defaultRpcAddr,
        apiKey,
        userAgent: sdk.userAgent,
        // pagehide closes the session already. The SDK's own unload listener
        // would keep every client a reconnect replaces alive with the page.
        deactivateOnUnload: false,
      });
    } catch (err) {
      // A synchronous throw would otherwise leave "connecting" for good.
      this.warn(err);
      this.failure = failureReason(err);
      this.setPhase('error');
      return;
    }
    const session: Session<R> = {
      client,
      unsubs: [],
      connecting: true,
      closed: false,
      keepalive: false,
      released: false,
      streamDown: false,
      recovered,
    };
    this.session = session;
    this.loaded = false;

    try {
      await session.client.activate();
      if (session.closed) return;

      const doc = this.hooks.createDocument(sdk, session, documentKey);
      session.doc = doc;
      session.unsubs.push(
        doc.subscribe('connection', (event) => {
          session.streamDown =
            event.value !== sdk.StreamConnectionStatus.Connected;
          if (!this.loaded) return;
          this.setPhase(session.streamDown ? 'offline' : 'live');
        }),
      );
      const initialPresence = this.hooks.initialPresence?.();
      await session.client.attach(
        doc,
        initialPresence ? { initialPresence } : undefined,
      );
      if (session.closed) return;
      this.loaded = true;
      this.setPhase(
        navigator.onLine === false || session.streamDown ? 'offline' : 'live',
      );
      this.hooks.onLoaded(session);
      if (this.hooks.readers === false) return;

      const channel = new sdk.Channel(channelKeyFor(documentKey));
      session.channel = channel;
      session.unsubs.push(
        // This reader is always one of them, even when a background tab's
        // session briefly lapses and the server reports 0.
        channel.subscribe('presence', (event) =>
          this.hooks.setReaders?.(Math.max(1, event.count)),
        ),
      );
      await session.client.attach(channel);
      if (session.closed) return;
      this.hooks.setReaders?.(Math.max(1, channel.getSessionCount()));
    } catch (err) {
      if (session.closed) return;
      this.warn(err);
      if (this.loaded) return; // The document works; only the count is missing.
      this.failure = failureReason(err);
      this.setPhase('error');
    } finally {
      session.connecting = false;
      if (session.closed) void release(session);
    }
  }

  /**
   * `close` ends the session, if any, and resets the widget to idle. With
   * `keepalive` (pagehide), the client deactivates without detaching.
   */
  close(keepalive: boolean): void {
    this.connectRun++;
    const session = this.session;
    if (!session) {
      if (this.phase === 'connecting') this.setPhase('idle');
      return;
    }
    this.session = undefined;
    session.closed = true;
    session.keepalive = keepalive;
    for (const unsub of session.unsubs.splice(0)) unsub();
    if (!session.connecting) void release(session);
    this.loaded = false;
    this.hooks.reset();
    this.setPhase('idle');
  }

  private retry = () => {
    this.refocus = true;
    this.close(false);
    void this.connect();
  };

  private applyScheme(): void {
    const theme = this.host.getAttribute('theme');
    const dark =
      theme === 'dark' ||
      (theme !== 'light' &&
        isDarkHost(
          parsePaint(getComputedStyle(this.host).color),
          this.ground(),
        ));
    this.w.classList.toggle('dark', dark);
    // Read after the scheme: the default board ink lifts on dark hosts.
    const fill = parsePaint(getComputedStyle(this.probe).color);
    this.w.dataset.board = isLightBoard(fill) ? 'light' : 'dark';
  }

  /**
   * `ground` walks up from the widget, across shadow roots, to the nearest
   * opaque background and returns the luminance behind the widget. A
   * background image on the way (a gradient page) makes it unknown.
   */
  private ground(): number | undefined {
    const layers: Array<string> = [];
    let node: Element | undefined = this.host;
    while (node) {
      const style = getComputedStyle(node);
      layers.push(style.backgroundColor);
      if (parsePaint(style.backgroundColor)?.alpha === 1) break;
      if (style.backgroundImage && style.backgroundImage !== 'none') {
        return undefined;
      }
      node =
        node.parentElement ??
        (node.getRootNode() as Partial<ShadowRoot>).host ??
        undefined;
    }
    return groundOf(layers, canvasLuminance());
  }

  /**
   * `setPhase` moves the widget to `phase`: the status word, "Try again"
   * on error, then `phaseChanged`.
   */
  setPhase(phase: Phase): void {
    const was = this.phase;
    this.phase = phase;
    this.w.dataset.phase = phase;
    this.status.textContent = statusText[phase];
    this.again.hidden = phase !== 'error';
    this.hooks.phaseChanged?.(was, phase);
  }

  private showConfig(parts: Array<ConfigPart>): void {
    this.setPhase('config');
    this.hooks.showSetup(
      parts.map(([tag, text]) => {
        if (!tag) return document.createTextNode(text);
        const node = el(tag as 'code' | 'a', undefined, text);
        if (node instanceof HTMLAnchorElement) {
          node.href = dashboardUrl;
          node.target = '_blank';
          node.rel = 'noopener';
        }
        return node;
      }),
    );
  }

  /**
   * `say` announces a status message.
   */
  say(text: string): void {
    // Re-announce a repeated message by making it differ by a trailing space.
    const same = this.statusLive.textContent === text;
    this.statusLive.textContent = same ? text + ' ' : text;
  }
}
