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

import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import {
  EmptyState,
  ReactSnippet,
  SDKSnippet,
} from '../src/devtools/components/EmptyState';

describe('EmptyState', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('shows the snippets that opt a document in', () => {
    render(<EmptyState />);
    expect(
      screen.getByRole('heading', {
        name: 'No Yorkie document with Devtools enabled on this page',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText(SDKSnippet)).toBeInTheDocument();
    expect(SDKSnippet).toBe(
      'new yorkie.Document(key, { enableDevtools: true })',
    );
    expect(ReactSnippet).toBe('<DocumentProvider docKey={key} enableDevtools>');
    expect(
      screen.getByRole('link', { name: /Setup guide/ }).getAttribute('href'),
    ).toBe('https://yorkie.dev/docs/tools/devtools');
  });

  it('copies a snippet and says so for a moment', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<EmptyState />);

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Copy JavaScript snippet' }),
      );
    });
    expect(writeText).toHaveBeenCalledWith(SDKSnippet);
    expect(
      screen.getByRole('button', { name: 'Copied JavaScript snippet' }),
    ).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(1500));
    expect(
      screen.getByRole('button', { name: 'Copy JavaScript snippet' }),
    ).toBeInTheDocument();
  });

  it('stays quiet when the clipboard is denied', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<EmptyState />);

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Copy React snippet' }),
      );
    });
    expect(
      screen.getByRole('button', { name: 'Copy React snippet' }),
    ).toBeInTheDocument();
  });
});
