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

import { describe, it, expect, vi } from 'vitest';
import { openExternal } from '../src/devtools/components/ExternalLink';

const url = 'https://yorkie.dev/docs';

describe('openExternal', () => {
  it('leaves the click to the browser without tabs.create', () => {
    const open = vi.fn();
    expect(openExternal(url, undefined, open)).toBe(false);
    expect(openExternal(url, {}, open)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it('opens through tabs.create when it succeeds', async () => {
    const open = vi.fn();
    const create = vi.fn(() => Promise.resolve({}));
    expect(openExternal(url, { create }, open)).toBe(true);
    await Promise.resolve();
    expect(create).toHaveBeenCalledWith({ url });
    expect(open).not.toHaveBeenCalled();
  });

  it('falls back to a window when tabs.create rejects', async () => {
    const open = vi.fn();
    const create = () => Promise.reject(new Error('No current window'));
    expect(openExternal(url, { create }, open)).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(open).toHaveBeenCalledWith(url);
  });

  it('falls back to a window when tabs.create throws', () => {
    const open = vi.fn();
    const create = () => {
      throw new Error('boom');
    };
    expect(openExternal(url, { create }, open)).toBe(true);
    expect(open).toHaveBeenCalledWith(url);
  });
});
