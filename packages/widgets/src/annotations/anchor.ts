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
import { type Anchor, fromUnit, maxSelector, toUnit } from './model';

/**
 * Anchoring pins a note to the element it was drawn on, so it follows that
 * element when the page reflows or is redeployed, instead of staying at the
 * same fractions of `area`.
 *
 * - On post, `findAnchor` finds the element under the note's spot and
 *   `selectorFor` names it: by the nearest ancestor's `id`, or by a path of
 *   `:nth-of-type` steps from `area`. The spot is stored as fractions of
 *   that element's box.
 * - On render, `resolveAnchor` looks the selector up again. Selectors come
 *   from anyone with the API key, so only the shape `selectorFor` writes is
 *   ever run (`isSafeSelector`).
 */

// The most steps a built selector has below its root, so at most this many
// `>` combinators; a deeper element anchors to its nearest ancestor that
// fits.
export const maxDepth = 8;

// Elements whose box holds still when text reflows, though their computed
// display is `inline`; any other inline box wraps and has no stable shape.
const replaced = new Set([
  'img',
  'svg',
  'video',
  'canvas',
  'iframe',
  'object',
  'embed',
  'audio',
]);

// A spot this far (px) outside a box still counts as inside it, for
// sub-pixel layouts.
const slop = 1;

// What `selectorFor` writes: a root, an `#id` or `:scope` (the area), then
// steps joined by ` > `. An id is a CSS identifier as `CSS.escape` writes
// it: a hex escape always ends in a space, so no part of an id can be read
// two ways and a failing match stays linear. Nothing else is run, so a
// hostile selector can neither throw nor take long: no `:has(`, no
// descendant combinators, no attribute or pseudo-class but `:nth-of-type`.
const ident = String.raw`(?:[\w-]|\P{ASCII}|\\(?:[0-9a-fA-F]{1,6} |[^\n\r\f0-9a-fA-F]))+`;
const step = String.raw`[a-zA-Z][\w-]*(?::nth-of-type\(\d{1,4}\))?`;
const shape = new RegExp(
  String.raw`^(?::scope|#${ident})(?: > ${step})*$`,
  'u',
);

/**
 * `isSafeSelector` reports whether `sel` has the shape `selectorFor`
 * writes, is at most `maxSelector` characters, and has at most `maxDepth`
 * combinators. Anything else is not looked up.
 */
export function isSafeSelector(sel: unknown): sel is string {
  if (typeof sel !== 'string' || sel === '' || sel.length > maxSelector) {
    return false;
  }
  if (sel.split(' > ').length - 1 > maxDepth) return false;
  return shape.test(sel);
}

/**
 * `idSelector` is `#id` for `node` when its `id` finds it alone inside
 * `area`, else undefined: a duplicate id would name another element.
 */
