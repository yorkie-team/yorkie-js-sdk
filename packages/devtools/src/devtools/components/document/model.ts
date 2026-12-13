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

/**
 * Pure helpers of the Document pane: path relations, the collapse rule,
 * bounded value previews, the Detail version key and search. They take the
 * `Devtools.JSONElement` shape `doc.toJSForTest()` returns and render nothing,
 * so they test without a DOM.
 */

import type { Devtools } from '@yorkie-js/sdk';

export const RootPath = '$';

/** Containers with more children than this start collapsed. */
export const LargeContainerThreshold = 50;

/** Characters a row preview keeps before it is cut. */
export const PreviewMaxChars = 200;

/** Lines the JSON Detail renders before "Show all". */
export const DetailMaxLines = 1000;

/** Tree graph nodes Detail renders before "Show all". */
export const GraphMaxNodes = 1000;

export type JSONElement = Devtools.JSONElement;

export const isContainer = (el: { type: string } | undefined) =>
  !!el && (el.type === 'YORKIE_OBJECT' || el.type === 'YORKIE_ARRAY');

/**
 * `childPath` joins a parent path and a member key the way `touchedPaths`
 * in timeline.ts writes them: `$.todos.0`.
 */
export const childPath = (parent: string, key: string) => `${parent}.${key}`;

export type ChangeRelation = 'changed' | 'removed' | 'contains' | undefined;

/**
 * `changeRelation` says how a row at `path` relates to what a change did.
 *
 * - `changed`: the path is a touched path or lies under one. A set that
 *   replaces `$.settings` rewrites everything below it, so its members count.
 * - `removed`: the path is a container the change removed members from. The
 *   members it still holds are untouched, so they are not marked.
 * - `contains`: the path is a strict ancestor of a touched or container
 *   path; the change is somewhere inside this container.
 * - `undefined`: none of these.
 *
 * Paths compare by whole segments, so `$.a` is not an ancestor of `$.ab`.
 */
export function changeRelation(
  path: string,
  touched: ReadonlyArray<string>,
  containers: ReadonlyArray<string> = [],
): ChangeRelation {
  let relation: ChangeRelation;
  for (const t of touched) {
    if (path === t || path.startsWith(t + '.')) return 'changed';
    if (t.startsWith(path + '.')) relation = 'contains';
  }
  for (const c of containers) {
    if (path === c) return 'removed';
    if (c.startsWith(path + '.')) relation = 'contains';
  }
  return relation;
}

/** `childCount` returns the number of members of a container, else 0. */
export function childCount(el: JSONElement): number {
  if (!isContainer(el) || !el.value) return 0;
  return Object.keys(el.value as object).length;
}

/** `childCountLabel` renders the member count as `{300}` or `[1200]`. */
export function childCountLabel(el: JSONElement): string {
  const n = childCount(el);
  return el.type === 'YORKIE_ARRAY' ? `[${n}]` : `{${n}}`;
}

/**
 * `shouldStartCollapsed` is the collapse rule: a container other than the
 * root with more than `LargeContainerThreshold` members starts closed.
 */
export function shouldStartCollapsed(el: JSONElement, path: string): boolean {
  return (
    path !== RootPath &&
    isContainer(el) &&
    childCount(el) > LargeContainerThreshold
  );
}

/**
 * `forEachElement` walks the document in tree order with the path each row
 * gets, root first.
 */
export function forEachElement(
  root: JSONElement | undefined,
  visit: (el: JSONElement, path: string) => void,
) {
  if (!root) return;
  const walk = (el: JSONElement, path: string) => {
    visit(el, path);
    if (!isContainer(el)) return;
    for (const child of Object.values(
      el.value as Record<string, JSONElement>,
    )) {
      walk(child, childPath(path, child.key));
    }
  };
  walk(root, RootPath);
}

/**
 * `collapsedState` returns the ids (paths) the collapse rule closes, as the
 * `initialOpenState` react-arborist takes.
 */
export function collapsedState(
  root: JSONElement | undefined,
): Record<string, boolean> {
  const state: Record<string, boolean> = {};
  forEachElement(root, (el, path) => {
    if (shouldStartCollapsed(el, path)) state[path] = false;
  });
  return state;
}

/**
 * `boundedStringify` renders a value as JSON but stops once the output passes
 * `max` characters, so a preview of a 200 KB value costs about `max`, not
 * 200 KB. A `bigint` reads `"12n"` as in `stringifyValue`.
 */
