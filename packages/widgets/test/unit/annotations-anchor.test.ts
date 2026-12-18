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
  AnchorWatch,
  anchorAt,
  findAnchor,
  fingerprint,
  isSafeSelector,
  maxDepth,
  resolveAnchor,
  resolveElement,
  selectorFor,
} from '../../src/annotations/anchor';
import { maxSelector, readAnchor, scale } from '../../src/annotations/model';

/**
 * `html` replaces the body with `markup` and returns it.
 */
function html(markup: string): HTMLElement {
  document.body.innerHTML = markup;
  return document.body;
}

/**
 * `setRect` gives `el` a fixed client rect; jsdom has no layout.
 */
function setRect(
  el: Element,
  { left = 0, top = 0, width = 0, height = 0 },
): void {
  el.getBoundingClientRect = () =>
    ({
      left,
      top,
      width,
      height,
      x: left,
      y: top,
      right: left + width,
      bottom: top + height,
    }) as DOMRect;
}

/**
 * `hits` makes `document.elementsFromPoint` answer with `stack`, topmost
 * first; jsdom has no hit testing.
 */
function hits(...stack: Array<Element>) {
  const spy = vi.fn(() => stack);
  Object.defineProperty(document, 'elementsFromPoint', {
    configurable: true,
    value: spy,
  });
  return spy;
}

const $ = (selector: string) => document.querySelector(selector)!;

/**
 * `nest` is `depth` nested divs around a paragraph, as markup.
 */
const nest = (depth: number) =>
  '<div>'.repeat(depth) + '<p id="leaf">x</p>' + '</div>'.repeat(depth);

