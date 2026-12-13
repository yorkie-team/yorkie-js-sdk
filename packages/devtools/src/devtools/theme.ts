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

export type Theme = 'light' | 'dark';

/**
 * `resolveTheme` picks the panel theme. DevTools' own setting wins:
 * `themeName` is `'dark'` for the dark theme and `'default'` for light. When
 * it is missing, as outside an extension page, the system preference decides.
 */
export function resolveTheme(
  themeName: string | undefined,
  prefersDark: boolean,
): Theme {
  if (themeName === 'dark') return 'dark';
  if (themeName === 'default' || themeName === 'light') return 'light';
  return prefersDark ? 'dark' : 'light';
}

/**
 * `readThemeName` reads `chrome.devtools.panels.themeName`.
 *
 * NOTE(hackerwins): `chrome.devtools` exists only in a DevTools page; tests
 * and the screenshot harness may run without it, so every step is guarded.
 */
function readThemeName(): string | undefined {
  try {
    if (typeof chrome === 'undefined') return undefined;
    const name = chrome.devtools?.panels?.themeName;
    return typeof name === 'string' ? name : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `prefersDarkQuery` returns the system color scheme query, or `undefined`
 * where `matchMedia` is missing (jsdom).
 */
function prefersDarkQuery(): MediaQueryList | undefined {
  if (typeof window === 'undefined' || !window.matchMedia) return undefined;
  return window.matchMedia('(prefers-color-scheme: dark)');
}

/**
 * `applyTheme` sets `data-theme` on <html> so tokens.css switches palettes.
 *
 * @returns The theme that was applied.
 */
export function applyTheme(): Theme {
  const theme = resolveTheme(
    readThemeName(),
    prefersDarkQuery()?.matches ?? false,
  );
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = theme;
  }
  return theme;
}

applyTheme();

// NOTE(hackerwins): Newer Chrome reports a DevTools theme switch through
// `setThemeChangeHandler`; older releases only apply it on the next DevTools
// load. Without a DevTools theme the system preference decides, so follow it
// while the panel is open.
try {
  if (typeof chrome !== 'undefined') {
    chrome.devtools?.panels?.setThemeChangeHandler?.((name) => {
      document.documentElement.dataset.theme = resolveTheme(
        name,
        prefersDarkQuery()?.matches ?? false,
      );
    });
  }
} catch {
  // Not a DevTools page: nothing to follow.
}
prefersDarkQuery()?.addEventListener?.('change', () => {
  if (readThemeName() === undefined) applyTheme();
});