export function boundedStringify(
  value: unknown,
  max: number,
): { text: string; truncated: boolean } {
  let out = '';
  let truncated = false;
  const room = () => max - out.length;
  const push = (s: string) => {
    if (s.length > room()) {
      out += s.slice(0, Math.max(0, room()));
      truncated = true;
    } else {
      out += s;
    }
  };
  const write = (v: unknown) => {
    if (truncated) return;
    if (typeof v === 'bigint') {
      push(JSON.stringify(`${v}n`));
    } else if (typeof v === 'string') {
      // NOTE(hackerwins): Cut before quoting so a long string is never copied
      // whole; the +1 keeps enough to know it was cut.
      const cut = v.length > room() ? v.slice(0, room() + 1) : v;
      push(JSON.stringify(cut));
      if (cut !== v) truncated = true;
    } else if (Array.isArray(v)) {
      push('[');
      v.forEach((item, i) => {
        if (truncated) return;
        if (i > 0) push(',');
        write(item === undefined ? null : item);
      });
      push(']');
    } else if (v !== null && typeof v === 'object') {
      push('{');
      let first = true;
      for (const [k, item] of Object.entries(v)) {
        if (truncated) return;
        if (item === undefined || typeof item === 'function') continue;
        if (!first) push(',');
        first = false;
        push(`${JSON.stringify(k)}:`);
        write(item);
      }
      push('}');
    } else if (v === undefined) {
      push('undefined');
    } else {
      push(JSON.stringify(v) ?? String(v));
    }
  };
  write(value);
  return { text: out, truncated };
}

/**
 * `textContent` joins the chunks of a Text value (`[{val, attrs}]`) up to
 * `max` characters, or returns undefined when the value is not chunks.
 */
function textContent(value: unknown, max: number): string | undefined {
  if (!Array.isArray(value)) return undefined;
  let s = '';
  for (const chunk of value) {
    if (!chunk || typeof chunk.val !== 'string') return undefined;
    s += chunk.val;
    if (s.length > max) break;
  }
  return s;
}

/**
 * `previewValue` is the row text of a leaf: at most about `max` characters,
 * with `…` when cut. A Text reads as its content, not its chunk array.
 */
export function previewValue(
  el: Pick<JSONElement, 'type' | 'value'>,
  max = PreviewMaxChars,
): string {
  if (el.type === 'YORKIE_TEXT') {
    const text = textContent(el.value, max);
    if (text !== undefined) {
      const { text: s, truncated } = boundedStringify(text, max);
      return truncated ? `${s}…` : s;
    }
  }
  const { text, truncated } = boundedStringify(el.value, max);
  return truncated ? `${text}…` : text;
}

/**
 * `toPlainJSON` turns a JSONElement into the plain value the application
 * sees, dropping the `type`/`key`/`createdAt` wrappers of containers.
 */
export function toPlainJSON(el: Pick<JSONElement, 'type' | 'value'>): unknown {
  if (el.type === 'YORKIE_OBJECT') {
    const out: Record<string, unknown> = {};
    for (const [k, child] of Object.entries(
      el.value as Record<string, JSONElement>,
    )) {
      out[k] = toPlainJSON(child);
    }
    return out;
  }
  if (el.type === 'YORKIE_ARRAY') {
    return Object.values(el.value as Record<string, JSONElement>).map(
      toPlainJSON,
    );
  }
  return el.value;
}

/** FNV-1a over UTF-16 code units, as 8 hex digits. */
function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * `versionKey` identifies the content of a selected value: its serialized
 * length and a hash of the whole serialization.
 *
 * NOTE(hackerwins): A hash of the 200-character preview would miss an edit at
 * the end of a long Text and leave Detail stale, and elements carry no
 * updated-at timeticket. Serializing and hashing 200 KB takes about a
 * millisecond, far less than re-rendering Detail, which is what it saves.
 */
export function versionKey(serialized: string | undefined): string {
  if (serialized === undefined) return 'undefined';
  return `${serialized.length}:${fnv1a(serialized)}`;
}

/**
 * `limitLines` keeps the first `max` lines of a text, so the highlighter
 * never tokenizes lines it will not show.
 */