function idSelector(area: Element, node: Element): string | undefined {
  const id = node.id;
  if (!id) return undefined;
  // Without `CSS.escape`, only ids that need no escaping are used.
  const escaped =
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(id)
      : /^[a-zA-Z][\w-]*$/.test(id)
        ? id
        : undefined;
  if (!escaped) return undefined;
  const sel = `#${escaped}`;
  try {
    return area.querySelector(sel) === node ? sel : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `stepOf` names `node` among its siblings: `div:nth-of-type(2)`.
 */
function stepOf(node: Element): string | undefined {
  const tag = node.localName;
  if (!/^[a-zA-Z][\w-]*$/.test(tag)) return undefined;
  let index = 1;
  for (let s = node.previousElementSibling; s; s = s.previousElementSibling) {
    if (s.localName === tag) index++;
  }
  return `${tag}:nth-of-type(${index})`;
}

/**
 * `selectorFor` builds a selector that finds `target` from `area`: `#id`
 * of its nearest ancestor with an unambiguous id (or its own), then a path
 * of `:nth-of-type` steps down to it, else the path from `:scope`, the
 * area. It is undefined when the path is deeper than `maxDepth`, longer
 * than `maxSelector`, or does not find `target` again.
 */
export function selectorFor(
  area: Element,
  target: Element,
): string | undefined {
  const steps: Array<string> = [];
  let root: string | undefined;
  let node: Element | undefined = target;
  while (node && node !== area) {
    root = idSelector(area, node);
    if (root) break;
    const step = stepOf(node);
    if (!step || steps.length >= maxDepth) return undefined;
    steps.unshift(step);
    node = node.parentElement ?? undefined;
  }
  if (!root && node !== area) return undefined;
  const sel = [root ?? ':scope', ...steps].join(' > ');
  if (!isSafeSelector(sel)) return undefined;
  try {
    return area.querySelector(sel) === target ? sel : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `hasStableBox` reports whether `el`'s box keeps its shape when the page
 * reflows: anything but a plain inline element, whose box is every line it
 * wraps over.
 */
function hasStableBox(el: Element): boolean {
  if (replaced.has(el.localName)) return true;
  if (typeof SVGElement === 'function' && el instanceof SVGElement) return true;
  return getComputedStyle(el).display !== 'inline';
}

// How much of an element's opening text its fingerprint reads.
const fingerprintText = 80;

/**
 * `fingerprint` hashes `el`'s tag and the first `fingerprintText`
 * characters of its text, whitespace collapsed (FNV-1a, kept to 31 bits:
 * Yorkie stores a number past int32 as a Long and reads it back as a
 * bigint). It tells
 * a path-anchored element from the sibling a path lands on after another
 * one is inserted before it. Only text nodes up to the limit are read, so a
 * long section costs no more than a paragraph.
 */
export function fingerprint(el: Element): number {
  let text = '';
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n && text.length < fingerprintText; ) {
    text += n.nodeValue ?? '';
    n = walker.nextNode();
  }
  const key = `${el.localName}|${text.replace(/\s+/g, ' ').trim().slice(0, fingerprintText)}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash & 0x7fffffff;
}

/**
 * `isPath` reports whether `sel` names its element by position
 * (`:nth-of-type` steps) rather than by an `id` alone.
 */
function isPath(sel: string): boolean {
  return sel.includes(' > ') || sel.startsWith(':scope');
}

/**
 * `anchorAt` anchors the client point (`x`, `y`) to `el`, or is undefined
 * when `el` has no stable, non-empty box around the point or no selector.
 */
export function anchorAt(
  area: Element,
  el: Element,
  x: number,
  y: number,
): Anchor | undefined {
  if (!hasStableBox(el)) return undefined;
  const box = el.getBoundingClientRect();
  if (!(box.width > 0 && box.height > 0)) return undefined;
  if (
    x < box.left - slop ||
    x > box.right + slop ||
    y < box.top - slop ||
    y > box.bottom + slop
  ) {
    return undefined;
  }
  const sel = selectorFor(area, el);
  if (!sel) return undefined;
  return {
    sel,
    fx: toUnit(x - box.left, box.width),
    fy: toUnit(y - box.top, box.height),
    ...(isPath(sel) ? { k: fingerprint(el) } : {}),
  };
}

/**
 * `isWidget` reports whether `el` belongs to a Yorkie widget or its
 * layer, such as the annotations strip and the layer's host on the body.
 */
function isWidget(el: Element, own: ReadonlyArray<Element>): boolean {
  return el.localName.startsWith('yorkie-') || own.some((o) => o.contains(el));
}

/**
 * `findAnchor` anchors the client point (`x`, `y`) to the element under it
 * inside `area`: the topmost one that is not part of a widget (`own` are
 * the widget's strip and layer), or the nearest of its ancestors that fits
 * an anchor. It is undefined when nothing but `area` is there, when the
 * point is off screen, or nothing fits.
 */
export function findAnchor(
  area: Element,
  x: number,
  y: number,
  own: ReadonlyArray<Element> = [],
): Anchor | undefined {
  if (typeof document.elementsFromPoint !== 'function') return undefined;
  let stack: Array<Element>;
  try {
    stack = document.elementsFromPoint(x, y);
  } catch {
    return undefined;
  }
  for (const hit of stack) {
    if (isWidget(hit, own)) continue;
    // Reaching the area itself means nothing inside it is under the point.
    if (hit === area) return undefined;
    if (!area.contains(hit)) continue;
    for (let node: Element | undefined = hit; node && node !== area; ) {
      const anchor = anchorAt(area, node, x, y);
      if (anchor) return anchor;
      node = node.parentElement ?? undefined;
    }
    return undefined;
  }
  return undefined;
}

/**
 * `Resolved` is where an anchor lands now: the element, and the note's spot
 * in client pixels.
 */
export type Resolved = { element: Element; x: number; y: number };

/**
 * `resolveElement` looks `sel` up inside `area`: undefined when it is not
 * of the shape `selectorFor` writes, throws on lookup, or finds nothing
 * but the area itself.
 */
export function resolveElement(
  area: Element,
  sel: string,
): Element | undefined {
  if (!isSafeSelector(sel)) return undefined;
  try {
    const found = area.querySelector(sel);
    return found && found !== area && area.contains(found) ? found : undefined;
  } catch {
    return undefined;
  }
}

// The most siblings `siblingWith` hashes looking for a moved element.
const maxSiblings = 64;

/**
 * `siblingWith` is the sibling of `el` with its tag whose fingerprint is
 * `k`: where a path-anchored element went when siblings were inserted or
 * removed before it. Undefined when none is, or `el` has too many.
 */
function siblingWith(el: Element, k: number): Element | undefined {
  const siblings = el.parentElement
    ? Array.from(el.parentElement.children)
    : [];
  if (siblings.length > maxSiblings) return undefined;
  return siblings.find(
    (s) => s !== el && s.localName === el.localName && fingerprint(s) === k,
  );
}

/**
 * `resolveAnchor` finds an anchor's element and puts the note's spot in
 * its box. When a path finds an element whose fingerprint differs, the
 * sibling that matches is the one (siblings were inserted or removed
 * before it). It is undefined when the element is gone, has no box, or
 * matches nowhere, and the note stays at its fractions of the area.
 */
export function resolveAnchor(
  area: Element,
  anchor: Anchor,
): Resolved | undefined {
  const found = resolveElement(area, anchor.sel);
  if (!found) return undefined;
  const element =
    anchor.k === undefined || fingerprint(found) === anchor.k
      ? found
      : siblingWith(found, anchor.k);
  return element && spotIn(element, anchor);
}

/**
 * `spotIn` puts an anchor's spot in `element`'s box, or is undefined when
 * the box is empty.
 */
export function spotIn(element: Element, anchor: Anchor): Resolved | undefined {
  const box = element.getBoundingClientRect();
  if (!(box.width > 0 && box.height > 0)) return undefined;
  return {
    element,
    x: box.left + fromUnit(anchor.fx, box.width),
    y: box.top + fromUnit(anchor.fy, box.height),
  };
}

/**
 * `AnchorWatch` calls `onMutate` when elements are added or removed inside
 * the area, which may change what a selector finds, and `onResize` when an
 * anchored element is resized, which only moves it. The callbacks only
 * have to queue a re-placement, which the layer already runs at most once
 * a frame. The area's own size and the body's are watched by the area
 * layer.
 */
export class AnchorWatch {
  private readonly mutations?: MutationObserver;
  private readonly resizes?: ResizeObserver;
  private area?: Element;
  private watched = new Set<Element>();

  constructor(onMutate: () => void, onResize: () => void = onMutate) {
    this.mutations =
      typeof MutationObserver === 'function'
        ? new MutationObserver(() => onMutate())
        : undefined;
    this.resizes =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => onResize())
        : undefined;
  }

  /**
   * `update` follows `area`, and observes `elements` (the anchored ones)
   * for resizes in place of the ones watched before.
   */
  update(area: Element | undefined, elements: ReadonlySet<Element>): void {
    if (area !== this.area) {
      this.mutations?.disconnect();
      this.area = area;
      if (area?.isConnected) {
        this.mutations?.observe(area, { childList: true, subtree: true });
      }
    }
    for (const el of this.watched) {
      if (elements.has(el)) continue;
      this.resizes?.unobserve(el);
      this.watched.delete(el);
    }
    for (const el of elements) {
      if (this.watched.has(el)) continue;
      this.resizes?.observe(el);
      this.watched.add(el);
    }
  }

  /**
   * `destroy` stops observing.
   */
  destroy(): void {
    this.mutations?.disconnect();
    this.resizes?.disconnect();
    this.watched.clear();
    this.area = undefined;
  }
}
