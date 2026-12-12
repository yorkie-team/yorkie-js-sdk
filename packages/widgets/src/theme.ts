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
export function canvasLuminance(): number | undefined {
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
export const hostThemeAttributes = [
  'class',
  'style',
  'data-theme',
  'data-mode',
  'data-color-scheme',
  'data-bs-theme',
];