export function limitLines(
  text: string,
  max: number,
): { text: string; total: number; shown: number } {
  let total = 1;
  let cutAt = -1;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
    if (total === max) cutAt = i;
    total++;
  }
  if (cutAt === -1) return { text, total, shown: total };
  return { text: text.slice(0, cutAt), total, shown: max };
}

/**
 * `matchesQuery` tests a row's key and value preview, case-insensitively.
 * It uses the same rule as `highlightRanges`, so every row it keeps has a
 * highlight and every highlight sits on a row it keeps.
 */
export function matchesQuery(
  key: string | undefined,
  preview: string | undefined,
  query: string,
): boolean {
  const re = queryPattern(query);
  if (!re) return false;
  return re.test(key ?? '') || re.test(preview ?? '');
}

/** `rowPreview` is the text search reads for a row: empty for containers. */
export const rowPreview = (el: JSONElement) =>
  isContainer(el) ? '' : previewValue(el);

export type MatchedElement = JSONElement & { id: string; path: string };

/**
 * `collectMatches` returns the rows matching `query` in tree order, root
 * excluded. Search reads the preview, so it sees only the first
 * `PreviewMaxChars` characters of a long value.
 */
export function collectMatches(
  root: JSONElement | undefined,
  query: string,
): Array<MatchedElement> {
  const out: Array<MatchedElement> = [];
  if (!query.trim()) return out;
  forEachElement(root, (el, path) => {
    if (path === RootPath) return;
    if (matchesQuery(el.key, rowPreview(el), query)) {
      out.push({ ...el, id: path, path });
    }
  });
  return out;
}

/**
 * `findElement` returns the element at `path` (`$.todos.0`) in a document
 * snapshot, or undefined when the path does not resolve.
 *
 * NOTE(hackerwins): `doc.getValueByPath` stops at the first falsy value, so
 * it cannot tell `0`, `false`, `''` or `null` from a missing member. The
 * snapshot keeps every member wrapped, so a falsy leaf still resolves.
 */
export function findElement(
  root: JSONElement | undefined,
  path: string,
): JSONElement | undefined {
  const [head, ...keys] = path.split('.');
  if (!root || head !== RootPath) return undefined;
  let el: JSONElement = root;
  for (const key of keys) {
    if (!isContainer(el) || !el.value) return undefined;
    const members = el.value as Record<string, JSONElement>;
    const direct = members[key];
    const next =
      direct && direct.key === key
        ? direct
        : Object.values(members).find((m) => m.key === key);
    if (!next) return undefined;
    el = next;
  }
  return el;
}

const RegExpSyntax = /[\\^$.*+?()[\]{}|/]/g;

/**
 * `queryPattern` compiles a search query into the one rule filter, count and
 * highlight share: literal text, Unicode case-insensitive. Undefined for a
 * blank query.
 */
function queryPattern(query: string, flags = 'iu'): RegExp | undefined {
  const q = query.trim();
  if (!q) return undefined;
  return new RegExp(q.replace(RegExpSyntax, '\\$&'), flags);
}

/**
 * `highlightRanges` returns the `[start, end)` ranges of `text` that match
 * `query`, case-insensitively and without overlap.
 *
 * NOTE(hackerwins): Ranges index the original text. Searching a lowercased
 * copy misaligns them when lowercasing changes a character's length, e.g.
 * `İ` (U+0130) lowercases to two code units.
 */
export function highlightRanges(
  text: string,
  query: string,
): Array<[number, number]> {
  const re = queryPattern(query, 'giu');
  if (!re || !text) return [];
  const out: Array<[number, number]> = [];
  for (const m of text.matchAll(re)) {
    out.push([m.index!, m.index! + m[0].length]);
  }
  return out;
}

/**
 * `ElementIdentity` is what a selection keeps to find its element again after
 * the document changes: the element's `createdAt` timeticket and, for a member
 * of an object, the parent's `createdAt` and the member key. `type` and
 * `ancestors` (the containers on its path, root first) let `locateElement`
 * follow the path when a container above the element was replaced.
 */
export type ElementIdentity = {
  createdAt: string;
  parentCreatedAt?: string;
  key?: string;
  type?: JSONElement['type'];
  ancestors?: Array<{ createdAt: string; type: JSONElement['type'] }>;
};

/** `parentPath` drops the last segment of a path; `$` has no parent. */
export const parentPath = (path: string): string | undefined => {
  const at = path.lastIndexOf('.');
  return at === -1 ? undefined : path.slice(0, at);
};