afterEach(() => {
  document.body.replaceChildren();
  Reflect.deleteProperty(document, 'elementsFromPoint');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('selectorFor', () => {
  it('names an element with an id by the id alone', () => {
    html('<main><section><p id="intro">a</p></section></main>');
    expect(selectorFor($('main'), $('#intro'))).toBe('#intro');
  });

  it('names the rest by a path from the nearest ancestor with an id', () => {
    html(
      '<main id="page"><section><p>a</p><div>b</div><p>c</p></section></main>',
    );
    const second = document.querySelectorAll('section p')[1];
    // The count is among siblings of the same type, not all siblings.
    expect(selectorFor($('body'), second)).toBe(
      '#page > section:nth-of-type(1) > p:nth-of-type(2)',
    );
    // The area's own id is not a root: it is `:scope`.
    expect(selectorFor($('main'), second)).toBe(
      ':scope > section:nth-of-type(1) > p:nth-of-type(2)',
    );
  });

  it('names an element under no id by a path from the area', () => {
    html(
      '<main><p>a</p><section><p>b</p></section><section><p>c</p></section></main>',
    );
    const third = document.querySelectorAll('p')[2];
    expect(selectorFor($('main'), third)).toBe(
      ':scope > section:nth-of-type(2) > p:nth-of-type(1)',
    );
  });

  it('finds the element again, from the area it was built for', () => {
    html('<main><div><p>a</p><p><b>deep</b></p></div></main>');
    const main = $('main');
    for (const el of main.querySelectorAll('*')) {
      const sel = selectorFor(main, el)!;
      expect(sel).toBeDefined();
      expect(resolveElement(main, sel)).toBe(el);
    }
  });

  it('skips an id the page uses twice', () => {
    html(
      '<main><div id="dup"><p>a</p></div><div id="dup"><p>b</p></div></main>',
    );
    const [first, second] = document.querySelectorAll('div');
    // The first is found by its id; the second would be named wrongly.
    expect(selectorFor($('main'), first)).toBe('#dup');
    expect(selectorFor($('main'), second)).toBe(':scope > div:nth-of-type(2)');
    expect(selectorFor($('main'), second.querySelector('p')!)).toBe(
      ':scope > div:nth-of-type(2) > p:nth-of-type(1)',
    );
  });

  it('escapes an id with CSS.escape, and skips one it cannot escape', () => {
    html('<main><p id="a.b:c">x</p></main>');
    const p = $('p');
    const escape = vi.fn((s: string) => s.replace(/[.:]/g, '\\$&'));
    vi.stubGlobal('CSS', { escape });
    expect(selectorFor($('main'), p)).toBe('#a\\.b\\:c');
    expect(escape).toHaveBeenCalledWith('a.b:c');
    // The same page where the browser has no `CSS.escape`: the path.
    vi.stubGlobal('CSS', undefined);
    expect(selectorFor($('main'), p)).toBe(':scope > p:nth-of-type(1)');
    html('<main><p id="plain-id_1">x</p></main>');
    expect(selectorFor($('main'), $('p'))).toBe('#plain-id_1');
  });

  it('writes at most maxDepth steps', () => {
    const body = html(`<main>${nest(maxDepth - 1)}</main>`);
    const fits = selectorFor($('main'), $('#leaf'));
    // `#leaf` has an id, so it never needs the path: use a plain child.
    expect(fits).toBe('#leaf');
    const leaf = $('#leaf');
    leaf.removeAttribute('id');
    expect(selectorFor($('main'), leaf)!.split(' > ')).toHaveLength(
      maxDepth + 1,
    );
    body.innerHTML = `<main>${nest(maxDepth)}</main>`;
    $('#leaf').removeAttribute('id');
    // One step too deep: no selector, so no anchor.
    expect(selectorFor($('main'), $('p'))).toBeUndefined();
  });

  it('writes at most maxSelector characters', () => {
    const tag = `x-${'a'.repeat(40)}`;
    const open = `<${tag}>`.repeat(7);
    const close = `</${tag}>`.repeat(7);
    html(`<main>${open}<p>x</p>${close}</main>`);
    // Seven 42-character steps and `p:nth-of-type(1)` pass 300.
    expect(selectorFor($('main'), $('p'))).toBeUndefined();
    // Fewer fit.
    html(`<main><${tag}><p>x</p></${tag}></main>`);
    expect(selectorFor($('main'), $('p'))!.length).toBeLessThanOrEqual(
      maxSelector,
    );
  });

  it('has no selector for the area itself or an element outside it', () => {
    html('<main><p>a</p></main><aside><p>b</p></aside>');
    expect(selectorFor($('main'), $('main'))).toBeUndefined();
    expect(selectorFor($('main'), $('aside p'))).toBeUndefined();
  });
});

describe('isSafeSelector', () => {
  it('accepts what selectorFor writes', () => {
    for (const sel of [
      '#intro',
      '#a\\.b\\:c',
      '#日本語',
      ':scope > p:nth-of-type(1)',
      '#page > section:nth-of-type(12) > my-card:nth-of-type(3)',
      Array.from({ length: maxDepth }, () => 'p:nth-of-type(1)')
        .join(' > ')
        .replace(/^/, ':scope > '),
    ]) {
      expect(isSafeSelector(sel), sel).toBe(true);
    }
  });

  it('rejects a selector with no :scope or #id root, which selectorFor never writes', () => {
    expect(isSafeSelector('p:nth-of-type(1)')).toBe(false);
    expect(isSafeSelector('div > div > p')).toBe(false);
  });

  it('turns away an escape-heavy id at once, however it is built', () => {
    // Hex escapes that could each be read two ways made a failing match
    // take 2^n steps: 98 of them never returned.
    const payloads = [
      '#' + '\\aa'.repeat(98) + '!',
      '#' + '\\aaaaaa'.repeat(42) + '!',
      '#' + 'a\\a'.repeat(74) + '!',
    ];
    const start = performance.now();
    for (const sel of payloads) expect(isSafeSelector(sel)).toBe(false);
    expect(performance.now() - start).toBeLessThan(50);
    // What CSS.escape writes still passes.
    for (const sel of ['#\\31 23', '#-\\31 x > p:nth-of-type(1)', '#a\\:b']) {
      expect(isSafeSelector(sel), sel).toBe(true);
    }
  });

  it('rejects anything a hostile writer could use to throw or hang', () => {
    const tooMany = [':scope', ...Array(maxDepth + 1).fill('p')].join(' > ');
    for (const sel of [
      '',
      ' ',
      'p:has(> p)',
      ':scope > p:has(img)',
      ':is(p, div) > p',
      'div div div div div div div div div div',
      'p, div',
      '*',
      ':scope > *',
      'p[data-x]',
      'p.cls',
      'p ~ p',
      'p + p',
      ':not(p)',
      ':scope > p:nth-child(2)',
      ':scope > p:nth-of-type(2n+1)',
      '#a > #b',
      '((((',
      'p:nth-of-type(',
      '#',
      tooMany,
      `#${'a'.repeat(maxSelector)}`,
      '#a\u0000b',
    ]) {
      expect(isSafeSelector(sel), sel).toBe(false);
    }
    for (const value of [undefined, null, 5, {}, ['#a'], Symbol.iterator]) {
      expect(isSafeSelector(value)).toBe(false);
    }
  });

  it('allows the longest selector and no more', () => {
    const fits = `#${'a'.repeat(maxSelector - 1)}`;
    expect(fits).toHaveLength(maxSelector);
    expect(isSafeSelector(fits)).toBe(true);
    expect(isSafeSelector(`${fits}a`)).toBe(false);
  });
});

describe('resolveElement', () => {
  it('runs nothing but a safe selector', () => {
    const body = html('<main><p id="a">x</p></main>');
    const find = vi.spyOn(body, 'querySelector');
    expect(resolveElement(body, 'p:has(> b)')).toBeUndefined();
    expect(resolveElement(body, '((')).toBeUndefined();
    expect(find).not.toHaveBeenCalled();
    expect(resolveElement(body, '#a')).toBe($('#a'));
    expect(find).toHaveBeenCalledTimes(1);
  });

  it('does not throw when the lookup does', () => {
    const body = html('<main><p id="a">x</p></main>');
    vi.spyOn(body, 'querySelector').mockImplementation(() => {
      throw new SyntaxError('invalid selector');
    });
    expect(resolveElement(body, '#a')).toBeUndefined();
  });

  it('reads a hostile selector in no time at all', () => {
    html(nest(300));
    const hostile = ['div'.padEnd(5, ' ')].concat(
      Array(60).fill('div:not(:has(div))'),
    );
    const started = performance.now();
    for (const sel of [hostile.join(' '), `:has(${'div '.repeat(80)})`]) {
      expect(resolveElement(document.body, sel)).toBeUndefined();
    }
    expect(performance.now() - started).toBeLessThan(100);
  });

  it('stays inside the area', () => {
    html('<main><p>a</p></main><aside id="out"><p>b</p></aside>');
    expect(resolveElement($('main'), '#out')).toBeUndefined();
    expect(resolveElement($('main'), ':scope')).toBeUndefined();
    expect(resolveElement($('main'), ':scope > p:nth-of-type(1)')).toBe($('p'));
  });
});

describe('resolveAnchor', () => {
  it('puts the spot at the same fractions of the element’s new box', () => {
    html('<main><p id="p">text</p></main>');
    const p = $('#p');
    setRect(p, { left: 100, top: 100, width: 200, height: 80 });
    // 150, 140 is a quarter across and halfway down.
    const anchor = anchorAt($('main'), p, 150, 140)!;
    expect(anchor).toEqual({ sel: '#p', fx: 25000, fy: 50000 });
    expect(resolveAnchor($('main'), anchor)).toMatchObject({
      element: p,
      x: 150,
      y: 140,
    });
    // After a reflow: narrower, lower, taller.
    setRect(p, { left: 20, top: 300, width: 100, height: 160 });
    expect(resolveAnchor($('main'), anchor)).toMatchObject({ x: 45, y: 380 });
  });

  it('is undefined while the element is gone or has no box', () => {
    html('<main><p id="p">text</p></main>');
    const anchor = { sel: '#p', fx: 5000, fy: 5000 };
    // jsdom's boxes are all zero: a hidden element.
    expect(resolveAnchor($('main'), anchor)).toBeUndefined();
    setRect($('#p'), { width: 100, height: 0 });
    expect(resolveAnchor($('main'), anchor)).toBeUndefined();
    setRect($('#p'), { width: 100, height: 20 });
    expect(resolveAnchor($('main'), anchor)).toBeDefined();
    $('#p').remove();
    expect(resolveAnchor($('main'), anchor)).toBeUndefined();
    expect(
      resolveAnchor($('main'), { sel: '#nope', fx: 0, fy: 0 }),
    ).toBeUndefined();
  });

  it('puts the spot on the box’s edges at 0 and the full scale', () => {
    html('<main><p id="p">text</p></main>');
    setRect($('#p'), { left: 10, top: 20, width: 300, height: 40 });
    expect(resolveAnchor($('main'), { sel: '#p', fx: 0, fy: 0 })).toMatchObject(
      { x: 10, y: 20 },
    );
    expect(
      resolveAnchor($('main'), { sel: '#p', fx: scale, fy: scale }),
    ).toMatchObject({ x: 310, y: 60 });
  });
});

describe('fingerprint', () => {
  it('follows a path anchor to its own element, not the sibling the path lands on', () => {
    html('<main><p>first</p><p>second</p><p>third</p></main>');
    const second = document.querySelectorAll('p')[1];
    setRect(second, { left: 0, top: 100, width: 200, height: 40 });
    const anchor = anchorAt($('main'), second, 50, 120)!;
    expect(anchor.sel).toBe(':scope > p:nth-of-type(2)');
    expect(anchor.k).toBe(fingerprint(second));
    expect(resolveAnchor($('main'), anchor)).toMatchObject({ element: second });

    // A redeploy with a paragraph inserted first moves `p:nth-of-type(2)`
    // onto "first". (The page is rebuilt: jsdom caches `:scope >` lookups
    // across a mutation.)
    // The sibling with its fingerprint is found instead.
    html('<main><p>new</p><p>first</p><p>second</p><p>third</p></main>');
    const [, now, moved] = document.querySelectorAll('p');
    setRect(now, { left: 0, top: 60, width: 200, height: 40 });
    setRect(moved, { left: 0, top: 140, width: 200, height: 40 });
    expect(now.textContent).toBe('first');
    expect(resolveAnchor($('main'), anchor)).toMatchObject({
      element: moved,
      x: 50,
      y: 160,
    });

    // With its text edited too, it matches nowhere and falls back.
    html('<main><p>new</p><p>first</p><p>edited</p><p>third</p></main>');
    setRect(document.querySelectorAll('p')[1], { width: 200, height: 40 });
    expect(resolveAnchor($('main'), anchor)).toBeUndefined();
  });

  it('leaves an id anchor unhashed, so its text may change', () => {
    html('<main><p id="p">text</p></main>');
    setRect($('#p'), { left: 0, top: 0, width: 100, height: 20 });
    const anchor = anchorAt($('main'), $('#p'), 10, 10)!;
    expect(anchor.k).toBeUndefined();
    $('#p').textContent = 'edited';
    expect(resolveAnchor($('main'), anchor)).toMatchObject({
      element: $('#p'),
    });
  });

  it('stays within int32, which Yorkie stores as a number', () => {
    html('<main></main>');
    for (let i = 0; i < 200; i++) {
      const p = document.createElement('p');
      p.textContent = `paragraph ${i}`;
      const k = fingerprint(p);
      expect(Number.isInteger(k) && k >= 0 && k <= 0x7fffffff).toBe(true);
    }
  });

  it('reads only the opening text, whitespace collapsed', () => {
    html(
      `<main><p>a  b\n c${'x'.repeat(100)}</p><p>a b c${'x'.repeat(77)}y</p><div>a b c</div></main>`,
    );
    const [p1, p2] = document.querySelectorAll('p');
    expect(fingerprint(p1)).toBe(fingerprint(p2));
    expect(fingerprint(p1)).not.toBe(fingerprint($('div')));
  });
});

describe('findAnchor', () => {
  /**
   * `page` is an area with a section, a paragraph and a link, each given a
   * box, and a spot over the link.
   */
  function page() {
    html(
      '<main><section id="s"><p>Some <a href="#">link</a> text</p></section></main>' +
        '<yorkie-annotations></yorkie-annotations>',
    );
    setRect($('main'), { left: 0, top: 0, width: 1000, height: 2000 });
    setRect($('#s'), { left: 0, top: 100, width: 1000, height: 300 });
    setRect($('p'), { left: 50, top: 120, width: 400, height: 100 });
    setRect($('a'), { left: 100, top: 120, width: 60, height: 24 });
    return { main: $('main'), s: $('#s'), p: $('p'), a: $('a') };
  }

  it('anchors to the topmost element under the spot, skipping the widget', () => {
    const { main, p } = page();
    const host = document.createElement('yorkie-annotations-layer');
    const strip = $('yorkie-annotations');
    const spy = hits(host, strip, p, $('#s'), main, document.body);
    // Climbing from the paragraph's box; the inline link is skipped below.
    expect(findAnchor(main, 200, 150, [host, strip])).toEqual({
      sel: '#s > p:nth-of-type(1)',
      fx: 37500,
      fy: 30000,
      k: fingerprint(p),
    });
    expect(spy).toHaveBeenCalledWith(200, 150);
  });

  it('skips inline elements, whose box wraps, for the block around them', () => {
    const { main, p, a } = page();
    hits(a, p, $('#s'), main);
    expect(findAnchor(main, 120, 130)).toMatchObject({
      sel: '#s > p:nth-of-type(1)',
    });
    // An image is inline too, but keeps its shape.
    a.replaceChildren(document.createElement('img'));
    const img = $('img');
    setRect(img, { left: 100, top: 120, width: 60, height: 24 });
    hits(img, a, p, main);
    expect(findAnchor(main, 120, 130)).toMatchObject({
      sel: '#s > p:nth-of-type(1) > a:nth-of-type(1) > img:nth-of-type(1)',
    });
  });

  it('climbs past an element with no box or not around the spot', () => {
    const { main, p, a } = page();
    // A positioned child whose own box is elsewhere: its parent holds it.
    const badge = document.createElement('div');
    a.after(badge);
    setRect(badge, { left: 700, top: 700, width: 20, height: 20 });
    hits(badge, p, main);
    expect(findAnchor(main, 120, 130)).toMatchObject({
      sel: '#s > p:nth-of-type(1)',
    });
    setRect(badge, { left: 0, top: 0, width: 0, height: 0 });
    hits(badge, main);
    expect(findAnchor(main, 120, 130)).toMatchObject({
      sel: '#s > p:nth-of-type(1)',
    });
  });

  it('anchors to a nearer ancestor when the path is too deep', () => {
    html(`<main>${nest(maxDepth + 2)}</main>`);
    $('#leaf').removeAttribute('id');
    let box = 0;
    for (const el of document.querySelectorAll('main, main *')) {
      setRect(el, {
        left: box,
        top: box,
        width: 1000 - box,
        height: 1000 - box,
      });
      box += 1;
    }
    hits($('p'), ...document.querySelectorAll('div'), $('main'));
    const anchor = findAnchor($('main'), 500, 500)!;
    expect(anchor.sel.split(' > ').length).toBeLessThanOrEqual(maxDepth + 1);
    expect(resolveElement($('main'), anchor.sel)).toBeDefined();
  });

  it('has no anchor where only the area is under the spot', () => {
    const { main } = page();
    hits(main, document.body);
    expect(findAnchor(main, 900, 1900)).toBeUndefined();
    // Nor where nothing is: the spot is off screen.
    hits();
    expect(findAnchor(main, 900, 1900)).toBeUndefined();
  });

  it('ignores elements outside the area and the widget’s own', () => {
    const { main, p } = page();
    const outside = document.createElement('aside');
    document.body.append(outside);
    setRect(outside, { width: 2000, height: 2000 });
    const own = document.createElement('div');
    const inner = document.createElement('span');
    own.append(inner);
    main.append(own);
    setRect(own, { width: 1000, height: 100 });
    hits(outside, inner, own, p, main);
    expect(findAnchor(main, 200, 150, [own])).toMatchObject({
      sel: '#s > p:nth-of-type(1)',
    });
  });

  it('has no anchor without hit testing, or when it throws', () => {
    const { main } = page();
    expect(findAnchor(main, 200, 150)).toBeUndefined();
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: () => {
        throw new Error('no');
      },
    });
    expect(findAnchor(main, 200, 150)).toBeUndefined();
  });
});

