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

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyTheme, resolveTheme } from '../src/devtools/theme';

describe('resolveTheme', () => {
  it('follows the DevTools theme first', () => {
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('default', true)).toBe('light');
  });

  it('falls back to the system preference without a DevTools theme', () => {
    expect(resolveTheme(undefined, true)).toBe('dark');
    expect(resolveTheme(undefined, false)).toBe('light');
    expect(resolveTheme('unknown', true)).toBe('dark');
  });
});

describe('applyTheme', () => {
  it('sets data-theme on <html> when chrome.devtools is missing', () => {
    expect(applyTheme()).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('reads chrome.devtools.panels.themeName', () => {
    const g = globalThis as { chrome?: unknown };
    const saved = g.chrome;
    g.chrome = { devtools: { panels: { themeName: 'dark' } } };
    try {
      expect(applyTheme()).toBe('dark');
      expect(document.documentElement.dataset.theme).toBe('dark');
    } finally {
      g.chrome = saved;
    }
  });
});

/**
 * `stubMatchMedia` installs a `matchMedia` whose dark query can be flipped,
 * and returns a function that flips it and fires the change listeners.
 */
function stubMatchMedia(prefersDark: boolean): (dark: boolean) => void {
  const listeners: Array<() => void> = [];
  const query = {
    matches: prefersDark,
    addEventListener: (_: string, listener: () => void) => {
      listeners.push(listener);
    },
  };
  vi.stubGlobal('matchMedia', () => query);
  return (dark) => {
    query.matches = dark;
    listeners.forEach((listener) => listener());
  };
}

describe('theme module listeners', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    delete document.documentElement.dataset.theme;
  });

  it('follows a DevTools theme switch through setThemeChangeHandler', async () => {
    let onChange: ((name: string) => void) | undefined;
    vi.stubGlobal('chrome', {
      devtools: {
        panels: {
          themeName: 'default',
          setThemeChangeHandler: (handler: (name: string) => void) => {
            onChange = handler;
          },
        },
      },
    });
    stubMatchMedia(true);
    vi.resetModules();
    await import('../src/devtools/theme');

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(onChange).toBeDefined();
    onChange!('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    onChange!('default');
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('follows the system preference without a DevTools theme', async () => {
    const setPrefersDark = stubMatchMedia(false);
    vi.resetModules();
    await import('../src/devtools/theme');

    expect(document.documentElement.dataset.theme).toBe('light');
    setPrefersDark(true);
    expect(document.documentElement.dataset.theme).toBe('dark');
    setPrefersDark(false);
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('ignores the system preference while DevTools reports a theme', async () => {
    vi.stubGlobal('chrome', { devtools: { panels: { themeName: 'dark' } } });
    const setPrefersDark = stubMatchMedia(true);
    vi.resetModules();
    await import('../src/devtools/theme');

    expect(document.documentElement.dataset.theme).toBe('dark');
    setPrefersDark(false);
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});

describe('tokens.css first paint', () => {
  it('keeps the untagged dark frame in step with the dark palette', () => {
    const css = readFileSync(
      resolve(__dirname, '../src/devtools/panel/tokens.css'),
      'utf8',
    );
    const block = (start: string): string => {
      const from = css.indexOf(start);
      expect(from).toBeGreaterThan(-1);
      return css.slice(from, css.indexOf('}', from));
    };
    const value = (body: string, name: string): string | undefined =>
      new RegExp(`${name}:\\s*([^;]+);`).exec(body)?.[1];

    const dark = block(":root[data-theme='dark']");
    const untagged = block(':root:not([data-theme])');
    for (const name of ['color-scheme', '--surface', '--text']) {
      expect(value(untagged, name)).toBeDefined();
      expect(value(untagged, name)).toBe(value(dark, name));
    }
  });
});