/**
 * `identityAt` returns the identity of the element at `path` in `root`, or
 * undefined when the path does not resolve.
 */
export function identityAt(
  root: JSONElement | undefined,
  path: string,
): ElementIdentity | undefined {
  const element = findElement(root, path);
  if (!element) return undefined;
  const segments = path.split('.');
  const ancestors: NonNullable<ElementIdentity['ancestors']> = [];
  for (let i = 1; i < segments.length; i++) {
    const container = findElement(root, segments.slice(0, i).join('.'));
    if (!container) return { createdAt: element.createdAt };
    ancestors.push({ createdAt: container.createdAt, type: container.type });
  }
  const parentEl = ancestors[ancestors.length - 1];
  if (!parentEl || parentEl.type !== 'YORKIE_OBJECT') {
    return { createdAt: element.createdAt, type: element.type, ancestors };
  }
  return {
    createdAt: element.createdAt,
    parentCreatedAt: parentEl.createdAt,
    key: element.key,
    type: element.type,
    ancestors,
  };
}

/**
 * `followReplacedPath` returns the element at `path` when the containers
 * above the selected element were replaced by object sets alone, as in
 * `root.settings = {...}` with `$.settings.theme` selected.
 *
 * NOTE(hackerwins): Below the deepest container that is still the same
 * element, every segment has to be an object key, before and now. A key
 * names the same place in the new object; an array index would name a
 * sibling of the removed item, which must read as removed.
 */
function followReplacedPath(
  root: JSONElement,
  identity: ElementIdentity,
  path: string,
): JSONElement | undefined {
  const { ancestors, type } = identity;
  const segments = path.split('.');
  if (!ancestors || type === undefined) return undefined;
  if (ancestors.length !== segments.length - 1) return undefined;
  let anchor = -1;
  const current: Array<JSONElement | undefined> = [];
  for (let i = 0; i < ancestors.length; i++) {
    current.push(findElement(root, segments.slice(0, i + 1).join('.')));
    if (current[i]?.createdAt === ancestors[i].createdAt) anchor = i;
  }
  if (anchor === -1) return undefined;
  for (let i = anchor; i < ancestors.length; i++) {
    if (
      ancestors[i].type !== 'YORKIE_OBJECT' ||
      current[i]?.type !== 'YORKIE_OBJECT'
    ) {
      return undefined;
    }
  }
  const element = findElement(root, path);
  return element && element.type === type ? element : undefined;
}

/**
 * `locateElement` finds where the element of `identity` is in `root` now,
 * starting from the `path` it had. It returns the element and its current
 * path, or undefined when the element is gone.
 *
 * NOTE(hackerwins): A path names a position, not an element: once `todos[0]`
 * is removed, `$.todos.3` is the former `todos[4]`. Selection follows the
 * `createdAt` timeticket instead, which the snapshot carries and no edit
 * changes. Setting an object member replaces its element, so a member whose
 * element is gone but whose parent still holds the key follows the key: the
 * new value of `$.title` is still `$.title`. An array item has no such key;
 * its replacement is another element, so it reads as removed. When the
 * parent itself was replaced, see `followReplacedPath`.
 */
export function locateElement(
  root: JSONElement | undefined,
  identity: ElementIdentity,
  path: string,
): { element: JSONElement; path: string } | undefined {
  if (!root) return undefined;
  const atPath = findElement(root, path);
  if (atPath && atPath.createdAt === identity.createdAt) {
    return { element: atPath, path };
  }
  let found: { element: JSONElement; path: string } | undefined;
  let parent: { element: JSONElement; path: string } | undefined;
  forEachElement(root, (el, p) => {
    if (!found && el.createdAt === identity.createdAt) {
      found = { element: el, path: p };
    }
    if (
      !parent &&
      identity.parentCreatedAt !== undefined &&
      el.createdAt === identity.parentCreatedAt
    ) {
      parent = { element: el, path: p };
    }
  });
  if (found) return found;
  if (
    parent &&
    identity.key !== undefined &&
    parent.element.type === 'YORKIE_OBJECT'
  ) {
    const p = childPath(parent.path, identity.key);
    const member = findElement(root, p);
    if (member) return { element: member, path: p };
  }
  const followed = followReplacedPath(root, identity, path);
  return followed ? { element: followed, path } : undefined;
}