describe('readAnchor', () => {
  it('keeps a selector and fractions within the limits', () => {
    expect(readAnchor({ sel: '#a', fx: 0, fy: scale })).toEqual({
      sel: '#a',
      fx: 0,
      fy: scale,
    });
    expect(readAnchor({ sel: '#a', fx: 10.4, fy: 20.6 })).toEqual({
      sel: '#a',
      fx: 10,
      fy: 21,
    });
    expect(readAnchor({ sel: 'x'.repeat(maxSelector), fx: 1, fy: 1 })).toEqual({
      sel: 'x'.repeat(maxSelector),
      fx: 1,
      fy: 1,
    });
  });

  it('keeps the area’s height when posted, and drops one it cannot use', () => {
    const base = { sel: '#a', fx: 1, fy: 2 };
    expect(readAnchor({ ...base, h: 2400 })).toEqual({ ...base, h: 2400 });
    expect(readAnchor({ ...base, h: 2400.6 })).toEqual({ ...base, h: 2401 });
    expect(readAnchor({ ...base, h: 10 * scale })).toEqual({
      ...base,
      h: scale,
    });
    // The anchor itself stays when only its height is unusable.
    for (const h of [0, -5, NaN, Infinity, '2400', null, [], {}]) {
      expect(readAnchor({ ...base, h })).toEqual(base);
    }
  });

  it('keeps the element’s hash, and drops one it cannot use', () => {
    const base = { sel: ':scope > p:nth-of-type(2)', fx: 1, fy: 2 };
    expect(readAnchor({ ...base, k: 0 })).toEqual({ ...base, k: 0 });
    // Yorkie reads a number past int32 back as a bigint: none is written.
    expect(readAnchor({ ...base, k: 0x7fffffff })).toEqual({
      ...base,
      k: 0x7fffffff,
    });
    for (const k of [-1, 1.5, 2 ** 31, 2 ** 32, NaN, '7', 7n, null, {}]) {
      expect(readAnchor({ ...base, k })).toEqual(base);
    }
  });

  it('ignores whatever else is stored', () => {
    const long = 'x'.repeat(maxSelector + 1);
    for (const raw of [
      undefined,
      null,
      'a',
      7,
      [],
      {},
      { sel: '', fx: 1, fy: 1 },
      { sel: 5, fx: 1, fy: 1 },
      { sel: long, fx: 1, fy: 1 },
      { sel: '#a', fx: -1, fy: 1 },
      { sel: '#a', fx: 1, fy: scale + 1 },
      { sel: '#a', fx: NaN, fy: 1 },
      { sel: '#a', fx: Infinity, fy: 1 },
      { sel: '#a', fx: '1', fy: 1 },
      { sel: '#a', fx: 1 },
    ]) {
      expect(readAnchor(raw)).toBeUndefined();
    }
    const throwing = new Proxy(
      {},
      {
        get: () => {
          throw new Error('boom');
        },
      },
    );
    expect(readAnchor(throwing)).toBeUndefined();
  });
});

