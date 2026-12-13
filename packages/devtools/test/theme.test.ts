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

import { describe, expect, it } from 'vitest';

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
