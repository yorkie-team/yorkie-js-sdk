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
import type { Channel, Client, Document } from '@yorkie-js/sdk';
import { styles } from './styles';
import { IdentityStore, identityStorageKey, nameMax, newId } from './identity';
import { channelKeyFor, deriveDocumentKey, isValidDocumentKey } from './key';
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

export const defaultRpcAddr = 'https://api.yorkie.dev';
const dashboardUrl = 'https://yorkie.dev/dashboard';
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

type Sdk = typeof import('./sdk');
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

type Phase = 'idle' | 'connecting' | 'live' | 'offline' | 'error' | 'config';

const statusText: Record<Phase, string> = {
  idle: '',
  connecting: 'Connecting',
  live: 'Live',
  offline: 'Offline',
  error: 'Not connected',
  config: 'Setup needed',
};

type Session = {
  client: Client;
  doc?: Document<CommentsRoot>;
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

let shellTemplate: HTMLTemplateElement | undefined;
let iconTemplate: HTMLTemplateElement | undefined;

/**
 * `fromTemplate` clones static markup, parsing it once per kind.
 */
function fromTemplate(html: string, cache: 'shell' | 'icon'): DocumentFragment {
  let tpl = cache === 'shell' ? shellTemplate : iconTemplate;
  if (!tpl) {
    tpl = document.createElement('template');
    // Static markup only: nothing a visitor typed ever reaches innerHTML.
    tpl.innerHTML = html;
    if (cache === 'shell') shellTemplate = tpl;
    else iconTemplate = tpl;
  }
  return tpl.content.cloneNode(true) as DocumentFragment;
}

/**
 * `el` creates an element with an optional class and text content.
 */
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * `Paint` is a parsed CSS color: its relative luminance (WCAG, 0 to 1) and
 * its alpha.
 */
export type Paint = { y: number; alpha: number };

const linear = (v: number) =>
  v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const numbers = (text: string) =>
  text
    .match(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?%?/gi)
    ?.map((n) => (n.endsWith('%') ? parseFloat(n) / 100 : Number(n))) ?? [];

/**
 * `parsePaint` reads a computed CSS color. Computed colors keep their space
 * (Tailwind 4 uses oklch), so perceptual spaces are read by their lightness.
 * A keyword or an unknown form gives undefined.
 */
export function parsePaint(color: string): Paint | undefined {
  const open = color.indexOf('(');
  if (open < 0) return undefined;
  const fn = color.slice(0, open).trim().toLowerCase();
  const [main, slash] = color.slice(open + 1).split('/');
  // color() names its space first, and `display-p3` has a digit in it.
  const space = fn === 'color' ? (main.match(/^\s*([\w-]+)/)?.[1] ?? '') : fn;
  const nums = numbers(fn === 'color' ? main.replace(/^\s*[\w-]+/, '') : main);
  if (nums.length < 3) return undefined;
  const alpha = slash !== undefined ? (numbers(slash)[0] ?? 1) : (nums[3] ?? 1);
  let y: number;
  if (space === 'oklab' || space === 'oklch') {
    y = nums[0] ** 3;
  } else if (space === 'lab' || space === 'lch') {
    const l = nums[0];
    y = l > 8 ? ((l + 16) / 116) ** 3 : l / 903.3;
  } else if (space.startsWith('xyz')) {
    y = nums[1];
  } else {
    const scale = fn === 'color' ? 1 : 255;
    const ch = (n: number) =>
      space === 'srgb-linear' ? n / scale : linear(n / scale);
    y = 0.2126 * ch(nums[0]) + 0.7152 * ch(nums[1]) + 0.0722 * ch(nums[2]);
  }
  return { y: Math.min(1, Math.max(0, y)), alpha };
}

/**
 * `contrast` is the WCAG contrast ratio of two relative luminances.
 */
export function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/**
 * `groundOf` composites background colors, nearest first, down to the first
 * opaque one, or down to the canvas when every layer lets it through, and
 * returns the luminance a reader sees behind the widget. An unknown canvas
 * gives an unknown ground.
 */
export function groundOf(
  layers: Array<string>,
  canvas: number | undefined,
): number | undefined {
  const stack: Array<Paint> = [];
  for (const layer of layers) {
    const paint = parsePaint(layer);
    if (!paint || paint.alpha <= 0) continue;
    stack.push(paint);
    if (paint.alpha >= 1) break;
  }
  let y = stack.at(-1)?.alpha === 1 ? stack.pop()!.y : canvas;
  if (y === undefined) return undefined;
  for (const { y: top, alpha } of stack.reverse()) {
    y = top * alpha + y * (1 - alpha);
  }
  return y;
}

// Grounds darker than an sRGB gray of 0.4 are dark pages; with no ground to
// read, text lighter than a gray of 0.5 means one.
const darkGround = linear(0.4);
const lightText = linear(0.5);

/**
 * `isDarkHost` decides the host's scheme from its ground and its text: dark
 * when the ground is darker than an sRGB gray of 0.4, or when the text is
 * lighter than the ground. Text alone misread dim themes: minima's dark
 * skin sets rgb(149, 149, 149) on #181818. An unknown ground (an image, or
 * the canvas of a page with no dark scheme) leaves the text to decide.
 */
export function isDarkHost(
  text: Paint | undefined,
  ground: number | undefined,
): boolean {
  if (ground === undefined) return !!text && text.y > lightText;
  return ground < darkGround || (!!text && text.y > ground);
}

// The board's two inks. A board fill closer to flap white takes board-ink
// figures, so a host's light brand color keeps its labels readable.
const boardInk = parsePaint('rgb(22, 24, 27)')!.y;
const flapWhite = parsePaint('rgb(241, 240, 234)')!.y;

/**
 * `isLightBoard` reports whether a board fill reads better with board-ink
 * figures than with flap white.
 */
export function isLightBoard(fill: Paint | undefined): boolean {
  return !!fill && contrast(fill.y, boardInk) > contrast(fill.y, flapWhite);
}

/**
 * `canvasLuminance` is the luminance of the page canvas, which shows
 * through when no element under the widget paints a background: black when
 * the page opts into a dark color scheme and the reader's preference picks
 * it, and unknown otherwise, since light text on a white canvas means
 * something else paints the page.
 */
function canvasLuminance(): number | undefined {
  const declared = getComputedStyle(document.documentElement).colorScheme;
  const scheme =
    declared && declared !== 'normal'
      ? declared
      : (document
          .querySelector('meta[name="color-scheme"]')
          ?.getAttribute('content') ?? '');
  if (!/\bdark\b/.test(scheme)) return undefined;
  const both = /\blight\b/.test(scheme);
  const prefersDark = !!window.matchMedia?.('(prefers-color-scheme: dark)')
    .matches;
  return !both || prefersDark ? 0 : undefined;
}

// Attributes static-site themes toggle on <html> or <body> for dark mode.
const hostThemeAttributes = [
  'class',
  'style',
  'data-theme',
  'data-mode',
  'data-color-scheme',
  'data-bs-theme',
];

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
 * `failureReason` turns a connect error into a recovery hint.
 */
function failureReason(err: unknown): string {
  const text = String((err as { message?: string })?.message ?? err);
  if (/unauthenticated|permission|api.?key|forbidden|401|403/i.test(text)) {
    return 'The API key was refused. Check api-key and the project’s allowed origins.';
  }
  return 'Check your connection and try again.';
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
async function release(session: Session): Promise<void> {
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
    return ['theme', 'api-key', 'rpc-addr', 'document-key'];
  }

  private shadow: ShadowRoot;
  private w: HTMLElement;
  private form: HTMLFormElement;
  private nameInput: HTMLInputElement;
  private bodyInput: HTMLTextAreaElement;
  private note: HTMLParagraphElement;
  private again: HTMLButtonElement;
  private left: HTMLSpanElement;
  private error: HTMLParagraphElement;
  private notice: HTMLParagraphElement;
  private list: HTMLOListElement;
  private older: HTMLButtonElement;
  private live: HTMLDivElement;
  private statusLive: HTMLDivElement;
  private status: HTMLSpanElement;
  private board: HTMLDivElement;
  private internals?: ElementInternals;
  private arrival?: {
    li: HTMLLIElement;
    at: number;
    timer: ReturnType<typeof setTimeout>;
  };
  // Resolves the board's fill to a computed color.
  private probe: HTMLElement;
  // Whether this thread has filled the board; it then stays open.
  private boardOpen = false;

  private session?: Session;
  private observer?: IntersectionObserver;
  private media?: MediaQueryList;
  private phase: Phase = 'idle';
  private connectRun = 0;
  private loaded = false;
  private failure = '';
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
  private refocus = false;
  private rxSeq = 0;
  private errorUntilLoad = false;
  private resume = false;
  private hostTheme?: MutationObserver;
  private schemeQueued = false;

  constructor() {
    super();
    this.shadow = this.attachShadow({ mode: 'open' });
    this.internals = this.attachInternals?.();
    const style = document.createElement('style');
    style.textContent = styles;
    this.shadow.append(style, fromTemplate(shell, 'shell'));
    const $ = <T extends Element>(selector: string) =>
      this.shadow.querySelector(selector) as T;
    this.w = $('.w');
    this.form = $('form');
    this.nameInput = $('#name');
    this.bodyInput = $('#body');
    this.note = $('.note');
    this.again = $('.again');
    this.left = $('.left');
    this.error = $('.error');
    this.notice = $('.notice');
    this.list = $('.rows');
    this.older = $('.older');
    this.live = $('[data-live]');
    this.statusLive = $('[data-status]');
    this.status = $('.status');
    this.board = $('.board');
    this.probe = $('.probe');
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
    this.again.addEventListener('click', this.retry);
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
   * `connectedCallback` renders the shell and waits for the widget to near
   * the viewport before connecting.
   */
  connectedCallback(): void {
    this.applyScheme();
    this.markHeading();
    this.media = window.matchMedia?.('(prefers-color-scheme: dark)');
    this.media?.addEventListener?.('change', this.onScheme);
    this.hostTheme ??= new MutationObserver(this.onHostTheme);
    // The element itself too: a host may set --yorkie-board-bg on it later.
    for (const node of [document.documentElement, document.body, this]) {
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
    window.addEventListener('storage', this.onStorage);
    // A move within the page keeps a name typed but not yet posted.
    if (!this.nameInput.value) {
      this.nameInput.value = identities.load()?.name ?? '';
    }
    this.updateNote();
    if (!this.session && this.phase !== 'config') this.observe();
    // Fetch the SDK chunk while the page is idle, so connecting on scroll
    // does not wait for a second round trip. Nothing connects yet.
    whenIdle(() => {
      if (this.isConnected && this.phase !== 'config') {
        loadSdk().catch(() => undefined);
      }
    });
  }

  /**
   * `disconnectedCallback` releases the connection once the element has
   * left the document (a move within the page keeps it).
   */
  disconnectedCallback(): void {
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
    window.removeEventListener('storage', this.onStorage);
    // A move within the page reconnects the element before this runs, and
    // connectedCallback has already observed again.
    queueMicrotask(() => {
      if (!this.isConnected) this.close(false);
    });
  }

  /**
   * `attributeChangedCallback` follows `theme` changes. A change to
   * `api-key`, `rpc-addr` or `document-key` leaves the setup message, or
   * drops the current thread and connects again: a framework that reuses
   * the element on another route must not post to the old page's thread.
   */
  attributeChangedCallback(name: string, old: unknown, value: unknown): void {
    if (name === 'theme') {
      this.applyScheme();
      return;
    }
    if (old === value) return;
    // Another thread: the board earns its full form again.
    this.boardOpen = false;
    this.updateBoard();
    if (this.phase === 'config') {
      this.form.hidden = false;
      this.list.hidden = false;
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
    if (this.isConnected) this.observe();
  }

  private onScheme = () => this.applyScheme();

  /**
   * `markHeading` drops the widget's top margin under an author's own
   * heading, which already sets the thread apart from the article.
   */
  private markHeading(): void {
    const prev = this.previousElementSibling;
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
      event.target.contains(this)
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
    if (!event.persisted || !this.isConnected || this.session) return;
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

  // Another tab created or renamed the identity: converge on it.
  private onStorage = (event: StorageEvent) => {
    if (event.key !== identityStorageKey && event.key !== null) return;
    identities.forget();
    if (this.shadow.activeElement !== this.nameInput) {
      this.nameInput.value = identities.load()?.name ?? '';
    }
    this.updateNote();
    if (this.loaded) this.scheduleRender();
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

  private observe(): void {
    if (this.observer) return;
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
    this.observer.observe(this);
  }

  private attr(name: string): string | undefined {
    return this.getAttribute(name)?.trim() || undefined;
  }

  private async connect(recovered = false): Promise<void> {
    if (this.session || this.phase === 'connecting') return;
    const apiKey = this.attr('api-key');
    const rpcAddr = this.attr('rpc-addr');
    if (!apiKey && !rpcAddr) {
      this.showConfig([
        ['strong', 'Comments need an API key. '],
        ['', 'Set '],
        ['code', 'api-key'],
        ['', ' on '],
        ['code', '<yorkie-comments>'],
        ['', ' to your project’s public key from the '],
        ['a', 'Yorkie Dashboard'],
        ['', '.'],
      ]);
      return;
    }
    const documentKey =
      this.attr('document-key') ?? deriveDocumentKey(window.location);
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
      console.warn('[yorkie-comments]', err);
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
      console.warn('[yorkie-comments]', err);
      this.failure = failureReason(err);
      this.setPhase('error');
      return;
    }
    const session: Session = {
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

      const doc = new sdk.Document<CommentsRoot>(documentKey);
      session.doc = doc;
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
        doc.subscribe('connection', (event) => {
          session.streamDown =
            event.value !== sdk.StreamConnectionStatus.Connected;
          if (!this.loaded) return;
          this.setPhase(session.streamDown ? 'offline' : 'live');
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
      await session.client.attach(doc);
      if (session.closed) return;
      this.loaded = true;
      if (this.errorUntilLoad) this.showError('');
      this.setPhase(
        navigator.onLine === false || session.streamDown ? 'offline' : 'live',
      );
      this.render(true);

      const channel = new sdk.Channel(channelKeyFor(documentKey));
      session.channel = channel;
      session.unsubs.push(
        // This reader is always one of them, even when a background tab's
        // session briefly lapses and the server reports 0.
        channel.subscribe('presence', (event) =>
          this.setCount('readers', Math.max(1, event.count)),
        ),
      );
      await session.client.attach(channel);
      if (session.closed) return;
      this.setCount('readers', Math.max(1, channel.getSessionCount()));
    } catch (err) {
      if (session.closed) return;
      console.warn('[yorkie-comments]', err);
      if (this.loaded) return; // The thread works; only the count is missing.
      this.failure = failureReason(err);
      this.setPhase('error');
    } finally {
      session.connecting = false;
      if (session.closed) void release(session);
    }
  }

  private close(keepalive: boolean): void {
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
    this.setPhase('idle');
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
    const active = this.shadow.activeElement;
    const focused = this.list.contains(active) || active === this.older;
    this.close(false);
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
  private onRejected(session: Session): void {
    if (this.session !== session) return;
    const unsaved = this.closeKeepingUnsaved();
    this.showError(
      unsaved === 0
        ? 'The server refused the last change, so it wasn’t saved. The thread may be full.'
        : this.bodyInput.value.length > bodyMax
          ? 'The server refused your comments, so they weren’t saved. They’re back in the box but over the length limit; shorten them before posting. The thread may be full.'
          : 'The server refused your comment, so it wasn’t saved. Your text is back in the box; the thread may be full.',
    );
    void this.connect();
  }

  /**
   * `onEpochMismatch` handles a thread the server compacted under this
   * session. The SDK stops syncing after that, so comments still sending
   * would wait for good: they go back into the composer, and the widget
   * attaches fresh once on its own. A fresh session that hits it again
   * before syncing anything waits for "Try again" instead of looping.
   */
  private onEpochMismatch(session: Session): void {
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
      this.failure = 'The thread changed on the server.';
      this.setPhase('error');
      return;
    }
    this.say('The thread changed on the server. Reconnecting.');
    void this.connect(true);
  }

  private retry = () => {
    this.refocus = true;
    this.close(false);
    void this.connect();
  };

  private applyScheme(): void {
    const theme = this.getAttribute('theme');
    const dark =
      theme === 'dark' ||
      (theme !== 'light' &&
        isDarkHost(parsePaint(getComputedStyle(this).color), this.ground()));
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
    let node: Element | undefined = this;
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

  private setPhase(phase: Phase): void {
    const was = this.phase;
    this.phase = phase;
    this.w.dataset.phase = phase;
    this.status.textContent = statusText[phase];
    this.again.hidden = phase !== 'error';
    if (was === 'live' && phase === 'offline') {
      this.say(
        'Connection lost. Comments you post will send when you are back online.',
      );
    } else if (was === 'offline' && phase === 'live') {
      this.say('Back online.');
    }
    this.renderNotice();
    if (was !== phase && this.loaded) this.scheduleRender();
  }

  private showConfig(parts: Array<[string, string]>): void {
    this.setPhase('config');
    this.form.hidden = true;
    this.list.hidden = true;
    this.notice.replaceChildren(
      ...parts.map(([tag, text]) => {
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
    this.notice.hidden = false;
  }

  private renderNotice(): void {
    if (this.phase === 'config') return;
    let text = '';
    let retry = false;
    if (this.phase === 'error') {
      text = `Couldn’t load comments. ${this.failure}`;
      retry = true;
    } else if (!this.loaded) {
      text = this.phase === 'connecting' ? 'Loading comments…' : '';
    } else if (this.phase === 'offline') {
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
    if (this.notice.firstChild?.textContent !== text || retry) {
      this.notice.replaceChildren(document.createTextNode(text));
      if (retry) {
        const button = el('button', 'retry', 'Try again');
        button.type = 'button';
        button.addEventListener('click', this.retry);
        this.notice.append(button);
      }
    }
    this.notice.hidden = false;
    this.restoreFocus();
  }

  /**
   * `restoreFocus` keeps focus somewhere sensible after "Try again": on the
   * notice while loading, on the new "Try again" if it fails again, and on
   * the comment field once the thread loads.
   */
  private restoreFocus(): void {
    if (!this.refocus) return;
    const retry = this.notice.querySelector<HTMLButtonElement>('.retry');
    if (!this.notice.hidden && retry) {
      retry.focus();
      this.refocus = false;
    } else if (!this.notice.hidden) {
      this.notice.focus();
    } else if (this.loaded) {
      this.bodyInput.focus();
      this.refocus = false;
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
    if (!doc || !this.loaded) return;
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
      if (row.li.contains(this.shadow.activeElement)) {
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
    add.append(fromTemplate(addIcon, 'icon'));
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
      this.phase === 'offline'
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
      const focused = this.shadow.activeElement === row.add;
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
    const flaps = this.shadow.querySelector(`[data-count="${kind}"]`)!;
    const value = this.counts[kind];
    const faces = value < 0 ? ['–', '–'] : digits(value);
    while (flaps.children.length > faces.length)
      flaps.lastElementChild!.remove();
    while (flaps.children.length < faces.length) {
      const flap = el('span', 'flap');
      flap.append(el('span'));
      flaps.prepend(flap);
    }
    faces.forEach((face, i) => {
      const flap = flaps.children[i] as HTMLElement;
      const digit = flap.firstElementChild as HTMLElement;
      if (digit.textContent === face) return;
      const animate = digit.textContent !== '' && digit.textContent !== '–';
      digit.textContent = face;
      if (!animate) return;
      flap.classList.remove('flip');
      void flap.offsetWidth; // Restart the flip when digits change quickly.
      flap.classList.add('flip');
    });
    const sr = this.shadow.querySelector(`[data-sr="${kind}"]`)!;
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
    if (this.w.dataset.strip === strip) return;
    const board = this.board;
    const from = board.offsetHeight;
    this.w.dataset.strip = strip;
    // One authored motion: the hairline opens into the board.
    if (
      strip !== 'full' ||
      !this.isConnected ||
      typeof board.animate !== 'function' ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }
    board.animate(
      [
        {
          height: `${from}px`,
          clipPath: 'inset(calc(50% - 0.5px) 0 round 4px)',
        },
        { height: `${board.offsetHeight}px`, clipPath: 'inset(0 round 4px)' },
      ],
      { duration: 460, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
    );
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
    if (!doc || !this.loaded) {
      if (this.phase === 'error') {
        // Reconnect without retry's focus move: the visitor is typing.
        this.close(false);
        void this.connect();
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
      console.warn('[yorkie-comments]', err);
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
  private checkStall(session: Session | undefined, id: string): void {
    if (this.session !== session || !this.pending.has(id)) return;
    this.stalled.add(id);
    if (!this.stallAnnounced && this.phase !== 'offline') {
      this.stallAnnounced = true;
      this.say('Still sending. Check your connection.');
    }
    this.scheduleRender();
  }

  private react(commentId: string, emoji: ReactionEmoji): void {
    const doc = this.session?.doc;
    if (!doc || !this.loaded) return;
    const me = identities.ensure();
    const row = this.rows.get(commentId);
    const chip = row?.chips.get(emoji)?.button;
    const state = row?.reactions.find((r) => r.emoji === emoji);
    // Un-reacting the last reaction hides the chip; move focus to the row's
    // add button first so it never falls to the page.
    if (row && state?.mine && state.count <= 1) {
      if (this.shadow.activeElement === chip) row.add.focus();
    }
    try {
      doc.update(
        (root) => toggleReaction(root, commentId, emoji, me.id),
        'toggle a reaction',
      );
    } catch (err) {
      console.warn('[yorkie-comments]', err);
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
      this.say('Press again to delete.');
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
      console.warn('[yorkie-comments]', err);
      this.showError('Couldn’t delete the comment. Try again.');
      return;
    }
    this.say('Comment deleted.');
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
      this.say(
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
   * `say` announces a status message. Arrivals use their own region so the
   * two never overwrite each other.
   */
  private say(text: string): void {
    // Re-announce a repeated message by making it differ by a trailing space.
    const same = this.statusLive.textContent === text;
    this.statusLive.textContent = same ? text + '\u00a0' : text;
  }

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