describe('AnchorWatch', () => {
  /**
   * `observers` stubs ResizeObserver, which jsdom lacks, and records what
   * it observes.
   */
  function observers() {
    const observed = new Set<Element>();
    let callback: () => void = () => undefined;
    const disconnect = vi.fn(() => observed.clear());
    vi.stubGlobal(
      'ResizeObserver',
      class {
        /** `constructor` keeps the callback for the test to fire. */
        constructor(cb: () => void) {
          callback = cb;
        }
        /** `observe` records the element. */
        observe(el: Element) {
          observed.add(el);
        }
        /** `unobserve` forgets the element. */
        unobserve(el: Element) {
          observed.delete(el);
        }
        disconnect = disconnect;
      },
    );
    return { observed, fire: () => callback(), disconnect };
  }

  it('reports elements added or removed under the area, once per batch', async () => {
    const main = html('<main><p>a</p></main>').querySelector('main')!;
    const changed = vi.fn();
    const watch = new AnchorWatch(changed);
    watch.update(main, new Set());
    main.append(document.createElement('p'));
    main.querySelector('p')!.remove();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Two mutations in one tick are one callback.
    expect(changed).toHaveBeenCalledTimes(1);
    // Outside the area nothing is reported.
    document.body.append(document.createElement('div'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changed).toHaveBeenCalledTimes(1);
    watch.destroy();
  });

  it('follows the area when it is replaced', async () => {
    html('<main id="one"></main><main id="two"></main>');
    const changed = vi.fn();
    const watch = new AnchorWatch(changed);
    watch.update($('#one'), new Set());
    watch.update($('#two'), new Set());
    $('#one').append(document.createElement('p'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changed).not.toHaveBeenCalled();
    $('#two').append(document.createElement('p'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changed).toHaveBeenCalledTimes(1);
    watch.destroy();
  });

  it('observes the anchored elements for resizes, and only those', () => {
    const { observed, fire } = observers();
    html('<main><p>a</p><p>b</p><p>c</p></main>');
    const [a, b, c] = document.querySelectorAll('p');
    const changed = vi.fn();
    const watch = new AnchorWatch(changed);
    watch.update($('main'), new Set([a, b]));
    expect([...observed]).toEqual([a, b]);
    watch.update($('main'), new Set([b, c]));
    expect([...observed]).toEqual([b, c]);
    fire();
    expect(changed).toHaveBeenCalledTimes(1);
    watch.destroy();
  });

  it('stops observing when destroyed', async () => {
    const { observed, disconnect } = observers();
    const main = html('<main><p>a</p></main>').querySelector('main')!;
    const changed = vi.fn();
    const watch = new AnchorWatch(changed);
    watch.update(main, new Set([$('p')]));
    watch.destroy();
    expect(disconnect).toHaveBeenCalled();
    expect(observed.size).toBe(0);
    main.append(document.createElement('p'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changed).not.toHaveBeenCalled();
  });

  it('works where the browser has neither observer', () => {
    vi.stubGlobal('MutationObserver', undefined);
    vi.stubGlobal('ResizeObserver', undefined);
    html('<main><p>a</p></main>');
    const watch = new AnchorWatch(vi.fn());
    expect(() => watch.update($('main'), new Set([$('p')]))).not.toThrow();
    expect(() => watch.destroy()).not.toThrow();
  });
});
