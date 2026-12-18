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
 * `penColors` are the colors the strip offers for sketches, four of the
 * visitor palette (`presence/names.ts`): each clears 3:1 against white and
 * against Board Ink, so a stroke reads on light and dark pages alike. A
 * stored stroke may carry any palette color; anything else reads as the
 * first.
 */
export const penColors: ReadonlyArray<{ color: string; name: string }> = [
  { color: '#e05a51', name: 'Coral' },
  { color: '#228ec3', name: 'Sky' },
  { color: '#5e9438', name: 'Leaf' },
  { color: '#9372e1', name: 'Violet' },
];

/**
 * `penSizes` are the stroke widths in CSS pixels. A stored size outside
 * them reads as the middle one.
 */
export const penSizes: ReadonlyArray<{ size: number; name: string }> = [
  { size: 2, name: 'Thin' },
  { size: 4, name: 'Medium' },
  { size: 8, name: 'Thick' },
];

export type PenTool = 'pen' | 'eraser';

/**
 * `Pen` is what the next stroke draws with.
 */
export type Pen = { tool: PenTool; color: string; size: number };

export const defaultPen: Pen = {
  tool: 'pen',
  color: penColors[0].color,
  size: penSizes[1].size,
};
